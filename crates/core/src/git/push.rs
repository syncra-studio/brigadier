//! The remote a branch pushes to and its URL, as git itself would pick them [D1030, D1060]. All
//! are read from git at each call, so no push goes by an old one; only `shown`, `shown_destination`
//! and `follows` keep what they read.

use super::{Checkout, read, sync};
use brigadier_frames::system::home_path;
use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

struct ConfigSnapshot {
    stamp: String,
    /// The one git folder and HEAD it holds for; None: every worktree of its repository.
    only: Option<(PathBuf, String)>,
    /// The files `includeIf` rules name, their conditions met or not.
    conditional: BTreeSet<PathBuf>,
    /// Whether one of those set something read here when this was read, whatever it holds since.
    varies: bool,
    at: Instant,
    /// Each file git read it from or was told to include, there or not, with its stamp.
    files: Vec<(PathBuf, String)>,
    push_default: Option<String>,
    branch_push_remotes: HashMap<String, String>,
    branch_remotes: HashMap<String, String>,
    remotes: Vec<String>,
    pushurls: HashMap<String, String>,
    urls: HashMap<String, String>,
}

static CONFIG_CACHE: Mutex<Option<HashMap<PathBuf, Arc<ConfigSnapshot>>>> = Mutex::new(None);
/// Longer than the watch's 60 s between reads, or each would ask git again: every file it came from
/// is stamped, so this only bounds what no file tells (a system config first made).
const REMOTE_TTL: Duration = Duration::from_secs(300);

fn stamp_of(path: impl AsRef<Path>) -> String {
    fs::metadata(path).map_or_else(|_| "-".into(), |m| crate::os::stamp(&m))
}

/// Which checkout it is, for config that depends on that: its git folder and HEAD, so branch
/// switches and detached HEAD transitions (`includeIf.onbranch`) invalidate the cache.
fn own(checkout: &Checkout) -> (PathBuf, String) {
    let head_path = checkout.git_dir.join("HEAD");
    let head = fs::read_link(&head_path)
        .ok()
        .map(|p| format!("link:{}", p.to_string_lossy()))
        .or_else(|| fs::read_to_string(&head_path).ok())
        .map_or_else(|| "-".into(), |s| s.trim().to_string());
    (checkout.git_dir.clone(), head)
}

/// Config file stamps (a worktree's own and its repository's, and the user's own, which may not be
/// there yet), so config edits invalidate the cache.
fn config_stamp(checkout: &Checkout, common: &Path) -> String {
    let wt = stamp_of(checkout.git_dir.join("config.worktree"));
    let common = stamp_of(common.join("config"));
    let home = home_path("");
    let global = stamp_of(home.join(".gitconfig"));
    let xdg = std::env::var_os("XDG_CONFIG_HOME").map_or(home.join(".config"), PathBuf::from);
    let xdg = stamp_of(xdg.join("git/config"));
    format!("{wt}|{common}|{global}|{xdg}")
}

/// Whether the file an `includeIf` rule names sets nothing read here, so whichever worktrees the
/// rule holds in, they read the same. One git can't read or parse, or that includes more, may.
fn harmless(checkout: &Checkout, file: &Path) -> bool {
    let Some(file) = file.to_str() else {
        return false;
    };
    let args = ["config", "--file", file, "--list", "--name-only", "--null"];
    read(&checkout.root, &args, &AtomicBool::new(false))
        .is_ok_and(|out| !String::from_utf8_lossy(&out).split('\0').any(is_read))
}

/// Whether a config key is one read here, or includes a file that may set one.
fn is_read(key: &str) -> bool {
    let section = key.split('.').next().unwrap_or_default();
    (["remote", "branch", "include", "includeif"].iter()).any(|s| section.eq_ignore_ascii_case(s))
}

/// The checkout's config as last read, one read for all of a repository's worktrees unless
/// something may make theirs differ: a `config.worktree`, or an `includeIf` that isn't `harmless`.
fn load_config(checkout: &Checkout) -> io::Result<Arc<ConfigSnapshot>> {
    let common = sync::common(checkout).unwrap_or_else(|| checkout.git_dir.clone());
    let shared = common.join("config");
    let stamp = config_stamp(checkout, &common);
    let own = own(checkout);
    {
        let guard = CONFIG_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        for key in [&shared, &checkout.git_dir] {
            if let Some(entry) = guard.as_ref().and_then(|m| m.get(key))
                && entry.stamp == stamp
                && entry.only.as_ref().is_none_or(|only| *only == own)
                && entry.at.elapsed() < REMOTE_TTL
                && entry.files.iter().all(|(path, was)| stamp_of(path) == *was)
            {
                return Ok(entry.clone());
            }
        }
    }
    let mut snapshot = read_config(checkout)?;
    // Stamped before the read, so an edit during it is read again.
    snapshot.stamp = stamp;
    let same = !snapshot.varies
        && !checkout.git_dir.join("config.worktree").exists()
        && (snapshot.conditional.iter()).all(|file| harmless(checkout, file));
    let key = if same { shared } else { own.0.clone() };
    snapshot.only = (!same).then_some(own);
    let snapshot = Arc::new(snapshot);
    let mut guard = CONFIG_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    let map = guard.get_or_insert_with(HashMap::new);
    if map.len() >= 256 {
        map.retain(|_, v| v.at.elapsed() < REMOTE_TTL);
        if map.len() >= 256 {
            map.clear();
        }
    }
    map.insert(key, snapshot.clone());
    Ok(snapshot)
}

