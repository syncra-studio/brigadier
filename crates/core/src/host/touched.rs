//! Which PRs the session's own commands looked at, from its saved rows [D175, D213].

use super::Repo;
use super::prs::Key;
use serde_json::Value;
use std::collections::HashMap;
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
    keys: Vec<Key>,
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

/// The PRs the session's own commands looked at in detail, in any repository on `repo`'s server
/// [D175, D213], read incrementally from `thread/rows` by seeking past already-scanned bytes.
pub(super) fn touched(
    dir: &Path,
    repo: &Repo,
    own: &dyn Fn(&str) -> Option<Option<String>>,
) -> Vec<Key> {
    let path = dir.join("thread").join("rows");
    let Ok(meta) = fs::metadata(&path) else {
        return Vec::new();
    };
    let new_len = meta.len();
    let new_mtime = meta.modified().ok();
    let cache_key: CacheKey = (path.clone(), repo.host.clone(), repo.path.clone());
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
    scan(&buf[..complete], repo, own, &mut keys);
    let new_scanned = start_offset + complete as u64;
    let mut out = keys.clone();
    if complete < buf.len() {
        scan(&buf[complete..], repo, own, &mut out);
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

fn scan(
    bytes: &[u8],
    repo: &Repo,
    own: &dyn Fn(&str) -> Option<Option<String>>,
    found: &mut Vec<Key>,
) {
    // `<slug>` or `<host>/<slug>`: None off this server; Some(None) for the session's own.
    let on = |path: &str| -> Option<Option<String>> {
        let path = path.trim_matches(['"', '\'', '/']);
        let path = match path.split_once('/') {
            Some((host, rest)) if host.eq_ignore_ascii_case(&repo.host) => rest,
            _ if super::hosted_slug(path) => return None,
            _ => path,
        };
        super::slug(path).then(|| (!path.eq_ignore_ascii_case(&repo.path)).then(|| path.into()))
    };
    let url = |word: &str| -> Option<Key> {
        let word = word.trim_matches(['"', '\'', '(', ')', '<', '>', ',', '.']);
        let (host, path, tail) = super::split_pr_url(word)?;
        if !host.eq_ignore_ascii_case(&repo.host) {
            return None;
        }
        let n = tail.split(['/', '#', '?']).next()?.parse().ok()?;
        Some((on(path)?, n))
    };
    // gh/glab/bkt API URLs referencing a single PR or MR.
    let api = |word: &str, input: &str| -> Option<Key> {
        let word = word.trim_matches(['"', '\'']);
        if let Some((_, rest)) = word.split_once("://") {
            let host = rest.split('/').next()?;
            if ![repo.host.clone(), format!("api.{}", repo.host)]
                .iter()
                .any(|h| h.eq_ignore_ascii_case(host))
            {
                return None;
            }
        }
        if let Some(at) = word.find("repos/") {
            let mut parts = word[at + "repos/".len()..].split('/');
            let (owner, name) = (parts.next()?, parts.next()?);
            if parts.next()? != "pulls" {
                return None;
            }
            let n = parts.next()?.split(['?', '#']).next()?.parse().ok()?;
            let there = match (owner, name) {
                ("{owner}", "{repo}") => own(input)?,
                _ => on(&format!("{owner}/{name}"))?,
            };
            return Some((there, n));
        }
        if let Some(at) = word.find("merge_requests/") {
            let tail = &word[at + "merge_requests/".len()..];
            let n = tail.split(['/', '?', '#']).next()?.parse().ok()?;
            return Some((own(input)?, n));
        }
        if let Some(at) = word.find("pullrequests/") {
            let tail = &word[at + "pullrequests/".len()..];
            let n = tail.split(['/', '?', '#']).next()?.parse().ok()?;
            return Some((own(input)?, n));
        }
        None
    };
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
        if repo.path.is_empty() && row["inherited"] == true {
            continue;
        }
        // gh told to ask another server, for the whole command or just one call.
        let other = |h: &str| !h.trim_matches(['"', '\'']).eq_ignore_ascii_case(&repo.host);
        let mut words = input.split([' ', '\t', '\n', ';', '&', '|']);
        if words.any(|w| w.strip_prefix("GH_HOST=").is_some_and(other)) {
            continue;
        }
        for part in input.split(['\n', ';', '&', '|']) {
            let words: Vec<&str> = part.split_whitespace().collect();
            let hostname = (words.iter().zip(words.iter().skip(1)))
                .find_map(|(w, next)| (*w == "--hostname").then_some(*next))
                .or_else(|| words.iter().find_map(|w| w.strip_prefix("--hostname=")));
            if words.contains(&"api") && !hostname.is_some_and(other) {
                found.extend(words.iter().filter_map(|w| api(w, input)));
            }
            let Some(at) = (words.windows(2))
                .position(|w| matches!(w[0], "pr" | "mr") && DETAIL.contains(&w[1]))
            else {
                found.extend(words.iter().filter_map(|w| url(w)));
                continue;
            };
            let (mut rest, mut first, mut there) = (words[at + 2..].iter(), None, None);
            while let Some(w) = rest.next() {
                match *w {
                    "-R" | "--repo" => there = Some(rest.next().and_then(|r| on(r))),
                    w if w.starts_with("--repo=") => there = Some(on(&w["--repo=".len()..])),
                    w if w.starts_with('-') => {}
                    w => first = first.or(Some(w)),
                }
            }
            // A repository on another server: not one this read can reach.
            if there == Some(None) {
                continue;
            }
            if let Some(w) = first {
                let w = w.trim_matches(['"', '\'']);
                if let Ok(n) = w.trim_start_matches('#').parse() {
                    let there = there.flatten().or_else(|| own(input));
                    found.extend(there.map(|there| (there, n)));
                }
                found.extend(url(w));
            }
            if words[at + 1] == "create" {
                let printed = row["output"].as_str().unwrap_or("");
                found.extend(printed.split_whitespace().filter_map(url));
            }
        }
    }
}
