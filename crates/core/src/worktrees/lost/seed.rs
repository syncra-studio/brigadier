//! A worktree starts from a build of its project, not from nothing: made or restored, it takes the
//! build output of the checkout on its base (a worker's lead), then of the repository's own.

use super::{REBUILT, exact, found, git, links_into};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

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
/// are the same; the rest (`.next`…) only where both are one snapshot (`exact`). Only as a clone the
/// disk shares (APFS, a reflink), never a copy that takes the space again. One that fails is built.
/// How many folders it shared.
pub fn seed(repo: &Path, base: &str, to: &Path, picks: &[String]) -> usize {
    if cfg!(windows) {
        return 0;
    }
    let mut from: Vec<PathBuf> = on(repo, base).into_iter().collect();
    from.extend(Some(repo.to_path_buf()).filter(|r| !from.contains(r)));
    (from.iter().filter(|s| s.as_path() != to))
        .map(|src| clone_built(repo, src, to, picks).unwrap_or(0))
        .sum()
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
    // Built from what both hold, sources and config (`.env.local`) alike, or not taken.
    let exact = exact(src, to)?;
    let (top, inside) = (
        brigadier_frames::canonical(src)?,
        brigadier_frames::canonical(to)?,
    );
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
        // A link on the way (a tracked `pkg` linking out) would take the clone outside the session.
        let up = at.parent().unwrap_or(to);
        let existing = up.ancestors().find(|p| p.symlink_metadata().is_ok());
        let canon = brigadier_frames::canonical(existing.unwrap_or(to));
        if !canon.is_ok_and(|c| c.starts_with(&inside)) {
            eprintln!(
                "seed: {} not cloned: a link takes it outside the worktree",
                rel.display()
            );
            continue;
        }
        if let Some(up) = at.parent() {
            fs::create_dir_all(up)?;
        }
        let done = match name {
            "target" => clone_target(&dir, &at, 0),
            _ => clone(&dir, &at),
        };
        match done {
            Ok(()) if name == "target" => {
                cloned += 1;
                sweep_later(dir.clone());
            }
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

/// `target` without its `incremental` caches, a profile's or a cross target's profile's: rebuilt
/// anyway, as the project's own crates are, and most of its files, so most of the clone's time.
fn clone_target(from: &Path, to: &Path, depth: u8) -> io::Result<()> {
    fs::create_dir(to)?;
    let profile = |d: &Path| d.join("incremental").is_dir();
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        if entry.file_name() == "incremental" {
            continue;
        }
        let (src, dst) = (entry.path(), to.join(entry.file_name()));
        // Only the top's children are looked into, never a `deps` of thousands.
        let holds = entry.file_type()?.is_dir()
            && (profile(&src)
                || (depth == 0 && fs::read_dir(&src)?.flatten().any(|e| profile(&e.path()))));
        match holds {
            true => clone_target(&src, &dst, depth + 1)?,
            false => clone(&src, &dst)?,
        }
    }
    Ok(())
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

/// Cargo never deletes a crate's old builds, so a long-lived `target` grows by the week, and every
/// session's clone of it with it. At most weekly, in the background and never during a build, each
/// profile's `deps` files not read in the week before its latest build go: that build's stay, and
/// one taken wrongly is only built again, as cargo rebuilds a missing output.
fn sweep_later(target: PathBuf) {
    const WEEK: Duration = Duration::from_secs(7 * 86_400);
    let stamp = target.join(".brigadier-swept");
    let age = fs::metadata(&stamp)
        .and_then(|m| m.modified())
        .map(|t| t.elapsed());
    if age.is_ok_and(|a| a.is_ok_and(|a| a < WEEK)) {
        return;
    }
    std::thread::spawn(move || {
        // Stamped first, so one that dies part way isn't run again at once.
        if building(&target) || fs::write(&stamp, "").is_err() {
            return;
        }
        let gone = sweep(&target, WEEK);
        eprintln!(
            "seed: swept {gone} old build files from {}",
            target.display()
        );
    });
}

/// Deletes the `deps` files of each profile, a cross target's too, last read more than `keep` before
/// the newest read among that profile's own; stops if a build starts. How many it deleted.
// shortcut: trusts read times, which a disk mounted noatime doesn't keep; there it takes files still
// used, so they're built again once, so upgrade to cargo's own fingerprints if that's ever seen.
fn sweep(target: &Path, keep: Duration) -> usize {
    let dirs = |d: &Path| -> Vec<PathBuf> {
        let all = fs::read_dir(d).into_iter().flatten().flatten();
        all.map(|e| e.path()).filter(|p| p.is_dir()).collect()
    };
    let profiles = dirs(target).into_iter().flat_map(|p| {
        let mut inner = dirs(&p);
        inner.push(p);
        inner
    });
    let mut gone = 0;
    for deps in profiles.map(|p| p.join("deps")).filter(|d| d.is_dir()) {
        let files: Vec<(PathBuf, SystemTime)> =
            (fs::read_dir(&deps).into_iter().flatten().flatten())
                .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
                .filter_map(|e| Some((e.path(), e.metadata().ok()?.accessed().ok()?)))
                .collect();
        let newest = files.iter().map(|f| f.1).max();
        let Some(cut) = newest.and_then(|n| n.checked_sub(keep)) else {
            continue;
        };
        for (i, (path, _)) in files.iter().filter(|f| f.1 < cut).enumerate() {
            if i % 1000 == 999 && building(target) {
                return gone;
            }
            gone += usize::from(fs::remove_file(path).is_ok());
        }
    }
    gone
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sweep_takes_only_what_each_profile_stopped_reading() {
        let target = std::env::temp_dir().join(format!("brigadier-sweep-{}", std::process::id()));
        let _ = fs::remove_dir_all(&target);
        let now = SystemTime::now();
        let days = |n: u64| now - Duration::from_secs(n * 86_400);
        let put = |rel: &str, read: SystemTime| {
            let path = target.join(rel);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            let file = fs::File::create(&path).unwrap();
            file.set_times(fs::FileTimes::new().set_accessed(read))
                .unwrap();
            path
        };
        let used = put("debug/deps/libnew.rlib", now);
        let lately = put("debug/deps/libweek.rlib", days(3));
        let old = put("debug/deps/libold.rlib", days(10));
        // A profile last built long ago keeps its own latest build.
        let release = put("release/deps/librel.rlib", days(60));
        let cross = put("aarch64-apple-darwin/debug/deps/libx.rlib", days(40));
        let cross_old = put("aarch64-apple-darwin/debug/deps/liby.rlib", days(50));
        assert_eq!(sweep(&target, Duration::from_secs(7 * 86_400)), 2);
        assert!(used.exists() && lately.exists() && release.exists() && cross.exists());
        assert!(!old.exists() && !cross_old.exists());
        fs::remove_dir_all(&target).unwrap();
    }
}
