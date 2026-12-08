//! The files a new worktree copies from its repository, and what Project settings offers to copy.

use super::{err, git};
use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::Path;

/// Copies the untracked files that `.worktreeinclude` or the project's picks name and git also
/// ignores [D178, D211]. Links stay links; neither the source nor destination may traverse a
/// linked directory. Build output comes after, as its own step (`share_built`).
pub(super) fn include(repo: &Path, to: &Path, picks: &[String]) -> io::Result<()> {
    for rel in &selected(repo, picks)? {
        let (src, dst) = (repo.join(rel), to.join(rel));
        let parent = dst.parent().unwrap_or(to);
        let existing = parent.ancestors().find(|p| p.exists()).unwrap_or(to);
        if !brigadier_frames::canonical(existing)?.starts_with(brigadier_frames::canonical(to)?)
            || !brigadier_frames::canonical(src.parent().unwrap_or(repo))?
                .starts_with(brigadier_frames::canonical(repo)?)
        {
            return err(format!("{rel} leaves the worktree or repository"));
        }
        fs::create_dir_all(parent)?;
        let kind = fs::symlink_metadata(&src)?.file_type();
        if kind.is_symlink() {
            #[cfg(unix)]
            std::os::unix::fs::symlink(fs::read_link(&src)?, &dst)?;
            // As git does with no symlinks: a file holding the link's text.
            #[cfg(windows)]
            fs::write(&dst, fs::read_link(&src)?.as_os_str().as_encoded_bytes())?;
        } else if kind.is_file() {
            fs::copy(&src, &dst)?;
        } else {
            return err(format!("{rel} is not a regular file or a symbolic link"));
        }
    }
    Ok(())
}

/// The paths `include` copies from `repo`: named by its rules, and ignored by git.
pub(super) fn selected(repo: &Path, picks: &[String]) -> io::Result<Vec<String>> {
    let mut args = names(repo, picks);
    if args.is_empty() {
        return Ok(vec![]);
    }
    args.splice(
        0..0,
        ["ls-files", "-z", "--others", "--ignored"].map(String::from),
    );
    let named = git(repo, &args.iter().map(String::as_str).collect::<Vec<_>>())?;
    if named.is_empty() {
        return Ok(vec![]);
    }
    let ignored = git(
        repo,
        &[
            "ls-files",
            "-z",
            "--others",
            "--ignored",
            "--exclude-standard",
        ],
    )?;
    let ignored: HashSet<&str> = ignored.split('\0').filter(|p| !p.is_empty()).collect();
    Ok((named.split('\0'))
        .filter(|p| ignored.contains(p))
        .map(String::from)
        .collect())
}

/// Git's rules for what's copied: the repo's own `.worktreeinclude`, and each pick anchored at
/// the repository's top. Empty when nothing is.
fn names(repo: &Path, picks: &[String]) -> Vec<String> {
    let rules = repo.join(".worktreeinclude");
    // Git follows a link when it reads the rules: only a regular file is taken.
    let own = fs::symlink_metadata(&rules).is_ok_and(|m| m.is_file());
    let own = own.then(|| format!("--exclude-from={}", rules.display()));
    own.into_iter()
        .chain(picks.iter().map(|p| format!("--exclude=/{p}")))
        .collect()
}

/// Whether `path`'s build output copies in beside its agent [D56]: a session's own worktree, unless
/// its project has a setup or background script, which runs before its agent and reads that output.
pub(super) fn later(spec: &crate::Spec, path: &Path) -> bool {
    let projects = crate::projects::list(&crate::data_of(spec)).unwrap_or_default();
    let scripted = (projects
        .iter()
        .find(|p| Some(&p.id) == spec.project.as_ref()))
    .is_some_and(|p| {
        p.trusted == Some(true) && !(p.setup.trim().is_empty() && p.background.trim().is_empty())
    });
    path == spec.dir.join("worktree") && !scripted
}

/// The worktree's step done, the base's build output cloned in as its own step, so a big one reads as itself;
/// a project with none to share shows no step, as it begins only at the first clone. `later`: in the
/// background under `COPY_LOCK`, its agent starting at once while builds wait for it [D56]; one cut
/// short leaves only its stage, which the next start removes.
pub(super) fn share_built(
    dir: &Path,
    repo: &Path,
    base: &str,
    to: &Path,
    picks: &[String],
    later: bool,
) -> io::Result<()> {
    crate::worktree_setup::finish(dir, None)?;
    if !later {
        return shared(dir, repo, base, to, picks, None);
    }
    let lock = brigadier_frames::take_lock(&dir.join(crate::worktree_setup::COPY_LOCK))?;
    let lock = lock.ok_or_else(|| io::Error::other("Its build output is already copying."))?;
    let (dir, repo, base) = (dir.to_path_buf(), repo.to_path_buf(), base.to_string());
    let (to, picks) = (to.to_path_buf(), picks.to_vec());
    // shortcut: a start run in a CLI with no daemon ends its copy as it exits, as a cut-short one.
    std::thread::spawn(move || {
        let _lock = lock;
        // An archive or delete meanwhile, under the same lock, leaves nothing made again.
        let place = |into: &mut dyn FnMut() -> io::Result<()>| {
            let _held = super::lock(&dir)?;
            match to.join(".git").exists() {
                true => into(),
                false => Err(io::Error::other("Its worktree is gone.")),
            }
        };
        if let Err(e) = shared(&dir, &repo, &base, &to, &picks, Some(&place)) {
            eprintln!("brigadierd: copy {}: {e}", dir.display());
        }
    });
    Ok(())
}

fn shared(
    dir: &Path,
    repo: &Path,
    base: &str,
    to: &Path,
    picks: &[String],
    beside: Option<&super::lost::Place<'_>>,
) -> io::Result<()> {
    let stage = dir.join(crate::worktree_setup::COPY_STAGE);
    let mut began = Ok(());
    let shared = super::lost::seed(repo, base, to, picks, &stage, beside, &mut || {
        began = crate::worktree_setup::begin_build(dir)
    });
    let _ = fs::remove_dir(&stage);
    began?;
    crate::worktree_setup::finish_build(dir, shared)
}
