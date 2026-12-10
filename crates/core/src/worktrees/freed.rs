//! An archived session's branch goes once its base holds all of it. A ref of ours keeps its commit,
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

#[derive(Serialize, Deserialize, Clone)]
pub(super) struct Freed {
    branch: String,
    commit: String,
    #[serde(default)]
    upstream: String,
}

impl Freed {
    fn name(&self) -> String {
        format!("{REFS}{}", self.branch)
    }

    /// Its branch, while the ref keeps a commit the record's base no longer holds (a reset since).
    pub(super) fn unmerged(&self, owned: &Owned) -> Option<String> {
        let repo = Path::new(&owned.repo);
        let kept = git(repo, &["rev-parse", "--verify", "--quiet", &self.name()]).is_ok();
        (kept && !landing::in_base(repo, &owned.base, &self.name(), owned.landing.as_ref()))
            .then(|| self.branch.clone())
    }

    /// Takes the ref; one gone, its repository too, is done.
    pub(super) fn forget(&self, repo: &Path) -> io::Result<()> {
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
    kept::others(dir).any(|o| o.repo == owned.repo && o.base == branch && live(&o).is_some())
}

/// Whether the record's kept PRs (`prs.json`, a claim's beside it) have an open one from `branch`,
/// as its last read saw.
fn open_pr(dir: &Path, branch: &str) -> bool {
    (crate::host::kept(dir)["prs"].as_array()).is_some_and(|prs| {
        prs.iter()
            .any(|p| p["branch"] == branch && p["repo"].is_null() && p["state"] == "open")
    })
}

/// Drops a freed worktree's branch when its base holds all of it; one with work not merged, a PR's
/// or another session's stays, or one another works from [D181, D703]. Recorded before it goes, so one cut short runs again.
/// The caller holds `lock`.
pub fn shed(dir: &Path) -> io::Result<()> {
    let Some(mut owned) = read(dir)? else {
        return Ok(());
    };
    let Some(branch) = owned.branch.clone().filter(|_| live(&owned).is_none()) else {
        return Ok(());
    };
    let repo = Path::new(&owned.repo).to_path_buf();
    let name = format!("refs/heads/{branch}");
    if has_branch(&repo, &branch) {
        if kept::keeps(dir, &owned, &branch).is_some()
            || open_pr(dir, &branch)
            || based(dir, &owned, &branch)
            || !landing::in_base(&repo, &owned.base, &name, owned.landing.as_ref())
        {
            return Ok(());
        }
        let commit = tip(&repo, &branch)?;
        let upstream = git(
            &repo,
            &["for-each-ref", "--format=%(upstream:short)", &name],
        )?;
        let freed = Freed {
            branch,
            commit,
            upstream,
        };
        super::prune::git_ref(&repo, &["update-ref", &freed.name(), &freed.commit])?;
        owned.freed = Some(freed.clone());
        write(dir, &owned)?;
        // Not one checked out anywhere, which git refuses.
        if let Err(e) = super::prune::git_ref(&repo, &["branch", "-D", &freed.branch]) {
            if freed.forget(&repo).is_ok() {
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
pub(super) fn settle(dir: &Path, owned: &mut Owned, drop: bool) -> io::Result<()> {
    checkpoint::forget_all(dir, Path::new(&owned.repo), owned.checkpoint.as_ref())?;
    let Some(freed) = owned.freed.clone() else {
        return Ok(());
    };
    if !drop && freed.unmerged(owned).is_some() {
        bring_back(dir, owned)?;
    }
    // A ref restore left for later goes now, or delete fails and runs again.
    owned
        .freed
        .as_ref()
        .map_or(Ok(()), |f| f.forget(Path::new(&owned.repo)))
}

/// Makes the branch `shed` dropped again, at the same commit, for restore.
pub(super) fn bring_back(dir: &Path, owned: &mut Owned) -> io::Result<()> {
    let Some(freed) = owned.freed.clone() else {
        return Ok(());
    };
    let repo = Path::new(&owned.repo).to_path_buf();
    // Back already, but for the ref.
    let back = (owned.branch.as_ref()).is_some_and(|b| has_branch(&repo, b));
    match has_branch(&repo, &freed.branch) {
        _ if back => {}
        true if tip(&repo, &freed.branch)? != freed.commit => {
            return err(format!(
                "Another branch is named {} now. Rename it, then restore.",
                freed.branch
            ));
        }
        true => {}
        false => drop(git(
            &repo,
            &["branch", "--no-track", &freed.branch, &freed.commit],
        )?),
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
    Ok(())
}
