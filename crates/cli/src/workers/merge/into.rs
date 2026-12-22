//! One merge of a worker's branch into its lead's checkout of one repository, for the queue
//! (`merge`): worked out in memory, its commit written, then the lead's checkout fast-forwarded
//! to it under the checkout's fence and lock, so no branch switch comes between the look and it.

use crate::workers::overlap;
use brigadier_core as core;
use std::collections::BTreeSet;
use std::fs::{self, OpenOptions};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io;
use std::path::Path;
use std::sync::atomic::AtomicBool;

/// Merges `branch` into `base`, checked out in `to`, if git finds no conflict and the lead's own
/// uncommitted files are none the merge changes: its state, note, and the new merge commit when
/// `to`'s HEAD moved (None when already an ancestor or not merged). A `base` that is a commit is
/// a detached lead's, merged into while its HEAD is at that commit or past it.
pub(super) fn into(
    data: &Path,
    to: &str,
    branch: &str,
    base: &str,
) -> (&'static str, String, Option<String>) {
    let wait = |n: String| ("waiting_lead", n, None);
    if let Some(why) = place(to, base) {
        return wait(why);
    }
    let tip = format!("refs/heads/{branch}^{{commit}}");
    let (Some(ours), Some(tip)) = (
        git(to, &["rev-parse", "HEAD"]),
        git(to, &["rev-parse", &tip]),
    ) else {
        return wait(format!("git couldn't read {base} or {branch}."));
    };
    if git(to, &["merge-base", "--is-ancestor", &tip, &ours]).is_some() {
        return ("merged", String::new(), None);
    }
    // No merge driver of the repository's own is used, as Land's check [D181].
    let tree = match core::worktrees::merge_tree(Path::new(to), &ours, &tip) {
        Some(Ok(t)) => t,
        Some(Err(paths)) => {
            return (
                "conflict",
                format!("It conflicts with {base} in {}.", list(&paths)),
                None,
            );
        }
        None => {
            return wait(
                "git can't merge it safely here (a merge driver of the repository's own, or a git older than 2.40): land it by hand.".into(),
            );
        }
    };
    let changed: BTreeSet<String> =
        git(to, &["diff-tree", "-r", "--name-only", "-z", &ours, &tree])
            .unwrap_or_default()
            .split('\0')
            .filter(|p| !p.is_empty())
            .map(String::from)
            .collect();
    let message = format!("Merge branch '{branch}' into {base}");
    let made = git(
        to,
        &[
            "commit-tree",
            &tree,
            "-p",
            &ours,
            "-p",
            &tip,
            "-m",
            &message,
        ],
    );
    let Some(commit) = made else {
        return wait("git couldn't write the merge commit.".into());
    };
    // Its lead's folder held from its look to its fast-forward: no switch, turn or merge between.
    let folder = Path::new(to);
    let held = core::git::at(data, folder).and_then(|c| {
        let fence = core::git::branch::fence(data, folder)?;
        Ok((fence, core::git::lock(&c, true, &AtomicBool::new(false))?))
    });
    let Ok(_held) = held else {
        return wait("Its lead's folder couldn't be held; Brigadier tries again.".into());
    };
    if place(to, base).is_some() || git(to, &["rev-parse", "HEAD"]).as_ref() != Some(&ours) {
        return wait("Its lead's folder moved meanwhile; Brigadier tries again.".into());
    }
    let Some(status) = git(
        to,
        &["status", "--porcelain", "-z", "--untracked-files=all"],
    ) else {
        return wait("git couldn't read its lead's folder.".into());
    };
    let both: Vec<String> = (overlap::paths(&status).into_iter())
        .filter(|p| changed.contains(p))
        .collect();
    if !both.is_empty() {
        return wait(format!(
            "Uncommitted changes in its lead's folder touch {}, which the merge changes.",
            list(&both)
        ));
    }
    // A fast-forward to it: git touches no file of the lead's own, ignored ones too, or refuses
    // and changes nothing.
    let ff = ["merge", "--ff-only", "--no-edit", "--no-overwrite-ignore"];
    match run(to, &[&ff[..], &[commit.as_str()]].concat()) {
        Some((0, _, _)) => ("merged", String::new(), Some(commit)),
        Some((_, _, err)) if err.contains("would be overwritten") => {
            let paths: Vec<String> = (err.lines())
                .filter_map(|l| l.strip_prefix('\t').map(String::from))
                .collect();
            wait(format!(
                "Files in its lead's folder that git doesn't track or ignores ({}) would be overwritten by the merge; Brigadier leaves them, so move them and it merges.",
                list(&paths)
            ))
        }
        Some((_, _, err)) => wait(format!(
            "git refused the merge: {}",
            err.lines().next().unwrap_or("").trim()
        )),
        None => wait("git didn't answer.".into()),
    }
}

