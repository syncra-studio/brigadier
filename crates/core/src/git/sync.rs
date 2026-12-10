//! Auto-fetch of every published branch [D1026], and when each remote was last fetched. Git does the work.

use super::{Checkout, Target, checkout, read};
use crate::adapters::setup;
use crate::{ids, projects, session_dir, worktrees};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;

// Unknown after a daemon restart; a failed fetch never advances a successful fetch's time.
static FETCHED: Mutex<BTreeMap<(PathBuf, String), u64>> = Mutex::new(BTreeMap::new());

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
    FETCHED
        .lock()
        .unwrap()
        .get(&(common, remote.into()))
        .copied()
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
    let mut command = match hooks {
        true => worktrees::with_hooks(&checkout.root),
        false => worktrees::command(&checkout.root),
    };
    command
        .env("PATH", setup::login().path)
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
    command.args(["fetch", "--quiet", "--prune", "--", remote]);
    run(command, stop)?;
    FETCHED
        .lock()
        .unwrap()
        .insert((common_dir, remote.into()), brigadier_frames::log::now_ms());
    Ok(())
}

/// Auto-fetch [D1026]: each remote a published branch follows, once per repository, every session's
/// and project's. Grouped per common git dir (so two fetches never race in the same repo) and run
/// across a bounded worker pool so one hanging remote doesn't block all others.
pub fn fetch_published(data: &Path, stop: &AtomicBool) {
    let mut checkouts = vec![];
    for id in ids(data) {
        if !session_dir(data, &id).join("archived").exists() {
            checkouts.extend(checkout(data, &Target::Session(&id)).ok());
        }
    }
    for project in projects::list(data).unwrap_or_default() {
        checkouts.extend(checkout(data, &Target::Project(&project.id)).ok());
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
                    let next = queue.lock().unwrap().pop_front();
                    let Some((common_dir, remotes)) = next else {
                        break;
                    };
                    for (checkout, remote) in remotes {
                        if stop.load(Ordering::SeqCst) {
                            break;
                        }
                        if let Err(e) = fetch(&checkout, common_dir.clone(), &remote, stop) {
                            eprintln!(
                                "brigadier: fetching {remote} in {}: {e}",
                                checkout.root.display()
                            );
                        }
                    }
                }
            });
        }
    });
}