fn read_config(checkout: &Checkout) -> io::Result<ConfigSnapshot> {
    let never = AtomicBool::new(false);
    // One `git config --list` reads pushRemote, pushDefault, branch.remote, remotes and URLs, each
    // after the file it's from.
    let args = ["config", "--list", "--show-origin", "--null"];
    let out = read(&checkout.root, &args, &never)?;
    let mut files: BTreeSet<PathBuf> = BTreeSet::new();
    let mut conditional: BTreeSet<PathBuf> = BTreeSet::new();
    let mut varies = false;
    let mut push_default = None;
    let mut branch_push_remotes = HashMap::new();
    let mut branch_remotes = HashMap::new();
    let mut found_remotes: BTreeSet<String> = BTreeSet::new();
    let mut pushurls = HashMap::new();
    let mut urls = HashMap::new();
    let mut fields = out.split(|&b| b == 0);
    while let (Some(origin), Some(entry)) = (fields.next(), fields.next()) {
        let origin = String::from_utf8_lossy(origin);
        let file = (origin.strip_prefix("file:")).map(|path| checkout.root.join(path));
        let text = String::from_utf8_lossy(entry);
        let Some((k, v)) = text.split_once('\n') else {
            continue;
        };
        varies |= is_read(k) && file.as_ref().is_some_and(|f| conditional.contains(f));
        let v = v.trim();
        let valid = !v.is_empty() && v != ".";
        // An included file with nothing in it yet is no entry's origin.
        if k == "include.path" || k.starts_with("includeif.") && k.ends_with(".path") {
            let dir = (file.as_deref().and_then(Path::parent)).unwrap_or(&checkout.root);
            let included = match v.strip_prefix("~/") {
                Some(rest) => home_path(rest),
                None => dir.join(v),
            };
            if k != "include.path" {
                conditional.insert(included.clone());
            }
            files.insert(included);
        }
        files.extend(file);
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
    let common = sync::common(checkout).unwrap_or_else(|| checkout.git_dir.clone());
    let non_empty_dir = |name: &str| {
        fs::read_dir(common.join(name))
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
        stamp: String::new(),
        only: None,
        conditional,
        varies,
        at: Instant::now(),
        files: (files.into_iter())
            .map(|path| {
                let stamp = stamp_of(&path);
                (path, stamp)
            })
            .collect(),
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

impl ConfigSnapshot {
    /// The remote `branch` pushes to, in git's own order: its pushRemote, remote.pushDefault, its
    /// remote, then origin, then the only remote there is.
    fn remote(&self, branch: &str) -> io::Result<String> {
        if !branch.is_empty()
            && let Some(r) = self.branch_push_remotes.get(branch)
        {
            return Ok(r.clone());
        }
        if let Some(r) = &self.push_default {
            return Ok(r.clone());
        }
        if !branch.is_empty()
            && let Some(r) = self.branch_remotes.get(branch)
        {
            return Ok(r.clone());
        }
        match &self.remotes[..] {
            [only] => Ok(only.clone()),
            _ if self.remotes.iter().any(|r| r == "origin") => Ok("origin".into()),
            [] => Err(io::Error::other(
                "This repository has no remote to push to.",
            )),
            _ => Err(io::Error::other(
                "This repository has several remotes and none is set for pushing.",
            )),
        }
    }

    /// Where `remote` pushes, as it was given before git's `insteadOf` rewrites: its pushurl, else
    /// its url. That names the host and the repository the branch lands in.
    fn url(&self, remote: &str) -> io::Result<String> {
        if let Some(url) = self.pushurls.get(remote).or_else(|| self.urls.get(remote)) {
            return Ok(url.clone());
        }
        Err(io::Error::other(format!("Remote {remote} has no URL.")))
    }
}

/// The remote `branch` pushes to.
pub fn remote(checkout: &Checkout, branch: &str) -> io::Result<String> {
    read_config(checkout)?.remote(branch)
}

/// `remote`, as last read while git's config is unchanged: for the status, read again and again.
/// Only to show, never to push by.
pub fn shown(checkout: &Checkout, branch: &str) -> io::Result<String> {
    load_config(checkout)?.remote(branch)
}

/// The remote `branch` pushes to, and that one's URL.
pub fn destination(checkout: &Checkout, branch: &str) -> io::Result<(String, String)> {
    let cfg = read_config(checkout)?;
    let remote = cfg.remote(branch)?;
    let url = cfg.url(&remote)?;
    Ok((remote, url))
}

/// `destination` as last read while git's config is unchanged, and every remote's name: for a chat's
/// PRs, read again and again. Never to push by.
pub(crate) fn shown_destination(
    checkout: &Checkout,
    branch: &str,
) -> io::Result<(String, String, Vec<String>)> {
    let cfg = load_config(checkout)?;
    let remote = cfg.remote(branch)?;
    let url = cfg.url(&remote)?;
    Ok((remote, url, cfg.remotes.clone()))
}

/// The remote `branch` follows and its URL (empty without one), as last read while git's config is
/// unchanged; None for a branch not published.
pub(super) fn follows(checkout: &Checkout, branch: &str) -> Option<(String, String)> {
    let cfg = load_config(checkout).ok()?;
    let remote = cfg.branch_remotes.get(branch)?.clone();
    let url = cfg.urls.get(&remote).cloned().unwrap_or_default();
    Some((remote, url))
}

/// The URL each of the checkout's remotes pushes to, in `git remote`'s order, those that have one.
pub fn urls(checkout: &Checkout) -> io::Result<Vec<String>> {
    let cfg = read_config(checkout)?;
    Ok((cfg.remotes.iter())
        .filter_map(|r| cfg.url(r).ok())
        .collect())
}
