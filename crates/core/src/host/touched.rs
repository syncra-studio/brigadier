//! Which PRs the session's own commands looked at, from its saved rows [D175, D213].

use super::prs::Key;
use super::{Kind, Repo};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::SystemTime;

const MAX_CACHE: usize = 512;

/// What a host CLI's `pr`/`mr` command does that looks at one PR/MR in detail, making it one the
/// session touched [D175, D213]; `list`, `status` and `gh search prs` list many and never add one.
const DETAIL: [&str; 18] = [
    "view",
    "diff",
    "checks",
    "checkout",
    "review",
    "comment",
    "note",
    "approve",
    "revoke",
    "merge",
    "edit",
    "ready",
    "close",
    "reopen",
    "create",
    "update-branch",
    "lock",
    "unlock",
];

#[derive(Clone)]
struct Cached {
    len: u64,
    scanned: u64,
    mtime: Option<SystemTime>,
    keys: Vec<(String, Key)>,
}

type CacheKey = (PathBuf, String, String);
static CACHE: LazyLock<Mutex<HashMap<CacheKey, Cached>>> = LazyLock::new(Mutex::default);

/// Where a command says it ran: in the one `cd` it starts with, its path written out in full; None
/// when it says so any other way, or may have moved on.
pub(super) fn ran_in(input: &str) -> Option<PathBuf> {
    let at = input.trim_start().strip_prefix("cd ")?.trim_start();
    let (path, rest) = match at.chars().next()? {
        quote @ ('"' | '\'') => at[1..].split_once(quote)?,
        _ => at.split_at(at.find([' ', '\t', ';', '&', '|', '\n'])?),
    };
    let rest = rest.trim_start_matches([' ', '\t']);
    let then = ["&&", ";", "\n"].iter().any(|s| rest.starts_with(s));
    let moves = (rest.split(|c: char| !c.is_alphanumeric() && !"_-./".contains(c)))
        .any(|w| ["cd", "pushd", "popd", "GH_REPO", "GH_HOST"].contains(&w));
    let path = match path.strip_prefix("~/") {
        Some(rest) => std::env::home_dir()?.join(rest),
        None => PathBuf::from(path),
    };
    (then && !moves && path.is_absolute()).then_some(path)
}

enum Scope<'a> {
    /// A single repository's session (`prs.rs`): bare numbers belong to `repo`.
    Single {
        repo: &'a Repo,
        own: &'a dyn Fn(&str) -> Option<Option<String>>,
    },
    /// A folder chat (`chat.rs`): multiple servers, where unqualified commands resolve their host
    /// once from their CLI and checkout context.
    Folder {
        servers: &'a [Repo],
        checkout: &'a dyn Fn(&str) -> Option<Repo>,
    },
}

