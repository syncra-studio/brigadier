//! A worktree starts from a build of its project, not from nothing: made or restored, it takes the
//! build output of the checkout on its base (a worker's lead), then of the repository's own.

use super::{REBUILT, exact, found, git, links_into};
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

/// A `target` or `node_modules` is the tool's only beside its manifest, else maybe anyone's folder.
pub(super) fn made_by_tool(dir: &Path) -> bool {
    let manifest = match dir.file_name().and_then(|n| n.to_str()) {
        Some("target") => "Cargo.toml",
        Some("node_modules") => "package.json",
        _ => return true,
    };
    dir.parent().is_some_and(|up| up.join(manifest).is_file())
}

/// Clones each rebuildable build folder `to` lacks, from the checkout on `base`, then from `repo`'s:
/// those of `CHECKED` from any commit; a `node_modules` where the lockfiles beside it and at the top
/// are the same; the rest (`.next`…) only where both are one snapshot (`exact`). Only as a clone the
/// disk shares (APFS, a reflink), never a copy that takes the space again. One that fails is built.
/// Each is cloned in `stage` and moved into place whole, so a build never reads half of one [D56];
/// `beside`, for a copy beside its agent, runs that move and splits big folders. `first` runs
/// once, right before its first clone. How many folders it shared.
pub fn seed(
    repo: &Path,
    base: &str,
    to: &Path,
    picks: &[String],
    stage: &Path,
    beside: Option<&Place<'_>>,
    first: &mut dyn FnMut(),
) -> usize {
    if cfg!(windows) {
        return 0;
    }
    let mut from: Vec<PathBuf> = on(repo, base).into_iter().collect();
    from.extend(Some(repo.to_path_buf()).filter(|r| !from.contains(r)));
    let mut first = Some(first);
    let mut once = || {
        if let Some(f) = first.take() {
            f()
        }
    };
    (from.iter().filter(|s| s.as_path() != to))
        .map(|src| {
            clone_built(repo, src, to, picks, stage, beside, &mut once).unwrap_or_else(|e| {
                eprintln!("seed: {} not shared: {e}", src.display());
                0
            })
        })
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

fn clone_built(
    repo: &Path,
    src: &Path,
    to: &Path,
    picks: &[String],
    stage: &Path,
    beside: Option<&Place<'_>>,
    first: &mut dyn FnMut(),
) -> io::Result<usize> {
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
        first();
        // Never made again in a session folder a delete took meanwhile.
        if let Err(e) = fs::create_dir(stage)
            && e.kind() != io::ErrorKind::AlreadyExists
        {
            return Err(e);
        }
        let tmp = stage.join(cloned.to_string());
        let done = match name {
            "target" => clone_target(&dir, &tmp, 0, beside.is_some()),
            _ => clone_split(&dir, &tmp, beside.is_some()),
        };
        // One the agent made itself meanwhile stays its own.
        let into = &mut || {
            fs::create_dir_all(at.parent().unwrap_or(to))?;
            fs::rename(&tmp, &at)
        };
        let moved = done.and_then(|()| match beside {
            Some(place) => place(into),
            None => into(),
        });
        match moved {
            Ok(()) => cloned += 1,
            // A part clone would pass for a whole one.
            Err(_) => fs::remove_dir_all(&tmp).or_else(|e| match e.kind() {
                io::ErrorKind::NotFound => Ok(()),
                _ => Err(e),
            })?,
        }
    }
    Ok(cloned)
}

/// `target` without its `incremental` caches, a profile's or a cross target's profile's: rebuilt
/// anyway, as the project's own crates are, and most of its files, so most of the clone's time.
fn clone_target(from: &Path, to: &Path, depth: u8, split: bool) -> io::Result<()> {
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
            true => clone_target(&src, &dst, depth + 1, split)?,
            false => clone_split(&src, &dst, split)?,
        }
    }
    Ok(())
}

/// One move of a whole clone into the worktree, for a copy beside its agent: under its lock, while
/// it's still there [D56].
pub type Place<'a> = dyn Fn(&mut dyn FnMut() -> io::Result<()>) -> io::Result<()> + 'a;

/// Folders holding more entries are cloned an entry at a time when `split`.
const SPLIT: usize = 2000;

