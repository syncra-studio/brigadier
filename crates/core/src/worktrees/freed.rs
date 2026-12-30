//! An archived session's branch is tucked away, merged or not. A ref of ours keeps its commit,
//! whatever becomes of the base, so restore makes the same branch again; delete takes the ref.

use super::{
    Owned, busy, checkpoint, drop_aside, err, git, has_branch, kept, landing, live, modes,
};
use super::{read, set_aside, unregister, write};
use serde::{Deserialize, Serialize};
use std::io;
use std::path::Path;

/// Where those commits are kept: no name a new session may take.
pub(super) const REFS: &str = "refs/brigadier/freed/";

/// Frees the session's worktree [D180]: its changes are committed to its branch as a checkpoint
/// first, kept there while archived and undone by restore, and if that fails nothing is removed and
/// the error says why. Then the worktree and its registration go; the branch and this record stay,
/// for a restore or a delete. Under `lock`.
pub fn free(dir: &Path) -> io::Result<()> {
    free_as(dir, true)
}

/// Archive's and delete's free: a process the session didn't start doesn't refuse it, as the user
/// confirmed [D47, D52].
pub fn free_anyway(dir: &Path) -> io::Result<()> {
    free_as(dir, false)
}

fn free_as(dir: &Path, checked: bool) -> io::Result<()> {
    super::copy::drain_copy(dir);
    let Some(mut owned) = read(dir)? else {
        return Ok(());
    };
    checkpoint::keep(dir, &mut owned)?;
    let aside = || {
        if let Some(path) = live(&owned) {
            modes::keep(dir, path)?;
        }
        // Checked last, counting one that came in meanwhile; then what a free cut short set aside.
        if checked {
            busy::in_use(dir, &[dir])?;
        }
        drop_aside(dir, &owned)?;
        // Whole, in one step: a free cut short then never checkpoints a folder half removed.
        live(&owned).map_or(Ok(()), |path| set_aside(dir, &owned, path))
    };
    // Refused with its folder still there, its checkpoint is undone: the work is as it was, and a
    // try again takes it as it is then. One a crash cut short keeps it, to go on with.
    if let Err(e) = aside() {
        let Some(path) = live(&owned).map(Path::to_path_buf) else {
            return Err(e);
        };
        return match checkpoint::restored(dir, &mut owned, &path)? {
            Some(note) => err(format!("{e} {note}")),
            None => Err(e),
        };
    }
    unregister(&owned)?;
    drop_aside(dir, &owned)
}

/// Discards a doomed (never-started) worktree and its branch without running `checkpoint::keep`
/// (used by failed fork rollback). The caller holds `lock`.
pub(crate) fn discard(dir: &Path) -> io::Result<()> {
    super::copy::drain_copy(dir);
    let Some(owned) = read(dir)? else {
        return Ok(());
    };
    drop_aside(dir, &owned)?;
    unregister(&owned)?;
    if let Some(path) = owned.path.as_deref()
        && Path::new(path).symlink_metadata().is_ok()
    {
        crate::os::remove_tree(Path::new(path))?;
    }
    let repo = Path::new(&owned.repo);
    checkpoint::forget_all(dir, repo, owned.checkpoint.as_ref())?;
    if let Some(freed) = &owned.freed {
        freed.forget(repo)?;
    }
    if let Some(branch) = &owned.branch
        && has_branch(repo, branch)
        && super::made::ours(repo, branch, owned.made.as_deref())?
    {
        super::prune::git_ref(repo, &["branch", "-D", branch])?;
    }
    Ok(())
}

