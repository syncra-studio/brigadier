//! A session's record follows its worktree onto the branch checked out there [D1187]: an agent that
//! starts a new branch once its last one merged takes its chat along. A branch Brigadier didn't make
//! isn't one delete takes [D35, D703]; the one it made and left is remembered, and goes with the chat.

use super::{Owned, git, has_branch, kept, landing, live, prune, read, write};
use std::io;
use std::path::Path;

/// At a read of the session's truth. Skipped while another holds the session's lock (the next read
/// tries again), detached, on a branch with no commit yet, which couldn't come back after an
/// archive, and while a free or restore keeps the recorded branch as a ref.
pub fn follow(dir: &Path) -> io::Result<()> {
    let Some(_one) = brigadier_frames::take_lock(&dir.join("worktree.lock"))? else {
        return Ok(());
    };
    let Some(mut owned) = read(dir)?.filter(|o| !o.failed) else {
        return Ok(());
    };
    let Some(on) = live(&owned).and_then(|path| super::branch::at(path).ok()) else {
        return Ok(());
    };
    let repo = Path::new(&owned.repo).to_path_buf();
    if owned.branch.as_deref() == Some(on.as_str()) || !has_branch(&repo, &on) {
        return Ok(());
    }
    let old = owned.branch.replace(on.clone());
    if let Some(old) = &old
        && !has_branch(&repo, old)
        && git(
            &repo,
            &[
                "rev-parse",
                "--verify",
                "--quiet",
                &format!("{}{old}", super::freed::REFS),
            ],
        )
        .is_ok()
    {
        return Ok(());
    }
    let own = !owned.on;
    // Back on one it made, that branch is its own again.
    let made = owned.left.len();
    owned.left.retain(|b| *b != on);
    owned.on = owned.left.len() == made;
    if let Some(old) = old.clone().filter(|b| own && has_branch(&repo, b)) {
        owned.left.push(old);
    }
    write(dir, &owned)?;
    // An upstream git carried over from the old name goes, so the branch is published under its own [D1021].
    let merge = git(&repo, &["config", &format!("branch.{on}.merge")]).unwrap_or_default();
    if old.is_some_and(|old| merge.trim() == format!("refs/heads/{old}")) {
        let _ = git(&repo, &["branch", "--unset-upstream", &on]);
    }
    Ok(())
}

/// The branches it made and left that hold work its base doesn't, which Remove project's preview names [D181].
pub(super) fn unlanded(owned: &Owned) -> Vec<String> {
    let repo = Path::new(&owned.repo);
    let work = |b: &&String| {
        let at = format!("refs/heads/{b}");
        has_branch(repo, b) && !landing::in_base(repo, &owned.base, &owned.base_commit, &at, None)
    };
    owned.left.iter().filter(work).cloned().collect()
}

/// Delete's part: each branch it made and left goes, but another session's, one checked out
/// elsewhere and, unless `all`, those with work its base doesn't hold, returned by name.
pub(super) fn drop_left(dir: &Path, owned: &Owned, all: bool) -> Option<String> {
    let repo = Path::new(&owned.repo);
    let keep = if all { vec![] } else { unlanded(owned) };
    for b in owned.left.iter().filter(|b| has_branch(repo, b)) {
        if !keep.contains(b)
            && !kept::shared(dir, owned, b)
            && let Err(e) = prune::git_ref(repo, &["branch", "-D", b])
        {
            eprintln!("{}: {e}", dir.display());
        }
    }
    (!keep.is_empty()).then(|| keep.join(", "))
}
