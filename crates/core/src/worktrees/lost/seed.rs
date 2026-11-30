//! A worktree starts from a build of its project, not from nothing: made or restored, it takes the
//! build output of the checkout on its base (a worker's lead), then of the repository's own.

use super::{REBUILT, found, git, hidden, links_into};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// Their tools check each file against its sources, so any commit's do: cargo builds the project's
/// own crates again, as their sources are newer, and takes the rest as built.
const CHECKED: &[&str] = &[
    "target",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".turbo",
    ".parcel-cache",
    ".gradle",
];
/// What a `node_modules` was installed by; nothing checks it as code runs.
const LOCKS: &[&str] = &[
    "pnpm-lock.yaml",
    "package-lock.json",
    "npm-shrinkwrap.json",
    "yarn.lock",
    "bun.lock",
    "bun.lockb",
];

/// Clones each rebuildable build folder `to` lacks, from the checkout on `base`, then from `repo`'s:
/// those of `CHECKED` from any commit; a `node_modules` where the lockfiles beside it and at the top
/// are the same; the rest (`.next`…) only on `to`'s commit with no edit. Only as a clone the disk
/// shares (APFS, a reflink), never a copy that takes the space again. One that fails is built.
pub fn seed(repo: &Path, base: &str, to: &Path, picks: &[String]) {
    if cfg!(windows) {
        return;
    }
    let mut from: Vec<PathBuf> = on(repo, base).into_iter().collect();
    from.extend(Some(repo.to_path_buf()).filter(|r| !from.contains(r)));
    for src in from.iter().filter(|s| s.as_path() != to) {
        let _ = clone_built(repo, src, to, picks);
    }
}

/// The checkout with `base` checked out, but the repository's own.
fn on(repo: &Path, base: &str) -> Option<PathBuf> {
    let list = git(repo, &["worktree", "list", "--porcelain"]).ok()?;
    let want = format!("branch refs/heads/{base}");
    (list.split("\n\n"))
        .filter(|w| w.lines().any(|l| l == want))
        .find_map(|w| {
            w.lines()
                .next()?
                .strip_prefix("worktree ")
                .map(PathBuf::from)
        })
        .filter(|p| p.is_dir())
}

fn clone_built(repo: &Path, src: &Path, to: &Path, picks: &[String]) -> io::Result<usize> {
    let head = |p: &Path| git(p, &["rev-parse", "HEAD"]);
    let edits = git(src, &["status", "--porcelain", "--untracked-files=no"])?;
    let exact = head(src)? == head(to)? && edits.is_empty() && hidden(src)?.is_empty();
    let top = brigadier_frames::canonical(src)?;
    let mut cloned = 0;
    for dir in found(src, repo, picks, REBUILT)? {
        let Ok(rel) = dir.strip_prefix(src) else {
            continue;
        };
        let name = rel.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let fits = match name {
            "target" => !building(&dir),
            "node_modules" => same_locks(src, to, rel.parent().unwrap_or(Path::new(""))),
            _ => exact || CHECKED.contains(&name),
        };
        let at = to.join(rel);
        if !fits || at.symlink_metadata().is_ok() || links_into(&dir, &[&top, src]) {
            continue;
        }
        if let Some(up) = at.parent() {
            fs::create_dir_all(up)?;
        }
        match clone(&dir, &at) {
            Ok(()) => cloned += 1,
            // A part clone would pass for a whole one.
            Err(_) => fs::remove_dir_all(&at).or_else(|e| match e.kind() {
                io::ErrorKind::NotFound => Ok(()),
                _ => Err(e),
            })?,
        }
    }
    Ok(cloned)
}

/// Whether a cargo build holds a profile's lock in `target`: a clone then may take half its writes.
fn building(target: &Path) -> bool {
    let profiles = fs::read_dir(target).into_iter().flatten().flatten();
    // A profile's, or a cross target's profile's.
    let dirs = profiles.flat_map(|p| {
        let inner = fs::read_dir(p.path()).into_iter().flatten().flatten();
        std::iter::once(p.path()).chain(inner.map(|i| i.path()).collect::<Vec<_>>())
    });
    dirs.filter_map(|d| fs::File::open(d.join(".cargo-lock")).ok())
        .any(|f| matches!(f.try_lock_shared(), Err(fs::TryLockError::WouldBlock)))
}

/// Whether the lockfiles in `rel` and at the top are the same in both, one of them there at least.
fn same_locks(src: &Path, to: &Path, rel: &Path) -> bool {
    let mut any = false;
    for dir in [rel, Path::new("")] {
        for lock in LOCKS {
            match (
                fs::read(src.join(dir).join(lock)),
                fs::read(to.join(dir).join(lock)),
            ) {
                (Ok(a), Ok(b)) if a == b => any = true,
                (Err(_), Err(_)) => {}
                _ => return false,
            }
        }
    }
    any
}

/// One call clones the whole tree, times and all; it fails, not copies, off APFS or across disks.
#[cfg(target_os = "macos")]
fn clone(from: &Path, to: &Path) -> io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    // <sys/clonefile.h>: a link at `from` is cloned as a link.
    const CLONE_NOFOLLOW: u32 = 0x0001;
    let from = CString::new(from.as_os_str().as_bytes()).map_err(io::Error::other)?;
    let to = CString::new(to.as_os_str().as_bytes()).map_err(io::Error::other)?;
    // SAFETY: both paths are NUL-terminated and live for the whole call.
    match unsafe { libc::clonefile(from.as_ptr(), to.as_ptr(), CLONE_NOFOLLOW) } {
        0 => Ok(()),
        _ => Err(io::Error::last_os_error()),
    }
}

/// `always` fails where the disk can't share blocks (btrfs, XFS do); times kept, or cargo would
/// take a dependency copied after its dependent for a rebuilt one.
#[cfg(not(target_os = "macos"))]
fn clone(from: &Path, to: &Path) -> io::Result<()> {
    let done = std::process::Command::new("cp")
        .args(["-R", "--reflink=always", "--preserve=timestamps"])
        .arg(from)
        .arg(to)
        .status()?;
    match done.success() {
        true => Ok(()),
        false => Err(io::Error::other("cp could not clone")),
    }
}