/// Delete's when its branch goes too: nothing is kept first, so nothing refuses it (a detached
/// HEAD, a conflict, a submodule, files in use). The folder goes to the trash whole, then its
/// registration; its refs, its maker's folder and its branch go best effort, a PR's or another
/// session's branch staying [D703]. The caller holds `lock`.
pub(super) fn drop_all(dir: &Path) -> io::Result<()> {
    super::copy::drain_copy(dir);
    let Some(owned) = read(dir)? else {
        return Ok(());
    };
    drop_aside(dir, &owned)?;
    if let Some(path) =
        (owned.path.as_deref().map(Path::new)).filter(|p| p.symlink_metadata().is_ok())
    {
        set_aside(dir, &owned, path)?;
        drop_aside(dir, &owned)?;
    }
    unregister(&owned)?;
    let repo = Path::new(&owned.repo);
    let best = |what: io::Result<()>| what.unwrap_or_else(|e| eprintln!("{}: {e}", dir.display()));
    best(checkpoint::forget_all(dir, repo, owned.checkpoint.as_ref()));
    best(owned.freed.as_ref().map_or(Ok(()), |f| f.forget(repo)));
    best(super::hand::drop_maker(dir, &owned));
    super::adopt::drop_left(dir, &owned, true);
    if let Some(branch) = owned.branch.as_deref().filter(|b| has_branch(repo, b))
        && kept::keeps(dir, &owned, branch).is_none()
    {
        best(super::prune::git_ref(repo, &["branch", "-D", branch]).map(drop));
    }
    Ok(())
}

/// Rolls back a failed `restore()`: unregisters any partial worktree, removes any leftover dir,
/// and re-sheds the branch if `bring_back` had just recreated it.
pub(super) fn rollback_restore(
    dir: &Path,
    owned: &mut Owned,
    brought: Option<Freed>,
) -> io::Result<()> {
    let repo = std::path::PathBuf::from(&owned.repo);
    unregister(owned)?;
    if let Some(path) = owned.path.as_deref()
        && Path::new(path).symlink_metadata().is_ok()
    {
        crate::os::remove_tree(Path::new(path))?;
    }
    if let Some(freed) = brought {
        let _repo_lock = super::names::repo_lock(&repo)?;
        if !freed.dropped {
            let _ = super::prune::git_ref(&repo, &["update-ref", &freed.name(), &freed.commit]);
        }
        if has_branch(&repo, &freed.branch) {
            let _ = super::prune::git_ref(&repo, &["branch", "-D", &freed.branch]);
        }
        owned.freed = Some(freed);
        owned.branch = None;
        let _ = write(dir, owned);
    }
    Ok(())
}

#[derive(Serialize, Deserialize, Clone)]
pub(super) struct Freed {
    branch: String,
    commit: String,
    #[serde(default)]
    upstream: String,
    /// The commit of `base` that held `branch` when `shed` ran, so delete only brings a shed
    /// branch back if `base` was genuinely reset past it (never when `base` moved forward after
    /// a squash-merge, or when a parent branch was deleted).
    #[serde(default)]
    base_at: Option<String>,
    /// It had no commit of its own, so no ref of ours keeps it and its name is free for others:
    /// a ref of that name isn't its.
    #[serde(default)]
    dropped: bool,
}

impl Freed {
    fn name(&self) -> String {
        format!("{REFS}{}", self.branch)
    }

    /// Whether its commit is still there for `bring_back`.
    pub(super) fn there(&self, repo: &Path) -> bool {
        let commit = format!("{}^{{commit}}", self.commit);
        git(repo, &["cat-file", "-e", &commit]).is_ok()
    }

