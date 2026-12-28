//! Short-lived in-process caches and per-host rate-limit backoff for git-host CLI calls.

use crate::adapters::setup;
use crate::repos::tool;
use brigadier_frames::log::now_ms;
use brigadier_frames::system;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

const SSH_SECS: u64 = 5;
const CLI_TTL: Duration = Duration::from_secs(60);
const TOKEN_TTL: Duration = Duration::from_secs(5 * 60);
const RATE_LIMIT_COOLDOWN: Duration = Duration::from_secs(90);
/// Proposed: a look answered "unchanged" for this long is followed by a full read all the same, as a
/// pull request's page says nothing of its threads.
const ETAG_TTL: Duration = Duration::from_secs(10 * 60);
/// Proposed: this many ETags are kept in memory.
const ETAGS_KEPT: usize = 500;

type CliCache = Mutex<HashMap<String, (Option<String>, Instant)>>;
type TokenCache = Mutex<HashMap<(String, String), (String, Instant)>>;
type QuotaCache = Mutex<HashMap<(String, String, String), Quota>>;

static SSH_HOSTS: LazyLock<Mutex<HashMap<String, Option<String>>>> = LazyLock::new(Mutex::default);
static CLI_PATHS: LazyLock<CliCache> = LazyLock::new(Mutex::default);
static TOKENS: LazyLock<TokenCache> = LazyLock::new(Mutex::default);
static RATE_LIMITED: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Mutex::default);
static QUOTAS: LazyLock<QuotaCache> = LazyLock::new(Mutex::default);
static ETAGS: LazyLock<Mutex<HashMap<String, (String, Instant)>>> = LazyLock::new(Mutex::default);
static SSO_URLS: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Mutex::default);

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
    let found = system::run(&mut command, SSH_SECS).ok().and_then(|out| {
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
    let key = (host.to_ascii_lowercase(), user.to_ascii_lowercase());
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
    command
        .env_remove("GH_TOKEN")
        .env_remove("GITHUB_TOKEN")
        .env_remove("GH_ENTERPRISE_TOKEN")
        .env_remove("GITHUB_ENTERPRISE_TOKEN")
        .env_remove("GH_HOST")
        .args(["auth", "token", "--hostname", host, "--user", user]);
    let out = match system::run(&mut command, super::GH_SECS) {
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
            map.remove(&(host_lc, u.to_ascii_lowercase()));
        }
        None => map.retain(|(h, _), _| h != &host_lc),
    }
}

/// Records a per-host rate-limit cooldown so background watches back off.
pub(super) fn note_rate_limit(host: &str) {
    cool(host, RATE_LIMIT_COOLDOWN);
}

/// Holds background looks at `host` back for `time`, never ending a longer wait early.
fn cool(host: &str, time: Duration) {
    let until = Instant::now() + time;
    let mut map = RATE_LIMITED.lock().unwrap_or_else(|e| e.into_inner());
    let at = map.entry(host.to_ascii_lowercase()).or_insert(until);
    *at = until.max(*at);
}

/// What one reply's headers said of the rate limit.
#[derive(Default)]
pub(super) struct Headers {
    pub(super) remaining: Option<u64>,
    pub(super) limit: Option<u64>,
    /// When the count starts over, in seconds.
    pub(super) reset: Option<u64>,
    pub(super) resource: Option<String>,
    pub(super) retry_after: Option<u64>,
}

struct Quota {
    remaining: u64,
    limit: u64,
    reset_at_ms: u64,
}

pub(super) fn note_quota(host: &str, login: Option<&str>, said: &Headers) {
    if let Some(secs) = said.retry_after {
        // Proposed: an hour at most, the length of a host's own window.
        cool(host, Duration::from_secs(secs.min(3600)));
    }
    let (Some(remaining), Some(limit), Some(reset), Some(resource)) =
        (said.remaining, said.limit, said.reset, &said.resource)
    else {
        return;
    };
    let quota = Quota {
        remaining,
        limit,
        reset_at_ms: reset.saturating_mul(1000),
    };
    (QUOTAS.lock().unwrap_or_else(|e| e.into_inner()))
        .insert(quota_key(host, login, resource), quota);
}

fn quota_key(host: &str, login: Option<&str>, resource: &str) -> (String, String, String) {
    (
        host.to_ascii_lowercase(),
        login.unwrap_or("").to_ascii_lowercase(),
        resource.to_string(),
    )
}

/// Whether what is left of `login`'s `resource` quota is kept for what the user asks for: background
/// looks wait until it starts over. False until a reply has said how much is left.
fn quota_reserved(host: &str, login: Option<&str>, resource: &str) -> bool {
    let quotas = QUOTAS.lock().unwrap_or_else(|e| e.into_inner());
    let Some(quota) = quotas.get(&quota_key(host, login, resource)) else {
        return false;
    };
    // Proposed: what background looks leave of each quota.
    let floor = match resource {
        "graphql" => (quota.limit * 15 / 100).max(500),
        "search" => 5,
        _ => 100,
    };
    quota.reset_at_ms > now_ms() && quota.remaining <= floor
}

