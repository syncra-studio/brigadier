//! Auto-fetch of every published branch [D1026], and when each remote was last fetched. Git does the work.

use super::{Checkout, NOT_REPO, Target, checkout, push, read, read_by};
use crate::adapters::setup;
use crate::{folder, ids, projects, session_dir, worktrees};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

// Unknown after a daemon restart; a failed fetch never advances a successful fetch's time.
static FETCHED: Mutex<BTreeMap<(PathBuf, String), u64>> = Mutex::new(BTreeMap::new());
type FetchKey = (PathBuf, String);
type FetchFail = (String, u32, Instant, String);

/// Failed remotes backed off per `(common_dir, remote)`: `(remote_url, fails, retry_after, last_err)`.
static FAILED: Mutex<BTreeMap<FetchKey, FetchFail>> = Mutex::new(BTreeMap::new());

/// One fetch's panic never stops the others'.
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The git folder of the linked worktree `folder` is, read without git; None for any other layout,
/// or one not whole, which git itself is asked about.
pub(super) fn linked(folder: &Path) -> Option<PathBuf> {
    let (git_dir, common) = worktrees::branch::git_dirs(folder)?;
    (git_dir != common
        && git_dir.join("HEAD").is_file()
        && !git_dir.join("config.worktree").exists()
        && common.join("objects").is_dir()
        && common.join("refs").is_dir())
    .then_some(git_dir)
}

/// The top folder and git folder of the checkout `folder` is in, as git finds them.
pub(super) fn top(folder: &Path) -> io::Result<(PathBuf, PathBuf)> {
    let never = AtomicBool::new(false);
    let mut command = worktrees::command(folder);
    // English, so "not a git repository" is read whatever the user's language.
    command.env("LC_ALL", "C");
    let args = ["rev-parse", "--show-toplevel", "--absolute-git-dir"];
    // "(or any": a broken worktree's own "not a git repository: <path>" keeps its reason.
    let out = read_by(command, &args, &never).map_err(|e| {
        match e.to_string().contains("not a git repository (or any") {
            true => io::Error::other(NOT_REPO),
            false => e,
        }
    })?;
    let text = String::from_utf8(out).map_err(io::Error::other)?;
    match text.lines().collect::<Vec<_>>()[..] {
        [root, git_dir] => Ok((root.into(), git_dir.into())),
        _ => err(format!("{} isn't a git checkout", folder.display())),
    }
}

/// The git folder all of a repository's worktrees share, read without git where its layout is known.
pub(super) fn common(checkout: &Checkout) -> Option<PathBuf> {
    if let Some((_, common)) = worktrees::branch::git_dirs(&checkout.root) {
        return brigadier_frames::canonical(common).ok();
    }
    let out = read(
        &checkout.root,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        &AtomicBool::new(false),
    )
    .ok()?;
    brigadier_frames::canonical(String::from_utf8_lossy(&out).trim()).ok()
}

pub fn fetched_at(checkout: &Checkout, remote: &str) -> Option<u64> {
    let common = common(checkout)?;
    lock(&FETCHED).get(&(common, remote.into())).copied()
}

/// Proposed: a pull, push, or fetch gives up after this.
pub(super) const NET_SECS: u64 = 120;

fn err<T>(message: impl Into<String>) -> io::Result<T> {
    Err(io::Error::other(message.into()))
}

/// The branch a plain HEAD file names, empty when it's detached; None: git must be asked (a link, a
/// reftable's stub, which names `.invalid`, or a branch that only stands for another).
fn head(checkout: &Checkout) -> Option<String> {
    let path = checkout.git_dir.join("HEAD");
    if !fs::symlink_metadata(&path).ok()?.is_file() {
        return None;
    }
    let text = fs::read_to_string(path).ok()?;
    let text = text.trim_end();
    if matches!(text.len(), 40 | 64) && text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Some(String::new());
    }
    let branch = text.strip_prefix("ref: refs/heads/")?;
    let (_, common) = worktrees::branch::git_dirs(&checkout.root)?;
    let alias = fs::read_to_string(common.join("refs/heads").join(branch))
        .is_ok_and(|text| text.starts_with("ref:"));
    (!branch.is_empty() && branch != ".invalid" && !alias).then(|| branch.to_string())
}

/// The checked-out branch.
pub fn branch(checkout: &Checkout) -> io::Result<String> {
    const NONE: &str = "This checkout isn't on a branch.";
    match head(checkout) {
        Some(branch) if branch.is_empty() => return err(NONE),
        Some(branch) => return Ok(branch),
        None => {}
    }
    let out = read(
        &checkout.root,
        &["symbolic-ref", "--quiet", "--short", "HEAD"],
        &AtomicBool::new(false),
    )
    .or_else(|_| err(NONE))?;
    Ok(String::from_utf8_lossy(&out).trim().to_string())
}

/// Git in the checkout with the network's settings: never a prompt, and the trusted project's hooks.
pub(super) fn net(checkout: &Checkout, hooks: bool) -> std::process::Command {
    let path = setup::login().path;
    let mut command = match hooks {
        true => worktrees::with_hooks_in(&checkout.root, Some(path.as_ref())),
        false => worktrees::command_in(&checkout.root, Some(path.as_ref())),
    };
    command.env("PATH", path).env("GCM_INTERACTIVE", "never");
    command
}

