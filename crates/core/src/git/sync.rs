//! Auto-fetch of every published branch [D1026], and when each remote was last fetched. Git does the work.

use super::{Checkout, Target, checkout, read};
use crate::adapters::setup;
use crate::{folder, ids, projects, session_dir, worktrees};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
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

fn common(checkout: &Checkout) -> Option<PathBuf> {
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

pub(super) fn config(checkout: &Checkout, key: &str) -> Option<String> {
    read(
        &checkout.root,
        &["config", "--get", key],
        &AtomicBool::new(false),
    )
    .ok()
    .map(|out| String::from_utf8_lossy(&out).trim().to_string())
    .filter(|value| !value.is_empty())
}

/// The checked-out branch.
pub fn branch(checkout: &Checkout) -> io::Result<String> {
    let out = read(
        &checkout.root,
        &["symbolic-ref", "--quiet", "--short", "HEAD"],
        &AtomicBool::new(false),
    )
    .or_else(|_| err("This checkout isn't on a branch."))?;
    Ok(String::from_utf8_lossy(&out).trim().to_string())
}

/// Git in the checkout with the network's settings: never a prompt, and the trusted project's hooks.
pub(super) fn net(checkout: &Checkout, hooks: bool) -> std::process::Command {
    let path = setup::login().path;
    let mut command = match hooks {
        true => worktrees::with_hooks_in(&checkout.root, Some(path.as_ref())),
        false => worktrees::command_in(&checkout.root, Some(path.as_ref())),
    };
    command
        .env("PATH", path)
        .env("GCM_INTERACTIVE", "never");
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
    let mut seen = BTreeSet::<(PathBuf, String)>::new();
    let mut by_repo: BTreeMap<PathBuf, Vec<(Checkout, String)>> = BTreeMap::new();
    for checkout in checkouts {
        if stop.load(Ordering::SeqCst) {
            return;
        }
        let Ok(branch) = branch(&checkout) else {
            continue;
        };
        let Some(remote) = config(&checkout, &format!("branch.{branch}.remote")) else {
            continue;
        };
        if remote == "." {
            continue;
        }
        let Some(common_dir) = common(&checkout) else {
            continue;
        };
        if seen.insert((common_dir.clone(), remote.clone())) {
            by_repo
                .entry(common_dir)
                .or_default()
                .push((checkout, remote));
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
                    for (checkout, remote) in remotes {
                        if stop.load(Ordering::SeqCst) {
                            break;
                        }
                        let url =
                            config(&checkout, &format!("remote.{remote}.url")).unwrap_or_default();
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
