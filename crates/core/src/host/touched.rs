//! Which PRs the session's own commands acted on, and which they only looked at, from its saved
//! rows [D175, D213].

mod scan;

use self::scan::{Find, How, scan};
use super::prs::Key;
use super::{Kind, Repo};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::SystemTime;

const MAX_CACHE: usize = 512;

#[derive(Clone)]
struct Cached {
    len: u64,
    scanned: u64,
    mtime: Option<SystemTime>,
    finds: Vec<Find>,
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

    /// A find's PR named whole, lower case: `host/owner/name#n`, as `row_ref` names its row.
    fn name(&self, host: &str, (other, n): &Key) -> String {
        let path = match (other, self) {
            (None, Self::Single { repo, .. }) => &repo.path,
            (other, _) => other.as_deref().unwrap_or(""),
        };
        format!("{host}/{path}#{n}").to_ascii_lowercase()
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
        let n = tail
            .split(|c: char| !c.is_ascii_digit())
            .next()?
            .parse()
            .ok()?;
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

/// The PRs the session's own commands acted on, in any repository on `repo`'s server [D175, D213],
/// and the names of those they only looked at, read incrementally from `thread/rows` by seeking
/// past already-scanned bytes.
pub(super) fn touched(
    dir: &Path,
    repo: &Repo,
    own: &dyn Fn(&str) -> Option<Option<String>>,
) -> (Vec<Key>, BTreeSet<String>) {
    let path = dir.join("thread").join("rows");
    let cache_key = (path, repo.host.to_ascii_lowercase(), repo.path.clone());
    let (acted, looked) = settled(dir, cache_key, &Scope::Single { repo, own });
    (acted.into_iter().map(|(_, key)| key).collect(), looked)
}

/// The PRs a folder chat's own commands acted on across `servers`, keyed by lower-case server
/// host, and the names of those they only looked at. Unqualified commands resolve their host once
/// from their CLI and checkout context.
pub(super) fn touched_in(
    dir: &Path,
    servers: &[Repo],
    checkout: &dyn Fn(&str) -> Option<Repo>,
) -> (BTreeMap<String, Vec<Key>>, BTreeSet<String>) {
    let path = dir.join("thread").join("rows");
    let mut hosts: Vec<String> = servers
        .iter()
        .map(|s| format!("{:?}:{}", s.kind, s.host.to_ascii_lowercase()))
        .collect();
    hosts.sort();
    let cache_key = (path, hosts.join(","), String::new());
    let (acted, looked) = settled(dir, cache_key, &Scope::Folder { servers, checkout });
    let mut out: BTreeMap<String, Vec<Key>> = BTreeMap::new();
    for (host, key) in acted {
        out.entry(host).or_default().push(key);
    }
    (out, looked)
}

/// The finds in two: acted on, and only looked at. A look counts as an act at a PR the user linked
/// to before it, as a review may only be told in the chat, and at one the chat watches.
fn settled(
    dir: &Path,
    cache_key: CacheKey,
    scope: &Scope<'_>,
) -> (Vec<(String, Key)>, BTreeSet<String>) {
    let watch = super::view::read_kept(dir.join("pr-watch.json"));
    let mut asked: BTreeSet<String> = (watch["prs"].as_array().into_iter().flatten())
        .filter(|_| watch["enabled"] == true)
        .filter_map(|p| Some(p.as_str()?.to_ascii_lowercase()))
        .collect();
    let (mut acted, mut names, mut looked) = (Vec::new(), BTreeSet::new(), BTreeSet::new());
    for (how, host, key) in read_cached(dir, cache_key, scope) {
        let name = scope.name(&host, &key);
        match how {
            How::Linked => {
                asked.insert(name);
            }
            How::Looked if !asked.contains(&name) => {
                looked.insert(name);
            }
            How::Acted | How::Looked => {
                names.insert(name);
                acted.push((host, key));
            }
        }
    }
    (acted, &looked - &names)
}

fn read_cached(dir: &Path, cache_key: CacheKey, scope: &Scope<'_>) -> Vec<Find> {
    let path = dir.join("thread").join("rows");
    let Ok(meta) = fs::metadata(&path) else {
        return Vec::new();
    };
    let new_len = meta.len();
    let new_mtime = meta.modified().ok();
    let (start_offset, mut finds) = {
        let guard = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        match guard.get(&cache_key) {
            Some(c) if c.len == new_len && c.mtime == new_mtime && c.scanned == new_len => {
                return c.finds.clone();
            }
            Some(c) if new_len >= c.len && (c.mtime.is_none() || new_mtime >= c.mtime) => {
                (c.scanned, c.finds.clone())
            }
            _ => (0, Vec::new()),
        }
    };
    let Ok(mut file) = File::open(&path) else {
        return finds;
    };
    if start_offset > 0 && file.seek(SeekFrom::Start(start_offset)).is_err() {
        return finds;
    }
    let mut buf = Vec::new();
    if file.read_to_end(&mut buf).is_err() {
        return finds;
    }
    // Only advance the cached offset through complete newline-terminated records.
    let complete = buf.iter().rposition(|b| *b == b'\n').map_or(0, |p| p + 1);
    scan(&buf[..complete], scope, &mut finds);
    let new_scanned = start_offset + complete as u64;
    let mut out = finds.clone();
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
            finds,
        },
    );
    out
}