impl Scope<'_> {
    fn skip_inherited(&self) -> bool {
        match self {
            Self::Single { repo, .. } => repo.path.is_empty(),
            Self::Folder { .. } => true,
        }
    }

    fn key_repo(&self, path: &str) -> Option<String> {
        match self {
            Self::Single { repo, .. } if path.eq_ignore_ascii_case(&repo.path) => None,
            _ => Some(path.into()),
        }
    }

    fn server_for_host(&self, host: &str) -> Option<&Repo> {
        match self {
            Self::Single { repo, .. } => repo.host.eq_ignore_ascii_case(host).then_some(*repo),
            Self::Folder { servers, .. } => {
                servers.iter().find(|s| s.host.eq_ignore_ascii_case(host))
            }
        }
    }

    fn server_by_api_host(&self, host: &str, kind: Kind) -> Option<&Repo> {
        let matches = |s: &&Repo| {
            s.kind == kind
                && (s.host.eq_ignore_ascii_case(host)
                    || format!("api.{}", s.host).eq_ignore_ascii_case(host))
        };
        match self {
            Self::Single { repo, .. } => matches(repo).then_some(*repo),
            Self::Folder { servers, .. } => servers.iter().find(matches),
        }
    }

    fn add_url(&self, word: &str) -> Option<(String, Key)> {
        let word = word.trim_matches(['"', '\'', '(', ')', '<', '>', ',', '.']);
        let (host, path, tail) = super::split_pr_url(word)?;
        let server = self.server_for_host(host)?;
        let n = tail.split(['/', '#', '?']).next()?.parse().ok()?;
        super::slug(path).then(|| (server.host.to_ascii_lowercase(), (self.key_repo(path), n)))
    }

    fn resolve_unqualified_host(
        &self,
        kind: Kind,
        explicit: Option<&str>,
        input: &str,
    ) -> Option<&Repo> {
        if let Some(h) = explicit {
            return self.server_for_host(h).filter(|s| s.kind == kind);
        }
        match self {
            Self::Single { repo, .. } => (repo.kind == kind).then_some(*repo),
            Self::Folder { servers, checkout } => {
                if let Some(r) = checkout(input)
                    && r.kind == kind
                {
                    return self.server_for_host(&r.host).filter(|s| s.kind == kind);
                }
                let mut matching = servers.iter().filter(|s| s.kind == kind);
                let first = matching.next()?;
                matching.next().is_none().then_some(first)
            }
        }
    }

    fn resolve_own(
        &self,
        kind: Kind,
        explicit: Option<&str>,
        input: &str,
    ) -> Option<(String, Option<String>)> {
        match self {
            Self::Single { repo, own } => {
                if repo.kind != kind
                    || explicit.is_some_and(|h| !h.eq_ignore_ascii_case(&repo.host))
                {
                    return None;
                }
                own(input).map(|r| (repo.host.to_ascii_lowercase(), r))
            }
            Self::Folder { checkout, .. } => {
                let r = checkout(input)?;
                if r.kind != kind || explicit.is_some_and(|h| !h.eq_ignore_ascii_case(&r.host)) {
                    return None;
                }
                let server = self.server_for_host(&r.host).filter(|s| s.kind == kind)?;
                Some((server.host.to_ascii_lowercase(), Some(r.path)))
            }
        }
    }

    fn resolve_repo_arg(
        &self,
        raw: &str,
        kind: Kind,
        explicit: Option<&str>,
        input: &str,
    ) -> Option<(String, Option<String>)> {
        let path = raw.trim_matches(['"', '\'', '/']);
        if super::hosted_slug(path) {
            let (host, rest) = path.split_once('/')?;
            let server = self.server_for_host(host).filter(|s| s.kind == kind)?;
            return super::slug(rest)
                .then(|| (server.host.to_ascii_lowercase(), self.key_repo(rest)));
        }
        super::slug(path).then_some(())?;
        let server = self.resolve_unqualified_host(kind, explicit, input)?;
        Some((server.host.to_ascii_lowercase(), self.key_repo(path)))
    }

    /// gh/glab/bkt API URLs referencing a single PR or MR.
    fn api(
        &self,
        word: &str,
        cli: Option<Kind>,
        explicit: Option<&str>,
        input: &str,
    ) -> Option<(String, Key)> {
        let word = word.trim_matches(['"', '\'']);
        let url_host = word
            .split_once("://")
            .and_then(|(_, rest)| rest.split('/').next());
        if let Some(at) = word.find("repos/") {
            let mut parts = word[at + "repos/".len()..].split('/');
            let (owner, name) = (parts.next()?, parts.next()?);
            if parts.next()? != "pulls" {
                return None;
            }
            let n = parts.next()?.split(['?', '#']).next()?.parse().ok()?;
            if let Some(host) = url_host {
                let server = self.server_by_api_host(host, Kind::GitHub)?;
                let (h, r) = match (owner, name) {
                    ("{owner}", "{repo}") => {
                        self.resolve_own(Kind::GitHub, Some(&server.host), input)?
                    }
                    _ => {
                        let slug = format!("{owner}/{name}");
                        super::slug(&slug).then_some(())?;
                        (server.host.to_ascii_lowercase(), self.key_repo(&slug))
                    }
                };
                return Some((h, (r, n)));
            }
            if cli != Some(Kind::GitHub) {
                return None;
            }
            let (h, r) = match (owner, name) {
                ("{owner}", "{repo}") => self.resolve_own(Kind::GitHub, explicit, input)?,
                _ => self.resolve_repo_arg(
                    &format!("{owner}/{name}"),
                    Kind::GitHub,
                    explicit,
                    input,
                )?,
            };
            return Some((h, (r, n)));
        }
        if let Some(at) = word.find("merge_requests/") {
            let tail = &word[at + "merge_requests/".len()..];
            let n = tail.split(['/', '?', '#']).next()?.parse().ok()?;
            let host = match url_host {
                Some(h) => Some(self.server_by_api_host(h, Kind::GitLab)?.host.as_str()),
                None => {
                    if cli != Some(Kind::GitLab) {
                        return None;
                    }
                    explicit
                }
            };
            let (h, r) = self.resolve_own(Kind::GitLab, host, input)?;
            return Some((h, (r, n)));
        }
        if let Some(at) = word.find("pullrequests/") {
            let tail = &word[at + "pullrequests/".len()..];
            let n = tail.split(['/', '?', '#']).next()?.parse().ok()?;
            let host = match url_host {
                Some(h) => Some(self.server_by_api_host(h, Kind::Bitbucket)?.host.as_str()),
                None => {
                    if cli != Some(Kind::Bitbucket) {
                        return None;
                    }
                    explicit
                }
            };
            let (h, r) = self.resolve_own(Kind::Bitbucket, host, input)?;
            return Some((h, (r, n)));
        }
        None
    }
}