/// `from` cloned to `to`; with `split`, a folder holding over `SPLIT` entries all told one entry at
/// a time: on APFS one clone holds every rename on the disk till it ends, its agent's too [D56].
fn clone_split(from: &Path, to: &Path, split: bool) -> io::Result<()> {
    // Counts down `left` by the entries under `dir`, stopping at none left.
    fn count(dir: &Path, left: &mut usize) -> io::Result<()> {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            if *left == 0 {
                break;
            }
            *left -= 1;
            if entry.file_type()?.is_dir() {
                count(&entry.path(), left)?;
            }
        }
        Ok(())
    }
    let mut left = SPLIT + 1;
    if split && cfg!(target_os = "macos") && from.symlink_metadata()?.is_dir() {
        count(from, &mut left)?;
    }
    if left > 0 {
        return clone(from, to);
    }
    fs::create_dir(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        clone_split(&entry.path(), &to.join(entry.file_name()), split)?;
    }
    Ok(())
}

/// A profile's locks, by cargo's version: one, then a build's and an artifacts' (1.9x).
const CARGO_LOCKS: [&str; 3] = [".cargo-lock", ".cargo-build-lock", ".cargo-artifact-lock"];

/// A profile's dirs in `target`, a cross target's profile's too.
fn profiles(target: &Path) -> Vec<PathBuf> {
    let dirs = |d: &Path| -> Vec<PathBuf> {
        let all = fs::read_dir(d).into_iter().flatten().flatten();
        // Only real ones: a linked dir may be another checkout's.
        let real = all.filter(|e| e.file_type().is_ok_and(|t| t.is_dir()));
        real.map(|e| e.path()).collect()
    };
    (dirs(target).into_iter())
        .flat_map(|p| dirs(&p).into_iter().chain([p]).collect::<Vec<_>>())
        .collect()
}

/// Whether a cargo build holds a profile's lock in `target`: a clone then may take half its writes.
fn building(target: &Path) -> bool {
    let locks = profiles(target)
        .into_iter()
        .flat_map(|d| CARGO_LOCKS.map(|l| d.join(l)));
    locks
        .filter_map(|l| fs::File::open(l).ok())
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

/// What of a finished worktree's build output `seed` wouldn't give a checkout of `to` there: a
/// `node_modules` whose lockfiles change or that has none, the rest but `CHECKED` built from another
/// tree, and any linking into `from`, which moves [D15]. The rest, by path. None while a cargo
/// build holds a `target`.
pub(in crate::worktrees) fn kept(
    from: &Path,
    repo: &Path,
    picks: &[String],
    to: &str,
) -> io::Result<Option<Vec<PathBuf>>> {
    let tree = |c: &str| git(from, &["rev-parse", &format!("{c}^{{tree}}")]);
    let exact = tree("HEAD")? == tree(to)?;
    let top = brigadier_frames::canonical(from)?;
    let mut kept = vec![];
    for dir in found(from, repo, picks, REBUILT)? {
        let Ok(rel) = dir.strip_prefix(from) else {
            continue;
        };
        let name = rel.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let fits = match name {
            "target" if building(&dir) => return Ok(None),
            "node_modules" => locks_stay(from, to, rel.parent().unwrap_or(Path::new(""))),
            _ => exact || name == "target" || CHECKED.contains(&name),
        };
        if fits && !links_into(&dir, &[&top, from]) {
            kept.push(rel.to_path_buf());
        }
    }
    Ok(Some(kept))
}

/// Whether a lockfile is in `rel` or at the top, and none of them differs between HEAD and `to`.
fn locks_stay(from: &Path, to: &str, rel: &Path) -> bool {
    let all: Vec<String> = [rel, Path::new("")]
        .iter()
        .flat_map(|d| LOCKS.iter().map(|l| d.join(l).display().to_string()))
        .collect();
    let mut args = vec!["diff", "--quiet", "HEAD", to, "--"];
    args.extend(all.iter().map(String::as_str));
    all.iter().any(|l| from.join(l).is_file()) && git(from, &args).is_ok()
}

/// One call clones the whole tree, times and all; it fails, not copies, off APFS or across disks.
#[cfg(target_os = "macos")]
pub(super) fn clone(from: &Path, to: &Path) -> io::Result<()> {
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
pub(super) fn clone(from: &Path, to: &Path) -> io::Result<()> {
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

    fn fresh(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("brigadier-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_target_is_cargos_only_beside_a_manifest() {
        let repo = fresh("manifest");
        assert!(!made_by_tool(&repo.join("target")));
        assert!(!made_by_tool(&repo.join("node_modules")));
        assert!(made_by_tool(&repo.join(".next")));
        fs::write(repo.join("Cargo.toml"), "").unwrap();
        fs::write(repo.join("package.json"), "{}").unwrap();
        assert!(made_by_tool(&repo.join("target")) && made_by_tool(&repo.join("node_modules")));
        fs::remove_dir_all(&repo).unwrap();
    }
}