/// Whether a background look at `repo`, read as `account`, waits: its host asked for a pause, or what
/// is left of the quota is the user's. Uses only local state, never probing the host.
pub(super) fn waits(repo: &super::Repo, account: Option<&str>) -> bool {
    if rate_limited(&repo.host) {
        return true;
    }
    if repo.kind != super::Kind::GitHub {
        return false;
    }
    let login = account
        .and_then(|raw| super::sources::github_login_for(raw, &repo.host))
        .map(String::from)
        .or_else(|| super::remembered_login(repo));
    if quota_reserved(&repo.host, login.as_deref(), "graphql") {
        return true;
    }
    login.is_none()
        && super::accounts::logins(&super::accounts::GH, &repo.host)
            .first()
            .is_some_and(|active| quota_reserved(&repo.host, Some(active.as_str()), "graphql"))
}

/// When `host` answers again: its spent quota's reset, or the cooldown's end.
fn reset_at(host: &str) -> Option<u64> {
    let host = host.to_ascii_lowercase();
    let quotas = QUOTAS.lock().unwrap_or_else(|e| e.into_inner());
    let spent = (quotas.iter())
        .filter(|((h, _, _), q)| *h == host && q.remaining == 0 && q.reset_at_ms > now_ms())
        .map(|(_, q)| q.reset_at_ms)
        .max();
    drop(quotas);
    spent.or_else(|| {
        let map = RATE_LIMITED.lock().unwrap_or_else(|e| e.into_inner());
        let left = map.get(&host)?.checked_duration_since(Instant::now())?;
        Some(now_ms() + u64::try_from(left.as_millis()).ok()?)
    })
}

/// The ETag `key` was last read with, unless it is too old to trust for a whole page.
pub(super) fn etag(key: &str) -> Option<String> {
    let map = ETAGS.lock().unwrap_or_else(|e| e.into_inner());
    let (tag, at) = map.get(key)?;
    (at.elapsed() < ETAG_TTL).then(|| tag.clone())
}

pub(super) fn keep_etag(key: String, tag: String) {
    let mut map = ETAGS.lock().unwrap_or_else(|e| e.into_inner());
    if map.len() >= ETAGS_KEPT {
        map.retain(|_, (_, at)| at.elapsed() < ETAG_TTL);
    }
    if map.len() < ETAGS_KEPT || map.contains_key(&key) {
        map.insert(key, (tag, Instant::now()));
    }
}

/// Remembers where `host` approves single sign-on; only its own pages are taken.
pub(super) fn note_sso(host: &str, url: &str) {
    let host = host.to_ascii_lowercase();
    if url.starts_with(&format!("https://{host}/")) {
        (SSO_URLS.lock().unwrap_or_else(|e| e.into_inner())).insert(host, url.to_string());
    }
}

fn host_from_key<'a>(key: &'a str, fallback: &'a str) -> &'a str {
    if let Some((forge, rest)) = key.split_once(':')
        && matches!(forge, "github" | "gitlab" | "bitbucket")
    {
        if let Some((of, _)) = rest.rsplit_once(':')
            && of.contains('.')
            && !of.contains(' ')
        {
            return of;
        }
        if rest.contains('.') && !rest.contains(' ') {
            return rest;
        }
        return match forge {
            "github" => "github.com",
            "bitbucket" => "bitbucket.org",
            _ => fallback,
        };
    }
    if key.contains('.') && !key.contains(' ') {
        return key;
    }
    fallback
}

/// `authIssue`: the first thing the user can do about `error`, a read's words or null. A search of
/// several accounts names each line's own (`<forge>:<host>:<login>: …`, `<forge>:<host>: …`, or
/// the host itself); any other line is `host`'s.
pub(super) fn auth_issue(host: &str, error: &Value) -> Value {
    let lines = error.as_str().unwrap_or("").lines();
    let issue = |line: &str| {
        let key = line.split_once(": ").map_or("", |(key, _)| key);
        let of = host_from_key(key, host);
        Some(issue(of, line)).filter(|i| !i.is_null())
    };
    lines.map(issue).find_map(|i| i).unwrap_or(Value::Null)
}

/// What the user can do about `message` in the account at `host`: approve single sign-on, sign in,
/// or wait. Null when it is none of these.
fn issue(host: &str, message: &str) -> Value {
    let lc = message.to_ascii_lowercase();
    let signed_out = [
        "isn't signed in",
        "signed in to an account",
        "no signed-in",
        "is signed out",
        "connect github",
    ];
    let (kind, url, reset) = if is_saml_error(message) {
        let urls = SSO_URLS.lock().unwrap_or_else(|e| e.into_inner());
        ("sso", urls.get(&host.to_ascii_lowercase()).cloned(), None)
    } else if is_rate_limit(message) {
        ("rate_limited", None, reset_at(host))
    } else if is_unauthorized(message, 0) || signed_out.iter().any(|s| lc.contains(s)) {
        ("signed_out", None, None)
    } else {
        return Value::Null;
    };
    json!({"kind": kind, "host": host, "url": url, "message": message, "resetAtMs": reset})
}

/// Whether `host` is currently in a rate-limit cooldown window.
fn rate_limited(host: &str) -> bool {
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
    lc.contains("saml")
        || lc.contains("single sign-on")
        || lc.split(|c: char| !c.is_alphanumeric()).any(|w| w == "sso")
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
