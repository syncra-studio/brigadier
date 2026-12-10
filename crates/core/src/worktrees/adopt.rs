//! A session's worktree on another branch than its record names [D1187]: Use this branch records
//! the one it's on, Switch back checks the recorded one out again, and a recorded branch gone from
//! the repository gives way to the one it's on at the next read. A branch recorded so isn't one
//! Brigadier made, so delete leaves it [D35, D703].

use super::{Owned, err, freed, git, has_branch, live, read, write};
use crate::git::{Target, branch::sharing, checkout};
use crate::{load, share};
use std::fs::{self, File, TryLockError};
use std::io;
use std::path::Path;

/// The branch the worktree is on, while its record names another; none detached.
fn moved(owned: &Owned) -> Option<String> {
    let on = super::branch::at(live(owned)?).ok()?;
    (owned.branch.as_deref() != Some(on.as_str())).then_some(on)
}

/// Records `on` as the session's branch. Not one its create made, so delete and archive leave it,
/// as they leave a PR's [D703]; `made` names only the branch its create made [D35]. As a rename,
/// the landing stays (it holds only while the branch is at the head it landed) and an upstream it
/// kept from the recorded name goes, so it's published under its own [D1021]. One with no commit yet can't come back
/// after an archive, so it's refused.
fn record(dir: &Path, mut owned: Owned, on: String) -> io::Result<String> {
    if !has_branch(Path::new(&owned.repo), &on) {
        return err(format!(
            "{on} has no commit yet, so it can't be the session's branch. Commit on it first."
        ));
    }
    let old = owned.branch.replace(on.clone());
    owned.on = true;
    write(dir, &owned)?;
    // Only the one a rename carried over from the recorded name: a branch's own upstream stays.
    let repo = Path::new(&owned.repo);
    let merge = git(repo, &["config", &format!("branch.{on}.merge")]).unwrap_or_default();
    if old.is_some_and(|old| merge.trim() == format!("refs/heads/{old}")) {
        let _ = git(repo, &["branch", "--unset-upstream", &on]);
    }
    Ok(on)
}

/// Under the session's lock and the turn fence, with no one busy in its checkout, as a rename [D1021].
fn held(
    data: &Path,
    id: &str,
    busy: &dyn Fn(&str) -> bool,
    act: impl FnOnce(&Path, Owned, String) -> io::Result<String>,
) -> io::Result<String> {
    crate::check_id(id)?;
    let spec = load(data, id)?;
    let none = || io::Error::other("This session has no branch of its own.");
    let holder = share::holder(data, &spec).ok_or_else(none)?;
    let _one = super::lock(&holder.dir)?;
    let Some(_fence) = super::names::turn_fence(data, Path::new(&spec.cwd))? else {
        return err("A source action is running, so the branch stays as it is.".into());
    };
    // Every session working in this checkout, in a subfolder of it too [D1021].
    let here = checkout(data, &Target::Session(id))?;
    if sharing(data, &here).iter().any(|id| busy(id)) {
        return err("The branch stays as it is while an agent works in this folder.".into());
    }
    let owned = read(&holder.dir)?.filter(|o| !o.failed).ok_or_else(none)?;
    let Some(on) = moved(&owned) else {
        return err("This folder is on its session's branch already.".into());
    };
    act(&holder.dir, owned, on)
}

/// Use this branch: the branch the worktree is on becomes the session's.
pub fn use_branch(data: &Path, id: &str, busy: &dyn Fn(&str) -> bool) -> io::Result<String> {
    held(data, id, busy, record)
}

/// Switch back: the recorded branch is checked out again in the worktree, refused in words while
/// it's gone, checked out elsewhere, or uncommitted changes would be lost.
pub fn switch_back(data: &Path, id: &str, busy: &dyn Fn(&str) -> bool) -> io::Result<String> {
    held(data, id, busy, |_, owned, on| {
        let repo = Path::new(&owned.repo);
        let Some(path) = live(&owned) else {
            return err("This session's folder is gone.".into());
        };
        let back = owned.branch.clone().unwrap_or_default();
        if !has_branch(repo, &back) {
            return err(format!(
                "{back} is gone, so there's no switching back to it."
            ));
        }
        if let Some(at) = elsewhere(repo, &back, path)? {
            return err(format!(
                "{back} is checked out in {at}, so this folder stays on {on}."
            ));
        }
        let git_dir = git(path, &["rev-parse", "--path-format=absolute", "--git-dir"])?;
        let folder = crate::git::folder_lock(Path::new(&git_dir))?;
        match folder.try_lock() {
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => {
                return err("A source action is running, so the branch stays as it is.".into());
            }
            Err(TryLockError::Error(e)) => return Err(e),
        }
        match git(
            path,
            &[
                "switch",
                "--quiet",
                "--no-guess",
                "--no-overwrite-ignore",
                &back,
            ],
        ) {
            Err(e) if e.to_string().contains("would be overwritten") => {
                let said = e.to_string();
                let files: Vec<_> = (said.lines())
                    .filter_map(|l| l.strip_prefix('\t'))
                    .map(str::trim)
                    .collect();
                err(format!(
                    "Uncommitted changes to {} would be lost, so this folder stays on {on}. Commit or set them aside, then switch back.",
                    files.join(", ")
                ))
            }
            switched => switched.map(|_| back),
        }
    })
}

/// Another worktree that has `branch` checked out, by its path.
fn elsewhere(repo: &Path, branch: &str, mine: &Path) -> io::Result<Option<String>> {
    let listed = git(repo, &["worktree", "list", "--porcelain"])?;
    let full = format!("branch refs/heads/{branch}");
    let mine_canon = brigadier_frames::canonical(mine).unwrap_or_else(|_| mine.to_path_buf());
    let same = |p: &str| {
        let p = Path::new(p);
        crate::os::same_path(p, mine)
            || crate::os::same_path(p, &mine_canon)
            || brigadier_frames::canonical(p).is_ok_and(|c| crate::os::same_path(&c, &mine_canon))
    };
    Ok((listed.split("\n\n"))
        .filter(|entry| entry.lines().any(|l| l == full))
        .filter_map(|entry| entry.lines().find_map(|l| l.strip_prefix("worktree ")))
        .find(|p| !same(p))
        .map(String::from))
}

/// At a read of the session's truth: a recorded branch gone from the repository (no branch, no
/// ref a free keeps) gives way to the one the worktree is on. Skipped while another holds the
/// session's lock; the next read tries again. True when it recorded one.
pub fn heal(dir: &Path) -> io::Result<bool> {
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("worktree.lock"))?;
    match file.try_lock() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => return Ok(false),
        Err(TryLockError::Error(e)) => return Err(e),
    }
    let _one: File = file;
    let Some(owned) = read(dir)?.filter(|o| !o.failed) else {
        return Ok(false);
    };
    let (Some(gone), Some(on)) = (owned.branch.clone(), moved(&owned)) else {
        return Ok(false);
    };
    let repo = Path::new(&owned.repo);
    let kept = format!("{}{gone}", freed::REFS);
    let unborn = !has_branch(repo, &on);
    if unborn
        || has_branch(repo, &gone)
        || git(repo, &["rev-parse", "--verify", "--quiet", &kept]).is_ok()
    {
        return Ok(false);
    }
    record(dir, owned, on).map(|_| true)
}
