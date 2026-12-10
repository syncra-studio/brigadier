//! The remote a branch pushes to and its URL, as git itself would pick them [D1030, D1060].

use super::{Checkout, read};
use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::io;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

struct CachedRemote {
    stamp: String,
    at: Instant,
    result: Result<String, String>,
}

static REMOTE_CACHE: Mutex<Option<HashMap<(PathBuf, String), CachedRemote>>> = Mutex::new(None);
const REMOTE_TTL: Duration = Duration::from_secs(30);

/// Local config file stamps (including a worktree's common config) so changes invalidate the cache.
fn config_stamp(checkout: &Checkout) -> String {
    let stamp_of =
        |p: PathBuf| fs::metadata(p).map_or_else(|_| "-".into(), |m| crate::os::stamp(&m));
    let own = stamp_of(checkout.git_dir.join("config"));
    let wt = stamp_of(checkout.git_dir.join("config.worktree"));
    let common = fs::read_to_string(checkout.git_dir.join("commondir"))
        .ok()
        .map(|s| checkout.git_dir.join(s.trim()).join("config"))
        .map(stamp_of)
        .unwrap_or_default();
    format!("{own}|{wt}|{common}")
}

/// The remote `branch` pushes to, in git's own order: its pushRemote, remote.pushDefault, its
/// remote, then origin, then the only remote there is. Cached per (git_dir, branch, config stamp).
pub fn remote(checkout: &Checkout, branch: &str) -> io::Result<String> {
    let stamp = config_stamp(checkout);
    let key = (checkout.git_dir.clone(), branch.to_string());
    {
        let guard = REMOTE_CACHE.lock().unwrap();
        if let Some(entry) = guard.as_ref().and_then(|m| m.get(&key))
            && entry.stamp == stamp
            && entry.at.elapsed() < REMOTE_TTL
        {
            return entry.result.clone().map_err(io::Error::other);
        }
    }
    let resolved = resolve_remote(checkout, branch);
    let stored = match &resolved {
        Ok(r) => Ok(r.clone()),
        Err(e) => Err(e.to_string()),
    };
    let mut guard = REMOTE_CACHE.lock().unwrap();
    let map = guard.get_or_insert_with(HashMap::new);
    if map.len() > 256 {
        map.clear();
    }
    map.insert(
        key,
        CachedRemote {
            stamp,
            at: Instant::now(),
            result: stored,
        },
    );
    resolved
}

fn resolve_remote(checkout: &Checkout, branch: &str) -> io::Result<String> {
    let never = AtomicBool::new(false);
    // One `git config --list --null` reads pushRemote, pushDefault, branch.remote and all remotes.
    let out = read(&checkout.root, &["config", "--list", "--null"], &never)?;
    let push_key = format!("branch.{branch}.pushremote");
    let branch_key = format!("branch.{branch}.remote");
    let (mut push_remote, mut push_default, mut branch_remote) = (None, None, None);
    let mut found_remotes = BTreeSet::new();
    for entry in out.split(|&b| b == 0) {
        if entry.is_empty() {
            continue;
        }
        let text = String::from_utf8_lossy(entry);
        let (k, v) = match text.split_once('\n') {
            Some((k, v)) => (k, v.trim()),
            None => continue,
        };
        let valid = !v.is_empty() && v != ".";
        if k == push_key {
            push_remote = valid.then(|| v.to_string());
        } else if k == "remote.pushdefault" {
            push_default = valid.then(|| v.to_string());
        } else if k == branch_key {
            branch_remote = valid.then(|| v.to_string());
        } else if let Some(rest) = k.strip_prefix("remote.") {
            for suffix in [".url", ".pushurl", ".fetch"] {
                if let Some(name) = rest.strip_suffix(suffix)
                    && !name.is_empty()
                {
                    found_remotes.insert(name.to_string());
                }
            }
        }
    }
    if let Some(remote) = push_remote.or(push_default).or(branch_remote) {
        return Ok(remote);
    }
    let remotes: Vec<String> = if found_remotes.is_empty() {
        remotes(checkout)?
    } else {
        found_remotes.into_iter().collect()
    };
    match &remotes[..] {
        [only] => Ok(only.clone()),
        _ if remotes.iter().any(|r| r == "origin") => Ok("origin".into()),
        [] => Err(io::Error::other(
            "This repository has no remote to push to.",
        )),
        _ => Err(io::Error::other(
            "This repository has several remotes and none is set for pushing.",
        )),
    }
}

/// The checkout's remotes, as `git remote` lists them.
pub fn remotes(checkout: &Checkout) -> io::Result<Vec<String>> {
    let out = read(&checkout.root, &["remote"], &AtomicBool::new(false))?;
    Ok(String::from_utf8_lossy(&out)
        .lines()
        .map(String::from)
        .collect())
}

/// Where `remote` pushes, as it was given before git's `insteadOf` rewrites: its pushurl, else
/// its url. That names the host and the repository the branch lands in.
pub fn url(checkout: &Checkout, remote: &str) -> io::Result<String> {
    let never = AtomicBool::new(false);
    let get = |key: String| read(&checkout.root, &["config", "--get", &key], &never);
    let out =
        get(format!("remote.{remote}.pushurl")).or_else(|_| get(format!("remote.{remote}.url")))?;
    Ok(String::from_utf8_lossy(&out).trim().to_string())
}