fn is_env_assign(w: &str) -> bool {
    w.split_once('=').is_some_and(|(k, _)| {
        !k.is_empty() && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    })
}

fn command_cli(words: &[&str]) -> Option<Kind> {
    let cmd = words.iter().copied().find(|w| {
        !matches!(*w, "env" | "command" | "exec" | "nohup" | "time") && !is_env_assign(w)
    })?;
    let bin = cmd.trim_matches(['"', '\'']).rsplit(['/', '\\']).next()?;
    match bin {
        "gh" => Some(Kind::GitHub),
        "glab" => Some(Kind::GitLab),
        "bkt" => Some(Kind::Bitbucket),
        _ => None,
    }
}

fn clean_host(h: &str) -> Option<String> {
    let h = h.trim_matches(['"', '\'']);
    let h = h.split_once("://").map_or(h, |(_, r)| r);
    let h = h.trim_end_matches('/');
    (!h.is_empty()).then(|| h.to_ascii_lowercase())
}

fn explicit_host(kind: Kind, input: &str, words: &[&str]) -> Option<String> {
    let flag = (words.iter().zip(words.iter().skip(1)))
        .find_map(|(w, next)| (*w == "--hostname").then_some(*next))
        .or_else(|| words.iter().find_map(|w| w.strip_prefix("--hostname=")));
    if let Some(h) = flag.and_then(clean_host) {
        return Some(h);
    }
    let env = match kind {
        Kind::GitHub => "GH_HOST=",
        Kind::GitLab => "GITLAB_HOST=",
        _ => return None,
    };
    words
        .iter()
        .copied()
        .chain(input.split([' ', '\t', '\n', ';', '&', '|']))
        .find_map(|w| w.strip_prefix(env).and_then(clean_host))
}

/// The PRs the session's own commands looked at in detail, in any repository on `repo`'s server
/// [D175, D213], read incrementally from `thread/rows` by seeking past already-scanned bytes.
pub(super) fn touched(
    dir: &Path,
    repo: &Repo,
    own: &dyn Fn(&str) -> Option<Option<String>>,
) -> Vec<Key> {
    let path = dir.join("thread").join("rows");
    let cache_key = (path, repo.host.to_ascii_lowercase(), repo.path.clone());
    read_cached(dir, cache_key, &Scope::Single { repo, own })
        .into_iter()
        .map(|(_, key)| key)
        .collect()
}

/// The PRs a folder chat's own commands looked at in detail across `servers`, keyed by lower-case
/// server host. Unqualified commands resolve their host once from their CLI and checkout context.
pub(super) fn touched_in(
    dir: &Path,
    servers: &[Repo],
    checkout: &dyn Fn(&str) -> Option<Repo>,
) -> BTreeMap<String, Vec<Key>> {
    let path = dir.join("thread").join("rows");
    let mut hosts: Vec<String> = servers
        .iter()
        .map(|s| format!("{:?}:{}", s.kind, s.host.to_ascii_lowercase()))
        .collect();
    hosts.sort();
    let cache_key = (path, hosts.join(","), String::new());
    let mut out: BTreeMap<String, Vec<Key>> = BTreeMap::new();
    for (host, key) in read_cached(dir, cache_key, &Scope::Folder { servers, checkout }) {
        out.entry(host).or_default().push(key);
    }
    out
}

