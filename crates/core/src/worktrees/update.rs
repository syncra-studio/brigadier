//! The card's Update, only on the user's click [D6, D7, D8]: the session's base fast-forwards to its
//! upstream, then its branch rebases onto it while no agent works in its folder and nothing there is
//! uncommitted. A rebase that stops on a conflict is undone; the agent can be asked to do it.

use super::{err, git, live, read};
use crate::git::{Target, branch::sharing, checkout};
use crate::{load, share};
use std::io;
use std::path::Path;
use std::sync::atomic::AtomicBool;

/// Updates session `id`'s base, then rebases its branch: why the rebase didn't run ("busy",
/// "changes", "branch", "conflict"), or none when it did or wasn't needed.
pub fn update(
    data: &Path,
    id: &str,
    busy: &dyn Fn(&str) -> bool,
) -> io::Result<Option<&'static str>> {
    crate::check_id(id)?;
    let spec = load(data, id)?;
    let none = || io::Error::other("This session has no branch of its own.");
    let holder = share::holder(data, &spec).ok_or_else(none)?;
    let _one = super::lock(&holder.dir)?;
    let Some(_fence) = super::names::turn_fence(data, Path::new(&spec.cwd))? else {
        return err("A source action is running, so nothing was updated.".into());
    };
    let owned = read(&holder.dir)?.filter(|o| !o.failed).ok_or_else(none)?;
    let Some(path) = live(&owned) else {
        return err("This session's folder is gone.".into());
    };
    let base = format!("refs/heads/{}", owned.base);
    fast_forward(
        data,
        busy,
        Path::new(&owned.repo),
        Path::new(&spec.cwd),
        &owned.base,
        &base,
    )?;
    let here = checkout(data, &Target::Session(id))?;
    if sharing(data, &here).iter().any(|id| busy(id)) {
        return Ok(Some("busy"));
    }
    if owned.branch.is_none() || super::branch::at(path).ok() != owned.branch {
        return Ok(Some("branch"));
    }
    if !git(path, &["status", "--porcelain", "--untracked-files=all"])?.is_empty() {
        return Ok(Some("changes"));
    }
    if git(path, &["merge-base", "--is-ancestor", &base, "HEAD"]).is_ok() {
        return Ok(None);
    }
    // Waited for, not tried: the base just moved, so the card's own read of this folder holds it.
    let _folder = crate::git::lock(&here, true, &AtomicBool::new(false))?;
    let Err(e) = git(path, &["rebase", "--merge", "--quiet", &base]) else {
        return Ok(None);
    };
    // Stopped part way (a conflict): undone whole. Refused before it began: git's own words.
    let stopped = git(
        path,
        &[
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "rebase-merge",
        ],
    )?;
    if !Path::new(&stopped).exists() {
        return Err(e);
    }
    git(path, &["rebase", "--abort"])?;
    Ok(Some("conflict"))
}

/// `base` to its upstream, only as a fast-forward: through the worktree that has it checked out,
/// and only while no agent works there and nothing there is uncommitted, else as a ref update from
/// the head it was read at.
fn fast_forward(
    data: &Path,
    busy: &dyn Fn(&str) -> bool,
    repo: &Path,
    here_cwd: &Path,
    name: &str,
    base: &str,
) -> io::Result<()> {
    let up = git(
        repo,
        &[
            "for-each-ref",
            "--format=%(upstream) %(upstream:short)",
            base,
        ],
    )?;
    let Some((upstream, short)) = up.split_once(' ').filter(|(u, _)| !u.is_empty()) else {
        return err(format!("{name} has no upstream to update from."));
    };
    let old = git(repo, &["rev-parse", "--verify", base])?;
    let new = git(
        repo,
        &["rev-parse", "--verify", &format!("{upstream}^{{commit}}")],
    )?;
    if old == new {
        return Ok(());
    }
    if git(repo, &["merge-base", "--is-ancestor", &old, &new]).is_err() {
        return err(format!(
            "{name} has commits {short} doesn't, so it can't fast-forward."
        ));
    }
    let listed = git(repo, &["worktree", "list", "--porcelain"])?;
    let full = format!("branch {base}");
    let at = (listed.split("\n\n"))
        .filter(|entry| entry.lines().any(|l| l == full))
        .find_map(|entry| entry.lines().find_map(|l| l.strip_prefix("worktree ")));
    let Some(at) = at else {
        let why = format!("brigadier: update from {short}");
        return git(repo, &["update-ref", "-m", &why, base, &new, &old]).map(drop);
    };
    let at_path = Path::new(at);
    // Serialize against turns and git operations in `at`; use non-blocking `turn_fence` to avoid
    // AB/BA deadlock with another `update()` holding `at` while targeting `here_cwd`.
    let _there_fence = if !crate::os::same_path(at_path, here_cwd) {
        let Some(fence) = super::names::turn_fence(data, at_path)? else {
            return err(format!(
                "A source action is running in {at}, so {name} stays as it is."
            ));
        };
        Some(fence)
    } else {
        None
    };
    let there = crate::git::at(data, at_path)?;
    let _there_git = crate::git::lock(&there, true, &AtomicBool::new(false))?;
    if sharing(data, &there).iter().any(|id| busy(id)) {
        return err(format!(
            "An agent is working in {at}, so {name} stays as it is."
        ));
    }
    if !git(at_path, &["status", "--porcelain", "--untracked-files=all"])?.is_empty() {
        return err(format!(
            "{name} has uncommitted changes in {at}, so it stays as it is."
        ));
    }
    git(
        at_path,
        &[
            "merge",
            "--ff-only",
            "--no-overwrite-ignore",
            "--quiet",
            &new,
        ],
    )
    .map(drop)
}