fn run(mut command: std::process::Command, stop: &AtomicBool) -> io::Result<()> {
    let out = setup::run_until(&mut command, NET_SECS, stop).map_err(io::Error::other)?;
    match out.status.success() {
        true => Ok(()),
        false => err(String::from_utf8_lossy(&out.stderr).trim().to_string()),
    }
}

/// Fetches `remote` quietly with `--prune`, recording the fetch timestamp under `common_dir`.
fn fetch(
    checkout: &Checkout,
    common_dir: PathBuf,
    remote: &str,
    stop: &AtomicBool,
) -> io::Result<()> {
    let mut command = net(checkout, false);
    // English, so `permanent_fetch_err` reads it, and no password dialog in the background.
    command.env("LC_ALL", "C").args([
        "-c",
        "core.askPass=",
        "fetch",
        "--quiet",
        "--prune",
        "--",
        remote,
    ]);
    run(command, stop)?;
    let key = (common_dir, remote.into());
    lock(&FAILED).remove(&key);
    lock(&FETCHED).insert(key, brigadier_frames::log::now_ms());
    Ok(())
}

fn permanent_fetch_err(msg: &str) -> bool {
    let low = msg.to_ascii_lowercase();
    [
        "repository not found",
        "does not appear to be a git repository",
        "could not read username",
        "authentication failed",
        "permission denied",
        "access rights",
    ]
    .iter()
    .any(|p| low.contains(p))
}

/// Auto-fetch [D1026]: each remote a published branch follows, once per repository, every session's
/// (including folder chats' claimed repos) and project's. Grouped per common git dir (so two
/// fetches never race in the same repo) and run across a bounded worker pool so one hanging remote
/// doesn't block all others.
pub fn fetch_published(data: &Path, stop: &AtomicBool) {
    let mut checkouts = vec![];
    for id in ids(data) {
        if stop.load(Ordering::SeqCst) {
            return;
        }
        let dir = session_dir(data, &id);
        if dir.join("archived").exists() {
            continue;
        }
        let claims = folder::claims(&dir);
        if claims.is_empty() {
            checkouts.extend(checkout(data, &Target::Session(&id)).ok());
        } else {
            for (repo, _) in claims {
                if stop.load(Ordering::SeqCst) {
                    return;
                }
                checkouts.extend(checkout(data, &Target::Repo(&id, &repo)).ok());
            }
        }
    }
    for project in projects::list(data).unwrap_or_default() {
        if stop.load(Ordering::SeqCst) {
            return;
        }
        if project.kind != folder::KIND {
            checkouts.extend(checkout(data, &Target::Project(&project.id)).ok());
        }
    }
    let mut looked = BTreeSet::<PathBuf>::new();
    let mut seen = BTreeSet::<(PathBuf, String)>::new();
    let mut by_repo: BTreeMap<PathBuf, Vec<(Checkout, String, String)>> = BTreeMap::new();
    for checkout in checkouts {
        if stop.load(Ordering::SeqCst) {
            return;
        }
        // Chats sharing a folder are one checkout.
        if !looked.insert(checkout.git_dir.clone()) {
            continue;
        }
        let Ok(branch) = branch(&checkout) else {
            continue;
        };
        let Some((remote, url)) = push::follows(&checkout, &branch) else {
            continue;
        };
        let Some(common_dir) = common(&checkout) else {
            continue;
        };
        if seen.insert((common_dir.clone(), remote.clone())) {
            by_repo
                .entry(common_dir)
                .or_default()
                .push((checkout, remote, url));
        }
    }
    // A failure no longer fetched is forgotten: a repository removed, a branch no longer published.
    lock(&FAILED).retain(|key, _| seen.contains(key));
    if by_repo.is_empty() {
        return;
    }
    let workers = by_repo.len().min(4);
    let queue = Mutex::new(by_repo.into_iter().collect::<VecDeque<_>>());
    thread::scope(|s| {
        for _ in 0..workers {
            let queue = &queue;
            s.spawn(move || {
                while !stop.load(Ordering::SeqCst) {
                    let next = lock(queue).pop_front();
                    let Some((common_dir, remotes)) = next else {
                        break;
                    };
                    for (checkout, remote, url) in remotes {
                        if stop.load(Ordering::SeqCst) {
                            break;
                        }
                        let key = (common_dir.clone(), remote.clone());
                        let skip = lock(&FAILED)
                            .get(&key)
                            .is_some_and(|(u, _, until, _)| *u == url && Instant::now() < *until);
                        if skip {
                            continue;
                        }
                        if let Err(e) = fetch(&checkout, common_dir.clone(), &remote, stop) {
                            let msg = e.to_string();
                            let mut failed = lock(&FAILED);
                            let prev = failed.get(&key).filter(|(u, ..)| *u == url);
                            let n = prev.map_or(0, |(_, n, ..)| n.saturating_add(1));
                            let same = prev.is_some_and(|(_, _, _, last)| last == &msg);
                            let wait = if permanent_fetch_err(&msg) {
                                Duration::from_secs((3600u64 << n.min(3)).min(6 * 3600))
                            } else {
                                Duration::from_secs((300u64 << n.min(4)).min(3600))
                            };
                            failed.insert(key, (url, n, Instant::now() + wait, msg.clone()));
                            drop(failed);
                            if !same {
                                eprintln!(
                                    "brigadier: fetching {remote} in {}: {msg}",
                                    checkout.root.display()
                                );
                            }
                        }
                    }
                }
            });
        }
    });
}