    /// Its branch, while the ref keeps a commit its base doesn't hold: one tucked away unmerged
    /// (`base_at` none) or whose base was reset past the commit that proved it landed.
    pub(super) fn unmerged(&self, owned: &Owned) -> Option<String> {
        let repo = Path::new(&owned.repo);
        if self.dropped || git(repo, &["rev-parse", "--verify", "--quiet", &self.name()]).is_err() {
            return None;
        }
        if landing::oid(&owned.base_commit)
            && git(
                repo,
                &[
                    "merge-base",
                    "--is-ancestor",
                    &self.name(),
                    &owned.base_commit,
                ],
            )
            .is_ok()
        {
            return None;
        }
        if let Some(base_at) = self.base_at.as_deref() {
            let bases = landing::base_refs(repo, &owned.base);
            // If `base` is gone it was deleted, not reset; if it still contains `base_at`, it only
            // moved forward since `shed` proved the work landed.
            if bases.is_empty()
                || bases
                    .iter()
                    .any(|b| git(repo, &["merge-base", "--is-ancestor", base_at, b]).is_ok())
            {
                return None;
            }
        }
        (!landing::in_base(
            repo,
            &owned.base,
            &owned.base_commit,
            &self.name(),
            owned.landing.as_ref(),
        ))
        .then(|| self.branch.clone())
    }

    /// Takes the ref; one gone, its repository too, is done.
    pub(super) fn forget(&self, repo: &Path) -> io::Result<()> {
        if self.dropped {
            return Ok(());
        }
        match git(repo, &["rev-parse", "--verify", "--quiet", &self.name()]) {
            Ok(_) => super::prune::git_ref(repo, &["update-ref", "-d", &self.name()]).map(drop),
            Err(_) => Ok(()),
        }
    }
}

fn tip(repo: &Path, branch: &str) -> io::Result<String> {
    git(repo, &["rev-parse", &format!("refs/heads/{branch}")])
}

/// Whether another session's worktree in place started from it: its diff is against it.
fn based(dir: &Path, owned: &Owned, branch: &str) -> bool {
    kept::others(dir).any(|o| kept::same_repo(&o, owned) && o.base == branch && live(&o).is_some())
}

/// Whether the record's kept PRs (`prs.json`, a claim's beside it) have an open one from `branch`,
/// as its last read saw.
fn open_pr(dir: &Path, branch: &str) -> bool {
    (crate::host::kept(dir)["prs"].as_array()).is_some_and(|prs| {
        prs.iter()
            .any(|p| p["branch"] == branch && p["repo"].is_null() && p["state"] == "open")
    })
}

/// Tucks a freed worktree's branch away under `REFS`, merged or not, so `git branch` shows only the
/// user's: a PR's or another session's stays, or one another works from [D181, D703]. Restore makes
/// it again; delete asks about work its base doesn't hold. Recorded before it goes, so one cut short
/// runs again. `drop`: one with no commit of its own goes outright, with no ref. The caller holds
/// `lock`.
pub fn shed(dir: &Path, drop: bool) -> io::Result<()> {
    let Some(mut owned) = read(dir)? else {
        return Ok(());
    };
    let Some(branch) = owned.branch.clone().filter(|_| live(&owned).is_none()) else {
        return Ok(());
    };
    let repo = Path::new(&owned.repo).to_path_buf();
    let _repo_lock = super::names::repo_lock(&repo)?;
    let name = format!("refs/heads/{branch}");
    if has_branch(&repo, &branch) {
        if kept::keeps(dir, &owned, &branch).is_some()
            || open_pr(dir, &branch)
            || based(dir, &owned, &branch)
        {
            return Ok(());
        }
        let base_at = landing::in_base_at(
            &repo,
            &owned.base,
            &owned.base_commit,
            &name,
            owned.landing.as_ref(),
        );
        let commit = tip(&repo, &branch)?;
        let own = ["merge-base", "--is-ancestor", &commit, &owned.base_commit];
        let dropped = drop && landing::oid(&owned.base_commit) && git(&repo, &own).is_ok();
        let upstream = git(
            &repo,
            &["for-each-ref", "--format=%(upstream:short)", &name],
        )?;
        let freed = Freed {
            branch,
            commit,
            upstream,
            base_at,
            dropped,
        };
        // A ref there already is kept: one at this commit is ours to reuse; another's (a session's
        // that isn't this one) leaves the branch as it is. A crash retry of ours overwrites its own.
        let there = git(&repo, &["rev-parse", "--verify", "--quiet", &freed.name()]).ok();
        let made = match there {
            _ if dropped => true,
            Some(c) if c == freed.commit => false,
            Some(_) if owned.freed.is_none() => return Ok(()),
            _ => {
                // An empty old-oid: one made meanwhile is never overwritten.
                let ref_name = freed.name();
                let mut args = vec!["update-ref", &ref_name, &freed.commit];
                args.extend(owned.freed.is_none().then_some(""));
                super::prune::git_ref(&repo, &args)?;
                true
            }
        };
        owned.freed = Some(freed.clone());
        write(dir, &owned)?;
        // Not one checked out anywhere, which git refuses.
        if let Err(e) = super::prune::git_ref(&repo, &["branch", "-D", &freed.branch]) {
            if made && freed.forget(&repo).is_ok() {
                owned.freed = None;
                write(dir, &owned)?;
            }
            return Err(e);
        }
    } else if owned.freed.is_none() {
        return Ok(());
    }
    owned.branch = None;
    write(dir, &owned)
}

