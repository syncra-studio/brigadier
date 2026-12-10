//! Re-create an externally removed worktree from its recorded branch [D180, D1187].

use super::{Owned, err, read, restore};
use crate::{Spec, load, projects, share, worktrees};
use std::fs;
use std::io;
use std::path::Path;

pub fn restore_missing(data: &Path, id: &str, busy: &dyn Fn(&Spec) -> bool) -> io::Result<()> {
    crate::check_id(id)?;
    let spec = load(data, id)?;
    let holder = share::holder(data, &spec)
        .ok_or_else(|| io::Error::other("This session has no worktree to restore."))?;
    let _one = worktrees::lock(&holder.dir)?;
    let _fence = crate::rewind::checkout_lock_for(data, Path::new(&spec.cwd), true)?;
    if let Some(why) = crate::session::closed(&spec.dir) {
        return err(why.into());
    }
    for user in share::in_folder(data, Path::new(&spec.cwd), None) {
        if busy(&user) {
            return err("A session using this folder is busy. Restore it once it is idle.".into());
        }
    }
    let owned =
        read(&holder.dir)?.ok_or_else(|| io::Error::other("Its worktree record is gone."))?;
    let path = owned
        .path
        .as_deref()
        .ok_or_else(|| io::Error::other("Its worktree path is unknown."))?;
    match fs::symlink_metadata(path) {
        Ok(_) => return err("This session's folder is already there. Read it again.".into()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    // Remove only this missing path's verified registration; never prune other worktrees [D35].
    let ours = registration(&owned)?;
    if let Some(admin) = owned
        .admin
        .as_deref()
        .filter(|a| ours && Path::new(a).exists())
    {
        crate::os::remove_tree(Path::new(admin))?;
    }
    let project = spec
        .project
        .as_deref()
        .map(|id| projects::get(data, id))
        .transpose()?;
    let picks = project
        .as_ref()
        .map(|p| p.include.as_slice())
        .unwrap_or_default();
    restore(&holder.dir, picks)?;
    crate::git::checkout(data, &crate::git::Target::Session(id))?;
    if project.is_some_and(|p| p.trusted == Some(true)) {
        for name in super::SCRIPT_FILES {
            match fs::remove_file(holder.dir.join(name)) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
                _ => {}
            }
        }
    }
    Ok(())
}

/// Whether the recorded registration is still this checkout's. One that now points at a different
/// checkout is refused while ours is still there, and is someone else's once ours is gone: git
/// reuses a freed registration's name for the next worktree.
pub(super) fn registration(owned: &Owned) -> io::Result<bool> {
    super::prune::check_registration(owned)
}

/// The worktree's folder while git can still use it. One whose `.git` points at a git folder
/// that's gone (its repository deleted) is a plain folder, with nothing git can save [D468].
pub(super) fn live(owned: &Owned) -> Option<&Path> {
    let path = Path::new(owned.path.as_deref()?);
    let link = fs::read_to_string(path.join(".git")).ok()?;
    (path.join(link.strip_prefix("gitdir:")?.trim()).exists()).then_some(path)
}

/// The mark in the record's folder that a free set the worktree's folder aside: only such goes.
const FREEING: &str = "worktree-freeing";

/// Runs `f` on where a free sets the worktree's folder aside, `<folder>~freeing`; none there is done.
fn aside(owned: &Owned, f: impl FnOnce(&Path) -> io::Result<()>) -> io::Result<()> {
    let Some(path) = owned.path.as_deref() else {
        return Ok(());
    };
    match f(Path::new(&format!("{path}~freeing"))) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        done => done,
    }
}

/// Sets `path`, the worktree's folder, aside whole, marked first; one already there stops it.
pub(super) fn set_aside(dir: &Path, owned: &Owned, path: &Path) -> io::Result<()> {
    aside(owned, |a| {
        a.symlink_metadata()
            .and_then(|_| err(format!("{} is in the way; move it first.", a.display())))
    })?;
    fs::write(dir.join(FREEING), "")?;
    aside(owned, |a| crate::os::trash::rename_with_retry(path, a)).inspect_err(|_| {
        let _ = fs::remove_file(dir.join(FREEING));
    })
}

/// Derives Brigadier's data root from a session dir (`<data>/sessions/<id>`) or a folder-chat
/// claim record dir (`<data>/sessions/<id>/repos/<name>`).
fn data_for_record(dir: &Path) -> Option<&Path> {
    dir.ancestors()
        .find(|d| d.file_name().is_some_and(|n| n == "sessions"))
        .and_then(Path::parent)
}

/// Removes what a free set aside, if it did: O(1) rename into `<data>/.trash/` + background purge
/// in the daemon (or resilient parallel removal in standalone CLI calls).
pub(super) fn drop_aside(dir: &Path, owned: &Owned) -> io::Result<()> {
    if dir.join(FREEING).exists() {
        let data = data_for_record(dir);
        aside(owned, |a| match data {
            Some(data) => crate::os::trash_aside(data, a),
            None => crate::os::remove_tree(a),
        })?;
        match fs::remove_file(dir.join(FREEING)) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
    }
    Ok(())
}
