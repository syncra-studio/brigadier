//! The branch item's quick pick [D1020, D1021]: what it lists, and its moves. A session's own branch
//! never switches, its pick only copies [D62]; only a folder of the user's own (a Local checkout,
//! the project folder) switches or makes branches, never while an agent works in it.

use super::{Checkout, Target, folder, lock, read};
use crate::{ids, session_dir, worktrees};
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::Path;
use std::sync::atomic::AtomicBool;

fn err<T>(message: impl Into<String>) -> io::Result<T> {
    Err(io::Error::other(message.into()))
}

/// What the folder's quick pick shows: the branches, newest first.
pub fn branches(checkout: &Checkout) -> io::Result<Value> {
    let stop = AtomicBool::new(false);
    let out = read(
        &checkout.root,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname)%00%(symref)%00%(committerdate:unix)%00%(authorname)%00%(subject)",
            "refs/heads",
            "refs/remotes",
        ],
        &stop,
    )?;
    let text = String::from_utf8_lossy(&out);
    let branches: Vec<Value> = (text.lines())
        .filter_map(|line| {
            let [name, symref, at, author, subject] = line.split('\0').collect::<Vec<_>>()[..]
            else {
                return None;
            };
            let (name, remote) = match name.strip_prefix("refs/heads/") {
                Some(local) => (local, false),
                None => (name.strip_prefix("refs/remotes/")?, true),
            };
            // A remote's HEAD only points at one of its branches.
            (symref.is_empty()).then(|| {
                json!({"name": name, "remote": remote, "atMs": at.parse::<u64>().unwrap_or(0) * 1000,
                    "author": author, "subject": subject})
            })
        })
        .collect();
    Ok(json!({"branches": branches}))
}

/// The sessions that work in this checkout, a subfolder of it or a folder chat above it included:
/// none may have their branch switched from under them while busy [D1021, D1082, D341]. Only a folder of the user's own asks.
pub fn sharing(data: &Path, checkout: &Checkout) -> Vec<String> {
    (ids(data).into_iter())
        .filter(|id| !session_dir(data, id).join("archived").exists())
        .filter(|id| {
            // A folder chat in its own folder works in every repo under it [D341].
            if !worktrees::made(&session_dir(data, id))
                && let Ok(spec) = crate::load(data, id)
                && crate::folder::chat(&spec)
            {
                return brigadier_frames::canonical(&spec.cwd)
                    .is_ok_and(|f| checkout.root.starts_with(f));
            }
            // Found without git first: only one under this checkout's folder is asked.
            folder(data, &Target::Session(id))
                .and_then(brigadier_frames::canonical)
                .is_ok_and(|f| f.starts_with(&checkout.root))
                && super::checkout(data, &Target::Session(id))
                    .is_ok_and(|c| c.root == checkout.root)
        })
        .collect()
}

/// The fence a switch holds: no turn starts in a shared folder meanwhile [D172, D1082].
pub fn fence(data: &Path, folder: &Path) -> io::Result<fs::File> {
    crate::rewind::checkout_lock_for(data, folder, true)
}

fn folder_only(checkout: &Checkout) -> io::Result<()> {
    match checkout.worktree {
        true => err("This chat works on its own branch, so it doesn't switch."),
        false => Ok(()),
    }
}

fn git(checkout: &Checkout, args: &[&str], stop: &AtomicBool) -> io::Result<()> {
    run(checkout, worktrees::command(&checkout.root), args, stop)
}

fn run(
    checkout: &Checkout,
    command: std::process::Command,
    args: &[&str],
    stop: &AtomicBool,
) -> io::Result<()> {
    let _held = lock(checkout, true, stop)?;
    // An add stores each changed file, minutes for many on Windows [D32].
    let secs = if args.first() == Some(&"add") {
        900
    } else {
        60
    };
    run_unlocked(command, args, secs, stop)
}

/// Runs git to its end, its own words the error when it fails; takes no lock.
pub(super) fn run_unlocked(
    mut command: std::process::Command,
    args: &[&str],
    secs: u64,
    stop: &AtomicBool,
) -> io::Result<()> {
    command.args(args);
    let out =
        brigadier_frames::system::run_until(&mut command, secs, stop).map_err(io::Error::other)?;
    match out.status.success() {
        true => Ok(()),
        false => err(String::from_utf8_lossy(&out.stderr).trim().to_string()),
    }
}

/// Marks `name` as a branch Create PR made, so a retry knows it isn't the base [D168]. Git drops it
/// with the branch.
pub fn mark(checkout: &Checkout, name: &str, stop: &AtomicBool) -> io::Result<()> {
    let key = format!("branch.{name}.brigadier-pr");
    git(checkout, &["config", "--local", &key, "true"], stop)
}

/// Whether Create PR made `name` (`mark`).
pub fn marked(checkout: &Checkout, name: &str) -> bool {
    let key = format!("branch.{name}.brigadier-pr");
    let never = AtomicBool::new(false);
    let out = crate::git::read(
        &checkout.root,
        &["config", "--local", "--get", &key],
        &never,
    );
    out.is_ok_and(|o| String::from_utf8_lossy(&o).trim() == "true")
}

fn check_name(checkout: &Checkout, name: &str) -> io::Result<()> {
    let ok = read(
        &checkout.root,
        &["check-ref-format", "--branch", name],
        &AtomicBool::new(false),
    );
    match ok.is_ok() && !name.starts_with('-') {
        true => Ok(()),
        false => err(format!("{name} isn't a name git takes for a branch.")),
    }
}