/// Delete's part: the ref goes, but one `unmerged` that Keep branch keeps comes back as its
/// branch first [D181].
pub(super) fn settle(dir: &Path, owned: &mut Owned) -> io::Result<()> {
    checkpoint::forget_all(dir, Path::new(&owned.repo), owned.checkpoint.as_ref())?;
    let Some(freed) = owned.freed.clone() else {
        return Ok(());
    };
    if freed.unmerged(owned).is_some() {
        let _ = bring_back(dir, owned)?;
    }
    // A ref restore left for later goes now, or delete fails and runs again.
    owned
        .freed
        .as_ref()
        .map_or(Ok(()), |f| f.forget(Path::new(&owned.repo)))
}

/// Makes the branch `shed` dropped again, at the same commit, for restore: under a fresh name when
/// it kept no ref and another took its name since. Returns `Some(freed)`
/// if this call newly created the branch so `restore` can roll it back on failure.
pub(super) fn bring_back(dir: &Path, owned: &mut Owned) -> io::Result<Option<Freed>> {
    let Some(mut freed) = owned.freed.clone() else {
        return Ok(None);
    };
    let repo = Path::new(&owned.repo).to_path_buf();
    let _repo_lock = super::names::repo_lock(&repo)?;
    // Back already, but for the ref.
    let back = (owned.branch.as_ref()).is_some_and(|b| has_branch(&repo, b));
    let kept = || git(&repo, &["rev-parse", "--verify", "--quiet", &freed.name()]).is_ok();
    if freed.dropped && !back && (has_branch(&repo, &freed.branch) || kept()) {
        let at = freed.branch.rfind('/').map_or(0, |i| i + 1);
        let (prefix, name) = freed.branch.split_at(at);
        freed.branch = super::names::choose(&repo, Some(prefix), name, None)?;
    }
    let mut created = false;
    match has_branch(&repo, &freed.branch) {
        _ if back => {}
        true if tip(&repo, &freed.branch)? != freed.commit => {
            return err(format!(
                "Another branch is named {} now. Rename it, then restore.",
                freed.branch
            ));
        }
        true => {}
        false => {
            super::prune::git_ref(
                &repo,
                &["branch", "--no-track", &freed.branch, &freed.commit],
            )?;
            created = true;
        }
    }
    if !back && !freed.upstream.is_empty() {
        let to = format!("--set-upstream-to={}", freed.upstream);
        // One gone meanwhile has nothing to follow.
        let _ = git(&repo, &["branch", &to, &freed.branch]);
    }
    if !back {
        owned.branch = Some(freed.branch.clone());
        write(dir, owned)?;
    }
    // One that won't go now is its next restore's, or delete's.
    if freed.forget(&repo).is_ok() {
        owned.freed = None;
        write(dir, owned)?;
    }
    Ok(created.then_some(freed))
}
