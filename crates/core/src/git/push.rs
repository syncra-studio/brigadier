//! The remote a branch pushes to and its URL, as git itself would pick them [D1030, D1060].

use super::{Checkout, read};
use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::io;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

#[derive(Clone)]
struct ConfigSnapshot {
    stamp: String,
    at: Instant,
    push_default: Option<String>,
    branch_push_remotes: HashMap<String, String>,
    branch_remotes: HashMap<String, String>,
    remotes: Vec<String>,
    pushurls: HashMap<String, String>,
    urls: HashMap<String, String>,
}

static CONFIG_CACHE: Mutex<Option<HashMap<PathBuf, ConfigSnapshot>>> = Mutex::new(None);
/// Local HEAD, repo config, worktree config, common config and global gitconfig are all stamped,
/// so the TTL only guards less common system/included config edits without expiring on the 30 s PR poll.
const REMOTE_TTL: Duration = Duration::from_secs(300);

/// Local HEAD and config file stamps (including a worktree's common config and global gitconfig)
/// so branch switches, detached HEAD transitions (`includeIf.onbranch`), and config edits invalidate
/// the cache immediately.
fn config_stamp(checkout: &Checkout) -> String {
    let stamp_of =
        |p: PathBuf| fs::metadata(p).map_or_else(|_| "-".into(), |m| crate::os::stamp(&m));
    let head_path = checkout.git_dir.join("HEAD");
    let head = fs::read_link(&head_path)
        .ok()
        .map(|p| format!("link:{}", p.to_string_lossy()))
        .or_else(|| fs::read_to_string(&head_path).ok())
        .map_or_else(|| "-".into(), |s| s.trim().to_string());
    let own = stamp_of(checkout.git_dir.join("config"));
    let wt = stamp_of(checkout.git_dir.join("config.worktree"));
    let common = fs::read_to_string(checkout.git_dir.join("commondir"))
        .ok()
        .map(|s| checkout.git_dir.join(s.trim()).join("config"))
        .map(stamp_of)
        .unwrap_or_default();
    let home = crate::adapters::home_path("");
    let global = stamp_of(home.join(".gitconfig"));
    let xdg = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".config"))
        .join("git/config");
    let xdg_stamp = stamp_of(xdg);
    format!("{head}|{own}|{wt}|{common}|{global}|{xdg_stamp}")
}

fn load_config(checkout: &Checkout) -> io::Result<ConfigSnapshot> {
    let stamp = config_stamp(checkout);
    {
        let guard = CONFIG_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = guard.as_ref().and_then(|m| m.get(&checkout.git_dir))
            && entry.stamp == stamp
            && entry.at.elapsed() < REMOTE_TTL
        {
            return Ok(entry.clone());
        }
    }
    let snapshot = read_config(checkout, stamp)?;
    let mut guard = CONFIG_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    let map = guard.get_or_insert_with(HashMap::new);
    if map.len() >= 256 {
        map.retain(|_, v| v.at.elapsed() < REMOTE_TTL);
        if map.len() >= 256 {
            map.clear();
        }
    }
    map.insert(checkout.git_dir.clone(), snapshot.clone());
    Ok(snapshot)
}

fn read_config(checkout: &Checkout, stamp: String) -> io::Result<ConfigSnapshot> {
    let never = AtomicBool::new(false);
    // One `git config --list --null` reads pushRemote, pushDefault, branch.remote, remotes and URLs.
    let out = read(&checkout.root, &["config", "--list", "--null"], &never)?;
    let mut push_default = None;
    let mut branch_push_remotes = HashMap::new();
    let mut branch_remotes = HashMap::new();
    let mut found_remotes: BTreeSet<String> = BTreeSet::new();
    let mut pushurls = HashMap::new();
    let mut urls = HashMap::new();
    for entry in out.split(|&b| b == 0) {
        if entry.is_empty() {
            continue;
        }
        let text = String::from_utf8_lossy(entry);
        let Some((k, v)) = text.split_once('\n') else {
            continue;
        };
        let v = v.trim();
        let valid = !v.is_empty() && v != ".";
        if k == "remote.pushdefault" {
            push_default = valid.then(|| v.to_string());
        } else if let Some(rest) = k.strip_prefix("branch.") {
            if let Some(name) = rest.strip_suffix(".pushremote")
                && !name.is_empty()
            {
                if valid {
                    branch_push_remotes.insert(name.to_string(), v.to_string());
                } else {
                    branch_push_remotes.remove(name);
                }
            } else if let Some(name) = rest.strip_suffix(".remote")
                && !name.is_empty()
            {
                if valid {
                    branch_remotes.insert(name.to_string(), v.to_string());
                } else {
                    branch_remotes.remove(name);
                }
            }
        } else if let Some(rest) = k.strip_prefix("remote.") {
            if let Some(name) = rest.strip_suffix(".pushurl")
                && !name.is_empty()
            {
                found_remotes.insert(name.to_string());
                pushurls.insert(name.to_string(), v.to_string());
            } else if let Some(name) = rest.strip_suffix(".url")
                && !name.is_empty()
            {
                found_remotes.insert(name.to_string());
                urls.insert(name.to_string(), v.to_string());
            } else if let Some(name) = rest.strip_suffix(".fetch")
                && !name.is_empty()
            {
                found_remotes.insert(name.to_string());
            }
        }
    }
    let non_empty_dir = |name: &str| {
        fs::read_dir(checkout.git_dir.join(name))
            .ok()
            .is_some_and(|mut d| d.next().is_some())
    };
    let remotes =
        if found_remotes.is_empty() || non_empty_dir("remotes") || non_empty_dir("branches") {
            list_remotes(checkout)?
        } else {
            found_remotes.into_iter().collect()
        };
    Ok(ConfigSnapshot {
        stamp,
        at: Instant::now(),
        push_default,
        branch_push_remotes,
        branch_remotes,
        remotes,
        pushurls,
        urls,
    })
}

fn list_remotes(checkout: &Checkout) -> io::Result<Vec<String>> {
    let out = read(&checkout.root, &["remote"], &AtomicBool::new(false))?;
    Ok(String::from_utf8_lossy(&out)
        .lines()
        .map(String::from)
        .collect())
}

/// The remote `branch` pushes to, in git's own order: its pushRemote, remote.pushDefault, its
/// remote, then origin, then the only remote there is. Cached per (git_dir, config stamp).
pub fn remote(checkout: &Checkout, branch: &str) -> io::Result<String> {
    let cfg = load_config(checkout)?;
    if !branch.is_empty()
        && let Some(r) = cfg.branch_push_remotes.get(branch)
    {
        return Ok(r.clone());
    }
    if let Some(r) = &cfg.push_default {
        return Ok(r.clone());
    }
    if !branch.is_empty()
        && let Some(r) = cfg.branch_remotes.get(branch)
    {
        return Ok(r.clone());
    }
    match &cfg.remotes[..] {
        [only] => Ok(only.clone()),
        _ if cfg.remotes.iter().any(|r| r == "origin") => Ok("origin".into()),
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
    Ok(load_config(checkout)?.remotes)
}

/// Where `remote` pushes, as it was given before git's `insteadOf` rewrites: its pushurl, else
/// its url. That names the host and the repository the branch lands in.
pub fn url(checkout: &Checkout, remote: &str) -> io::Result<String> {
    let cfg = load_config(checkout)?;
    if let Some(url) = cfg.pushurls.get(remote).or_else(|| cfg.urls.get(remote)) {
        return Ok(url.clone());
    }
    Err(io::Error::other(format!("Remote {remote} has no URL.")))
}