/// Switches a folder to `name`: a local branch, or a remote one (`origin/x`) as a new local
/// branch following it, as VS Code does [D1021]. The caller holds `fence` and found no one busy.
pub fn switch(checkout: &Checkout, name: &str, remote: bool, stop: &AtomicBool) -> io::Result<()> {
    folder_only(checkout)?;
    if name.starts_with('-') {
        return err(format!("No branch {name}."));
    }
    match remote {
        true => git(checkout, &["switch", "--quiet", "--track", name], stop),
        false => git(checkout, &["switch", "--quiet", name], stop),
    }
}

/// Commits everything changed in the folder as `message` [D168]; false when there was nothing.
pub fn commit_all(checkout: &Checkout, message: &str, stop: &AtomicBool) -> io::Result<bool> {
    // Keep status, `add -A`, and `commit` under one exclusive lock so no TOCTOU gap occurs.
    let _held = lock(checkout, true, stop)?;
    let changed = read(&checkout.root, &["status", "--porcelain"], stop)?;
    if changed.is_empty() {
        return Ok(false);
    }
    run_unlocked(
        worktrees::command(&checkout.root),
        &["add", "-A"],
        900,
        stop,
    )?;
    // Re-check index after `add -A`: e.g. reverted edits may leave nothing staged to commit.
    if read(&checkout.root, &["diff", "--cached", "--quiet"], stop).is_ok() {
        return Ok(false);
    }
    run_unlocked(
        worktrees::command(&checkout.root),
        &["commit", "--quiet", "-m", message],
        60,
        stop,
    )?;
    Ok(true)
}

/// What a push did [D168].
pub enum Pushed {
    /// Nothing: the branch isn't ahead of its upstream.
    Nothing,
    Done,
    /// Refused as not a fast-forward, as after a rebase: the remote's copy as last fetched, the
    /// lease a force push replaces only while the remote still has it.
    Rebased(String),
}

/// Pushes `branch` to `remote` when it has no upstream or is ahead of it, setting it as the
/// upstream [D168]. With `lease` (a `Rebased`'s, the user confirmed) it replaces the remote's copy,
/// only while that's still `lease`. With `hooks` (a trusted project's, proposed) the repository's
/// pre-push hooks run and may refuse it, Git LFS's upload among them.
pub fn push(
    checkout: &Checkout,
    remote: &str,
    branch: &str,
    hooks: bool,
    lease: Option<&str>,
    stop: &AtomicBool,
) -> io::Result<Pushed> {
    check_name(checkout, branch)?;
    // By its name, not HEAD: the folder may be on another branch by now. Allow force-push
    // (`lease.is_some()`) even when 0 commits ahead (e.g. reset backwards).
    if lease.is_none() {
        let range = format!("{branch}@{{upstream}}..{branch}");
        let ahead = read(&checkout.root, &["rev-list", "--count", &range], stop);
        if ahead.is_ok_and(|n| String::from_utf8_lossy(&n).trim() == "0") {
            return Ok(Pushed::Nothing);
        }
    }
    if remote.starts_with('-') {
        return err(format!("No remote {remote}."));
    }
    if lease.is_some_and(|sha| sha.is_empty() || !sha.bytes().all(|b| b.is_ascii_hexdigit())) {
        return err("That isn't a commit.");
    }
    let tracked = format!("refs/remotes/{remote}/{branch}");
    let before = read(
        &checkout.root,
        &["rev-parse", "--verify", "--quiet", &tracked],
        stop,
    )
    .map(|out| String::from_utf8_lossy(&out).trim().to_string());
    // Login PATH for git-lfs. A hook has no timeout of its own: one that hangs is ended only by
    // the push's 60 s deadline, and holds up only this dialog, not the branch fence.
    // To its own name and nowhere else: no push refspec of the remote's moves it onto another
    // branch, and no submodule or tag is published with it, so a PR's sheet shows all it publishes.
    let to = format!("refs/heads/{branch}:refs/heads/{branch}");
    let force = lease.map(|sha| format!("--force-with-lease=refs/heads/{branch}:{sha}"));
    let mut args = vec![
        "push",
        "--quiet",
        "--no-recurse-submodules",
        "--no-follow-tags",
        "-u",
    ];
    args.extend(force.as_deref());
    args.extend([remote, &to]);
    // Never hold the exclusive checkout lock across network push I/O; use NET_SECS (120 s).
    // git's status words ("[rejected] … (non-fast-forward)" / "(fetch first)") aren't translated.
    match run_unlocked(
        super::sync::net(checkout, hooks),
        &args,
        super::sync::NET_SECS,
        stop,
    ) {
        Ok(()) => Ok(Pushed::Done),
        Err(e) if lease.is_some() && e.to_string().contains("(stale info)") => err(format!(
            "{branch} on {remote} changed since you were asked, so nothing was pushed."
        )),
        Err(e) if lease.is_none() && e.to_string().contains("(fetch first)") => err(format!(
            "{branch} on {remote} has commits you don't have locally. Fetch or pull before pushing."
        )),
        Err(e) => match before {
            Ok(sha) if lease.is_none() && e.to_string().contains("(non-fast-forward)") => {
                Ok(Pushed::Rebased(sha))
            }
            Err(_) if lease.is_none() && e.to_string().contains("(non-fast-forward)") => {
                err(format!(
                    "{branch} on {remote} has commits you don't have locally. Fetch before pushing."
                ))
            }
            _ => Err(e),
        },
    }
}

/// Makes branch `name` from `from` (else what's checked out) and switches the folder to it.
pub fn create(
    checkout: &Checkout,
    name: &str,
    from: Option<&str>,
    stop: &AtomicBool,
) -> io::Result<()> {
    folder_only(checkout)?;
    check_name(checkout, name)?;
    let mut args = vec!["switch", "--quiet", "-c", name];
    if let Some(from) = from {
        if from.starts_with('-') {
            return err(format!("No branch {from}."));
        }
        args.push(from);
    }
    git(checkout, &args, stop)
}
