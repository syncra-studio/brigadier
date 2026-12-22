use super::{
    branch::has_branch, checkpoint, copy, err, freed, git, missing::drop_aside, modes, read, write,
};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// Puts an archived session's worktree back at its path on its branch, with its files to copy and
/// its work uncommitted again, or why it stays a commit [D178, D180, D211]. A failure removes what
/// it added, so restore can run again. The caller holds `lock`.
pub fn restore(dir: &Path, picks: &[String]) -> io::Result<Option<String>> {
    let Some(mut owned) = read(dir)? else {
        return Ok(None);
    };
    let Some(path) = owned.path.clone() else {
        return Ok(None);
    };
    // What a free cut short set aside: its work is on the branch.
    drop_aside(dir, &owned)?;
    if Path::new(&path).exists() {
        return Ok(None);
    }
    let brought = freed::bring_back(dir, &mut owned)?;
    let Some(branch) = owned.branch.clone() else {
        return Ok(None);
    };
    let repo = PathBuf::from(&owned.repo);
    if !has_branch(&repo, &branch) {
        return err(format!(
            "Its branch {branch} is gone, so its work can't come back."
        ));
    }
    modes::begin(dir)?;
    crate::worktree_setup::begin(dir, &branch, &owned.base)?;
    if let Some(up) = Path::new(&path).parent() {
        fs::create_dir_all(up)?;
    }
    let made = git(&repo, &["worktree", "add", "--quiet", &path, &branch])
        .and_then(|_| {
            owned.admin = git(
                Path::new(&path),
                &["rev-parse", "--path-format=absolute", "--git-dir"],
            )
            .ok();
            if owned.admin.is_none() {
                return err("Git did not report the worktree's registration.".into());
            }
            write(dir, &owned)
        })
        .and_then(|()| copy::include(&repo, Path::new(&path), picks))
        .and_then(|()| modes::put(dir, Path::new(&path)))
        .and_then(|()| copy::share_built(dir, &repo, &owned.base, Path::new(&path), picks, false));
    if let Err(e) = made {
        let step = crate::worktree_setup::finish(dir, Some(e.to_string()));
        freed::rollback_restore(dir, &mut owned, brought)
            .map_err(|r| io::Error::other(format!("{e}; rollback failed: {r}")))?;
        step?;
        return Err(e);
    }
    checkpoint::restored(dir, &mut owned, Path::new(&path))
}