/// Why `to` can't take a merge into `base` now: on another branch, detached away from it, or
/// mid-merge, -rebase, -cherry-pick or -revert. None when it can.
fn place(to: &str, base: &str) -> Option<String> {
    match git(to, &["symbolic-ref", "--quiet", "--short", "HEAD"]) {
        Some(h) if h == base => {}
        Some(h) => return Some(format!("Its lead's folder is on {h}, not {base}.")),
        // A detached lead's base is its commit: HEAD at it, or past it.
        None if oid(base) && git(to, &["merge-base", "--is-ancestor", base, "HEAD"]).is_some() => {}
        None => {
            return Some(format!(
                "Its lead's folder isn't on {base} (detached, or mid-rebase)."
            ));
        }
    }
    let rebase = git(
        to,
        &[
            "rev-parse",
            "--git-path",
            "rebase-merge",
            "--git-path",
            "rebase-apply",
        ],
    );
    if (rebase.unwrap_or_default().lines()).any(|p| Path::new(to).join(p).exists()) {
        return Some("Its lead's folder is mid-rebase.".into());
    }
    for (head, what) in [
        ("MERGE_HEAD", "merge"),
        ("CHERRY_PICK_HEAD", "cherry-pick"),
        ("REVERT_HEAD", "revert"),
    ] {
        if git(to, &["rev-parse", "-q", "--verify", head]).is_some() {
            return Some(format!("Its lead's folder is mid-{what}."));
        }
    }
    None
}

/// What a wait on `to` depends on, in a word: its HEAD, branch and files, and `branch`'s tip.
pub(super) fn seen(to: &str, branch: &str) -> String {
    let status = [
        "status",
        "--porcelain=v2",
        "--branch",
        "-z",
        "--untracked-files=all",
    ];
    let mut h = DefaultHasher::new();
    (
        git(to, &status),
        git(to, &["rev-parse", &format!("refs/heads/{branch}")]),
    )
        .hash(&mut h);
    format!("{:016x}", h.finish())
}

/// A commit's full id.
fn oid(s: &str) -> bool {
    matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// "a, b and 3 more".
fn list(paths: &[String]) -> String {
    let shown = paths.iter().take(5).cloned().collect::<Vec<_>>().join(", ");
    match paths.len() {
        n if n > 5 => format!("{shown} and {} more", n - 5),
        _ => shown,
    }
}

pub(super) fn git(dir: &str, args: &[&str]) -> Option<String> {
    match run(dir, args)? {
        (0, out, _) => Some(out.trim_end_matches('\n').to_string()),
        _ => None,
    }
}

/// Git in `dir`, as `family::git`: its exit code, output and error.
fn run(dir: &str, args: &[&str]) -> Option<(i32, String, String)> {
    let mut cmd = brigadier_frames::spawn::windowless("git");
    for k in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_COMMON_DIR",
        "GIT_INDEX_FILE",
    ] {
        cmd.env_remove(k);
    }
    cmd.env("GIT_TERMINAL_PROMPT", "0")
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.fsmonitor=false",
        ])
        .arg("-C")
        .arg(dir)
        .args(args);
    let out = core::adapters::setup::run(&mut cmd, 60).ok()?;
    let text = |b: &[u8]| String::from_utf8_lossy(b).to_string();
    Some((out.status.code()?, text(&out.stdout), text(&out.stderr)))
}

/// `path` locked: waited on when `wait`, else only taken when free.
pub(super) fn lock(path: &Path, wait: bool) -> io::Result<fs::File> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)?;
    match wait {
        true => file.lock()?,
        false => file.try_lock().map_err(|_| io::Error::other("busy"))?,
    }
    Ok(file)
}