fn read_cached(dir: &Path, cache_key: CacheKey, scope: &Scope<'_>) -> Vec<(String, Key)> {
    let path = dir.join("thread").join("rows");
    let Ok(meta) = fs::metadata(&path) else {
        return Vec::new();
    };
    let new_len = meta.len();
    let new_mtime = meta.modified().ok();
    let (start_offset, mut keys) = {
        let guard = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        match guard.get(&cache_key) {
            Some(c) if c.len == new_len && c.mtime == new_mtime && c.scanned == new_len => {
                return c.keys.clone();
            }
            Some(c) if new_len >= c.len && (c.mtime.is_none() || new_mtime >= c.mtime) => {
                (c.scanned, c.keys.clone())
            }
            _ => (0, Vec::new()),
        }
    };
    let Ok(mut file) = File::open(&path) else {
        return keys;
    };
    if start_offset > 0 && file.seek(SeekFrom::Start(start_offset)).is_err() {
        return keys;
    }
    let mut buf = Vec::new();
    if file.read_to_end(&mut buf).is_err() {
        return keys;
    }
    // Only advance the cached offset through complete newline-terminated records.
    let complete = buf.iter().rposition(|b| *b == b'\n').map_or(0, |p| p + 1);
    scan(&buf[..complete], scope, &mut keys);
    let new_scanned = start_offset + complete as u64;
    let mut out = keys.clone();
    if complete < buf.len() {
        scan(&buf[complete..], scope, &mut out);
    }
    let mut guard = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if guard.len() >= MAX_CACHE && !guard.contains_key(&cache_key) {
        guard.clear();
    }
    guard.insert(
        cache_key,
        Cached {
            len: start_offset + buf.len() as u64,
            scanned: new_scanned,
            mtime: new_mtime,
            keys,
        },
    );
    out
}

fn scan(bytes: &[u8], scope: &Scope<'_>, found: &mut Vec<(String, Key)>) {
    let has = |line: &[u8], what: &[u8]| line.windows(what.len()).any(|w| w == what);
    for line in bytes.split(|b| *b == b'\n') {
        // Most rows aren't a command's, and most commands no PR/MR's: those aren't parsed.
        if !has(line, b"\"step\":\"run\"")
            || !(has(line, b"pr ")
                || has(line, b"mr ")
                || has(line, b"/pulls/")
                || has(line, b"/-/merge_requests/")
                || has(line, b"/pull-requests/")
                || has(line, b"merge_requests/")
                || has(line, b"pullrequests/"))
        {
            continue;
        }
        let Ok(row) = serde_json::from_slice::<Value>(line) else {
            continue;
        };
        let Some(input) = row["input"].as_str() else {
            continue;
        };
        // A folder chat's own only: a fork's copy of its source's thread isn't.
        if scope.skip_inherited() && row["inherited"] == true {
            continue;
        }
        for part in input.split(['\n', ';', '&', '|']) {
            let words: Vec<&str> = part.split_whitespace().collect();
            let cli = command_cli(&words);
            if words.contains(&"api") {
                let explicit = cli.and_then(|k| explicit_host(k, input, &words));
                found.extend(
                    words
                        .iter()
                        .filter_map(|w| scope.api(w, cli, explicit.as_deref(), input)),
                );
            }
            let Some(at) = (words.windows(2))
                .position(|w| matches!(w[0], "pr" | "mr") && DETAIL.contains(&w[1]))
            else {
                found.extend(words.iter().filter_map(|w| scope.add_url(w)));
                continue;
            };
            let kind = match (cli, words[at]) {
                (Some(Kind::GitHub), "pr") => Kind::GitHub,
                (Some(Kind::GitLab), "mr") => Kind::GitLab,
                (Some(Kind::Bitbucket), "pr") => Kind::Bitbucket,
                _ => {
                    found.extend(words.iter().filter_map(|w| scope.add_url(w)));
                    continue;
                }
            };
            let explicit = explicit_host(kind, input, &words);
            let (mut rest, mut first, mut repo_arg) = (words[at + 2..].iter(), None, None);
            while let Some(w) = rest.next() {
                match *w {
                    "-R" | "--repo" => repo_arg = Some(rest.next().copied()),
                    w if w.starts_with("--repo=") => repo_arg = Some(Some(&w["--repo=".len()..])),
                    w if w.starts_with('-') => {}
                    w => first = first.or(Some(w)),
                }
            }
            if let Some(w) = first {
                let w = w.trim_matches(['"', '\'']);
                if let Ok(n) = w.trim_start_matches('#').parse() {
                    let target = match repo_arg {
                        Some(Some(raw)) => {
                            scope.resolve_repo_arg(raw, kind, explicit.as_deref(), input)
                        }
                        Some(None) => None,
                        None => scope.resolve_own(kind, explicit.as_deref(), input),
                    };
                    found.extend(target.map(|(host, r)| (host, (r, n))));
                }
                found.extend(scope.add_url(w));
            }
            if words[at + 1] == "create" {
                let printed = row["output"].as_str().unwrap_or("");
                found.extend(printed.split_whitespace().filter_map(|w| scope.add_url(w)));
            }
        }
    }
}
