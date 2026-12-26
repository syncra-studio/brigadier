//! A session's branch renamed in its record [D35, D1021].

use super::{Owned, err, git, read, write};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

fn is_oid(s: &str) -> bool {
    (s.len() == 40 || s.len() == 64) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

pub(crate) fn is_reftable(common: &Path) -> bool {
    common.join("reftable").exists()
}

/// Resolves `(git_dir, common_dir)` directly from `<path>/.git` without spawning git; returns
/// `None` for non-root subdirectories or unusual layouts so callers fall back to `git rev-parse`.
pub(crate) fn git_dirs(path: &Path) -> Option<(PathBuf, PathBuf)> {
    let dot = path.join(".git");
    let meta = fs::symlink_metadata(&dot).ok()?;
    if meta.is_dir() {
        return Some((dot.clone(), dot));
    }
    if !meta.is_file() {
        return None;
    }
    let text = fs::read_to_string(&dot).ok()?;
    let rest = text.trim_end().strip_prefix("gitdir:")?.trim();
    if rest.is_empty() {
        return None;
    }
    let git_dir = Path::new(rest);
    let git_dir = if git_dir.is_absolute() {
        git_dir.to_path_buf()
    } else {
        path.join(git_dir)
    };
    if !git_dir.is_dir() {
        return None;
    }
    let common = match fs::read_to_string(git_dir.join("commondir")) {
        Ok(rel) if !rel.trim().is_empty() => {
            let p = Path::new(rel.trim());
            if p.is_absolute() {
                p.to_path_buf()
            } else {
                git_dir.join(p)
            }
        }
        _ => git_dir.clone(),
    };
    Some((git_dir, common))
}

/// Resolves a ref's commit OID directly from loose/packed refs without spawning git.
pub(crate) fn ref_commit(git_dir: &Path, common: &Path, refname: &str) -> Option<String> {
    if is_reftable(common) {
        return None;
    }
    let loose = if refname.starts_with("refs/") {
        common.join(refname)
    } else {
        git_dir.join(refname)
    };
    match fs::read_to_string(&loose) {
        Ok(oid) => {
            let oid = oid.trim();
            return is_oid(oid).then(|| oid.to_string());
        }
        Err(e) if e.kind() != io::ErrorKind::NotFound => return None,
        Err(_) => {}
    }
    if let Ok(packed) = fs::read_to_string(common.join("packed-refs")) {
        for line in packed.lines() {
            if line.starts_with('#') || line.starts_with('^') {
                continue;
            }
            if let Some((oid, name)) = line.split_once(' ')
                && name == refname
                && is_oid(oid)
            {
                return Some(oid.to_string());
            }
        }
    }
    None
}

/// Resolves `HEAD`'s commit OID directly from `.git` loose/packed refs without spawning git;
/// returns `None` for unborn branches, reftable, or non-root paths so callers fall back to git.
pub(crate) fn head_commit(path: &Path) -> Option<String> {
    let (git_dir, common) = git_dirs(path)?;
    if is_reftable(&common) {
        return None;
    }
    let head = fs::read_to_string(git_dir.join("HEAD")).ok()?;
    let head = head.trim();
    if is_oid(head) {
        return Some(head.to_string());
    }
    let refname = head.strip_prefix("ref:")?.trim();
    ref_commit(&git_dir, &common, refname)
}

/// A rename cut short is settled by which name git has: only move to `new` when `old` is actually
/// gone (and, if the worktree is live, checked out on `new`) so a collision never hijacks another
/// session's branch.
pub(super) fn settled(mut owned: Owned) -> Owned {
    if let Some(new) = owned.renaming.take() {
        let repo = Path::new(&owned.repo);
        let old_gone = owned
            .branch
            .as_deref()
            .is_none_or(|old| old == new || !has_branch(repo, old));
        let head_ok =
            super::live(&owned).is_none_or(|path| at(path).ok().as_deref() == Some(new.as_str()));
        if old_gone && head_ok && has_branch(repo, &new) {
            owned.branch = Some(new);
        }
    }
    owned
}

/// Renames the session's branch to `new` [D1021], recorded first so a rename cut short is
/// settled by the next read; its upstream goes, so it's published again under the new name and
/// the old remote branch is left alone (proposed, D1168). The title rename holds the session lock
/// before the turn fence and git locks.
pub fn rename_held(dir: &Path, new: &str) -> io::Result<()> {
    let Some(mut owned) = read(dir)? else {
        return err("This chat has no branch of its own.".into());
    };
    let Some(old) = owned.branch.clone() else {
        return err("This chat has no branch of its own.".into());
    };
    let repo = PathBuf::from(&owned.repo);
    let path = repo.as_path();
    git(path, &["check-ref-format", "--branch", new])
        .or_else(|_| err(format!("{new} isn't a name git takes for a branch.")))?;
    if has_branch(path, new) {
        return err(format!("A branch {new} already exists."));
    }
    owned.renaming = Some(new.into());
    write(dir, &owned)?;
    let renamed = git(path, &["branch", "-m", "--", &old, new]);
    owned.renaming = None;
    if renamed.is_ok() {
        owned.branch = Some(new.into());
    }
    write(dir, &owned)?;
    renamed?;
    // Tracking moved with the name; a branch never published has none.
    let _ = git(path, &["branch", "--unset-upstream", new]);
    Ok(())
}

/// The branch checked out in `path`; git's own short name isn't it beside a tag of that name.
pub(super) fn at(path: &Path) -> io::Result<String> {
    if let Some((git_dir, common)) = git_dirs(path)
        && !is_reftable(&common)
        && let Ok(head) = fs::read_to_string(git_dir.join("HEAD"))
    {
        let head = head.trim();
        if let Some(rest) = head.strip_prefix("ref:") {
            let full = rest.trim();
            if full != "refs/heads/.invalid" {
                return Ok(full.strip_prefix("refs/heads/").unwrap_or(full).into());
            }
        }
        if is_oid(head) {
            return err("HEAD is detached.".into());
        }
    }
    let full = git(path, &["symbolic-ref", "--quiet", "HEAD"])?;
    Ok(full.strip_prefix("refs/heads/").unwrap_or(&full).into())
}

/// Whether the branch exists in the repository.
pub(super) fn has_branch(repo: &Path, branch: &str) -> bool {
    if !branch.is_empty()
        && !branch.starts_with('/')
        && !branch.ends_with('/')
        && !branch.contains("..")
        && !branch.contains('\\')
        && !branch.contains('\0')
        && let Some((git_dir, common)) = git_dirs(repo)
        && ref_commit(&git_dir, &common, &format!("refs/heads/{branch}")).is_some()
    {
        return true;
    }
    git(
        repo,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("refs/heads/{branch}"),
        ],
    )
    .is_ok()
}
