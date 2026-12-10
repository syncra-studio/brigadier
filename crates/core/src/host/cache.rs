//! Short-lived in-process caches and per-host rate-limit backoff for git-host CLI calls.

use crate::adapters::setup;
use crate::repos::tool;
use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

const SSH_SECS: u64 = 5;
const CLI_TTL: Duration = Duration::from_secs(60);
const TOKEN_TTL: Duration = Duration::from_secs(5 * 60);
const RATE_LIMIT_COOLDOWN: Duration = Duration::from_secs(90);

type CliCache = Mutex<HashMap<String, (Option<String>, Instant)>>;
type TokenCache = Mutex<HashMap<(String, String), (String, Instant)>>;

static SSH_HOSTS: LazyLock<Mutex<HashMap<String, Option<String>>>> = LazyLock::new(Mutex::default);
static CLI_PATHS: LazyLock<CliCache> = LazyLock::new(Mutex::default);
static TOKENS: LazyLock<TokenCache> = LazyLock::new(Mutex::default);
static RATE_LIMITED: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Mutex::default);

/// Cached `ssh -G` hostname lookup for `alias`, bounded to 5 s.
pub(super) fn ssh_host(alias: &str) -> Option<String> {
    let key = alias.to_ascii_lowercase();
    if let Some(hit) = SSH_HOSTS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .cloned()
    {
        return hit;
    }
    let mut command = tool("ssh");
    command.args(["-G", "--", alias]);
    let found = setup::run(&mut command, SSH_SECS).ok().and_then(|out| {
        let config = String::from_utf8_lossy(&out.stdout);
        let real = config.lines().find_map(|l| l.strip_prefix("hostname "))?;
        out.status
            .success()
            .then(|| real.trim().to_ascii_lowercase())
    });
    SSH_HOSTS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, found.clone());
    found
}

/// Cached CLI binary path lookup (`gh`, `glab`, `bkt`, `curl`), refreshed every 60 s.
pub(super) fn find_cli(name: &str) -> Option<String> {
    let now = Instant::now();
    if let Some((path, at)) = CLI_PATHS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(name)
        .cloned()
        && now.saturating_duration_since(at) < CLI_TTL
    {
        return path;
    }
    let found = setup::find(name, &[]).and_then(|p| p.to_str().map(String::from));
    CLI_PATHS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(name.to_string(), (found.clone(), now));
    found
}

/// Evicts a cached CLI path when spawning it fails because the binary disappeared.
pub(super) fn invalidate_cli_if_missing(name: &str, path: &str) {
    if !Path::new(path).is_file() {
        CLI_PATHS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(name);
    }
}

/// `user`'s token for `host` from `gh auth token`, cached for 5 minutes; never logged or written.
pub(super) fn token(gh: &str, host: &str, user: &str) -> Option<String> {
    let key = (host.to_ascii_lowercase(), user.to_string());
    let now = Instant::now();
    if let Some((tok, at)) = TOKENS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .cloned()
        && now.saturating_duration_since(at) < TOKEN_TTL
    {
        return Some(tok);
    }
    let mut command = tool(gh);
    command.args(["auth", "token", "--hostname", host, "--user", user]);
    let out = match setup::run(&mut command, super::GH_SECS) {
        Ok(out) => out,
        Err(_) => {
            invalidate_cli_if_missing("gh", gh);
            return None;
        }
    };
    let tok = String::from_utf8(out.stdout).ok()?.trim().to_string();
    if !out.status.success() || tok.is_empty() {
        return None;
    }
    TOKENS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, (tok.clone(), now));
    Some(tok)
}

/// Evicts a cached token on auth failure (401 / bad credentials).
pub(super) fn invalidate_token(host: &str, user: Option<&str>) {
    let host_lc = host.to_ascii_lowercase();
    let mut map = TOKENS.lock().unwrap_or_else(|e| e.into_inner());
    match user {
        Some(u) => {
            map.remove(&(host_lc, u.to_string()));
        }
        None => map.retain(|(h, _), _| h != &host_lc),
    }
}

/// Records a per-host rate-limit cooldown so background watches back off.
pub(super) fn note_rate_limit(host: &str) {
    RATE_LIMITED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(
            host.to_ascii_lowercase(),
            Instant::now() + RATE_LIMIT_COOLDOWN,
        );
}

/// Whether `host` is currently in a rate-limit cooldown window.
pub(super) fn rate_limited(host: &str) -> bool {
    let key = host.to_ascii_lowercase();
    let mut map = RATE_LIMITED.lock().unwrap_or_else(|e| e.into_inner());
    match map.get(&key) {
        Some(until) if *until > Instant::now() => true,
        Some(_) => {
            map.remove(&key);
            false
        }
        None => false,
    }
}

pub(super) fn is_rate_limit(msg: &str) -> bool {
    let lc = msg.to_ascii_lowercase();
    lc.contains("rate limit")
        || lc.contains("http 429")
        || lc.contains("429 too many")
        || lc.contains("abuse detection")
        || lc.contains("secondary rate")
}

pub(super) fn is_saml_error(msg: &str) -> bool {
    let lc = msg.to_ascii_lowercase();
    lc.contains("saml") || lc.contains("single sign-on") || lc.contains("sso")
}

pub(super) fn is_auth_error(msg: &str, status: u16) -> bool {
    if is_rate_limit(msg) || is_saml_error(msg) {
        return false;
    }
    if matches!(status, 401 | 403 | 404) {
        return true;
    }
    let lc = msg.to_ascii_lowercase();
    lc.contains("http 401")
        || lc.contains("http 403")
        || lc.contains("http 404")
        || lc.contains("bad credentials")
        || lc.contains("gh auth login")
        || lc.contains("requires authentication")
        || lc.contains("could not resolve to a repository")
}

pub(super) fn is_unauthorized(msg: &str, status: u16) -> bool {
    if status == 401 {
        return true;
    }
    let lc = msg.to_ascii_lowercase();
    lc.contains("http 401")
        || lc.contains("bad credentials")
        || lc.contains("gh auth login")
        || lc.contains("requires authentication")
}

/// Applies rate-limit backoff or auth/access cache eviction for a failed host API call.
pub(super) fn handle_error(repo: &super::Repo, gh: &super::Gh, combined: &str, status: u16) {
    if status == 429 || is_rate_limit(combined) {
        note_rate_limit(&repo.host);
    } else if is_auth_error(combined, status) {
        super::forget(repo);
        if is_unauthorized(combined, status) {
            invalidate_token(&gh.host, gh.login.as_deref());
        }
    }
}
