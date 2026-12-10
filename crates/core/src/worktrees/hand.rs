//! A worktree other sessions share ("Existing worktree"): handed on with its record when the session that made
//! it is deleted, its folder kept for it [D35, D1080].

use super::{Owned, RECORD, read, write};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// On macOS, worktrees live inside a `.noindex` parent so Spotlight (`mds`/`mdworker_shared`)
/// skips cloned build output (`target/`, `node_modules/`) while the checkout basename stays
/// `"worktree"`.
pub const WORK_ROOT: &str = "work.noindex";

/// The default worktree path for a newly created session in `dir`.
pub fn default_in(dir: &Path) -> PathBuf {
    if cfg!(target_os = "macos") {
        dir.join(WORK_ROOT).join("worktree")
    } else {
        dir.join("worktree")
    }
}

/// Where a session's worktree goes: keeps legacy `<id>/worktree` where already present,
/// otherwise uses `<id>/work.noindex/worktree` on macOS.
pub fn path(data: &Path, id: &str) -> PathBuf {
    let dir = crate::session_dir(data, id);
    let legacy = dir.join("worktree");
    if legacy.exists() {
        legacy
    } else {
        default_in(&dir)
    }
}

/// The worktree a session's record holds, its own or one handed on to it [D1080].
pub fn folder(dir: &Path) -> Option<PathBuf> {
    read(dir).ok().flatten()?.path.map(PathBuf::from)
}

/// A record's paths without the `\\?\` an older build's canonicalize left on them (port.md).
pub(super) fn plain(mut owned: Owned) -> Owned {
    owned.repo = brigadier_frames::plain(&owned.repo);
    owned.path = owned.path.as_deref().map(brigadier_frames::plain);
    owned.admin = owned.admin.as_deref().map(brigadier_frames::plain);
    owned
}

/// Marks the folder of a deleted session that still holds a worktree another session uses: not
/// a session any more, removed with that worktree [D35, D1080].
pub const RETAINED: &str = "retained";

/// Hands the worktree's record, and how its setup went, from `from` to `to`, a session that
/// still uses it [D263, D1080]. Run again after a crash, it finishes what it began. Both callers
/// hold the checkout lock.
pub fn handover(from: &Path, to: &Path) -> io::Result<()> {
    let Some(mut owned) = read(from)? else {
        return Ok(());
    };
    // A claim's record is inside its session's folder.
    let made = (from.ancestors().find(|d| d.join("session.json").exists())).unwrap_or(from);
    let maker = made.file_name().map(|n| n.to_string_lossy().into_owned());
    owned.inherited = owned.inherited.or(maker);
    let rest = ["worktree-setup.json", super::modes::FILE];
    for name in super::SCRIPT_FILES.iter().chain(&rest) {
        if from.join(name).exists() && !to.join(name).exists() {
            fs::copy(from.join(name), to.join(name))?;
        }
    }
    if owned
        .path
        .as_deref()
        // The record's path is canonical; the session's folder may not be.
        .is_some_and(|p| {
            let base = brigadier_frames::canonical(made).unwrap_or_else(|_| made.into());
            crate::os::path_starts_with(Path::new(p), &base)
        })
    {
        fs::write(made.join(RETAINED), b"")?;
    }
    write(to, &owned)?;
    fs::remove_file(from.join(RECORD))
}

/// The folder of the session that made a handed-on worktree, kept only for it and any other handed
/// on from there [D35, D1080].
pub(super) fn drop_maker(dir: &Path, owned: &Owned) -> io::Result<()> {
    let path = Path::new(owned.path.as_deref().unwrap_or_default());
    if let Some(maker) = path.ancestors().find(|d| d.join(RETAINED).exists())
        && owned.inherited.is_some()
        && !maker.join("session.json").exists()
        && !(super::kept::others(dir)).any(|o| {
            o.path
                .is_some_and(|p| crate::os::path_starts_with(Path::new(&p), maker))
        })
    {
        crate::os::remove_tree(maker)?;
    }
    Ok(())
}
