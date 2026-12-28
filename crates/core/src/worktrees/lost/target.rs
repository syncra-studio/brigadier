//! Cargo's `target`: which checkout's is worth sharing, its clone, and its place in a worktree.

use super::cow;
use super::seed::Place;
use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};

/// `target` for a host dev build. No `incremental` caches, rebuilt anyway as the project's own
/// crates are, and most of its files; no `release`, `tmp`, app bundle or other machine's target.
pub(super) fn clone_target(from: &Path, to: &Path, depth: u8) -> io::Result<()> {
    fs::create_dir(to)?;
    let profile = |d: &Path| d.join("incremental").is_dir();
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let (name, dir) = (entry.file_name(), entry.file_type()?.is_dir());
        let name = name.to_string_lossy();
        let top =
            depth == 0 && (name == "tmp" || name.ends_with(".app") || dir && other_host(&name));
        if top || name == "incremental" || name == "release" {
            continue;
        }
        let (src, dst) = (entry.path(), to.join(entry.file_name()));
        // Only the top's children are looked into, never a `deps` of thousands.
        let holds = dir
            && (profile(&src)
                || (depth == 0 && fs::read_dir(&src)?.flatten().any(|e| profile(&e.path()))));
        match holds {
            true => clone_target(&src, &dst, depth + 1)?,
            false if dir && depth > 0 => clone_unlinked(&src, &dst)?,
            false => cow::clone_tree(&src, &dst, false)?,
        }
    }
    if depth == 0 {
        uncache(to);
    }
    Ok(())
}

/// Drops each CMake cache a crate's build script left in the clone `target`: it names the folder it
/// was made in, and CMake fails in any other. Without one it configures afresh.
fn uncache(target: &Path) {
    for profile in profiles(target) {
        let crates = fs::read_dir(profile.join("build"));
        for dir in crates.into_iter().flatten().flatten() {
            let _ = fs::remove_file(dir.path().join("out/build/CMakeCache.txt"));
        }
    }
}

/// A cross target's dir, named by its triple (`x86_64-pc-windows-msvc`), for another machine.
fn other_host(name: &str) -> bool {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        os => os,
    };
    name.matches('-').count() >= 2
        && !(name.starts_with(std::env::consts::ARCH) && name.contains(os))
}

/// A profile's dir (`deps`, `.fingerprint`, `build`, ...) in one atomic clone, but where it holds
/// loose `.o`: those are skipped. macOS debug builds leave them, never read by cargo, their
/// binaries' debug info pointing at the source's own. A `deps` of 315k took 8.7 s whole, 2.5 s
/// without; each clone also deletes far faster.
fn clone_unlinked(from: &Path, to: &Path) -> io::Result<()> {
    let (mut objects, mut kept) = (false, vec![]);
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        match entry.file_name().as_encoded_bytes().ends_with(b".o") {
            true => objects = true,
            false => kept.push(entry),
        }
    }
    if !objects {
        return cow::clone_tree(from, to, false);
    }
    fs::create_dir(to)?;
    for entry in kept {
        cow::clone_tree(&entry.path(), &to.join(entry.file_name()), false)?;
    }
    Ok(())
}

/// A profile's locks, by cargo's version: one, then a build's and an artifacts' (1.9x).
const CARGO_LOCKS: [&str; 3] = [".cargo-lock", ".cargo-build-lock", ".cargo-artifact-lock"];

/// A profile's dirs in `target`, a cross target's profile's too.
pub(super) fn profiles(target: &Path) -> Vec<PathBuf> {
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

/// `profiles`, but only those `clone_target` takes, with a crate built in them: none in a stub, as
/// `cargo metadata` or a claim cut short leaves.
fn built(target: &Path) -> Vec<PathBuf> {
    let mut all = profiles(target);
    all.retain(|p| {
        let rel = p.strip_prefix(target).unwrap_or(p);
        let mut names = rel.iter().map(|n| n.to_string_lossy());
        !names.any(|n| n == "release" || other_host(&n)) && crates(p) > 0
    });
    all
}

/// How many crates' builds a profile's dir holds.
fn crates(profile: &Path) -> usize {
    fs::read_dir(profile.join(".fingerprint")).map_or(0, Iterator::count)
}

/// How many crates' builds `target` holds.
pub(super) fn size(target: &Path) -> usize {
    built(target).iter().map(|p| crates(p)).sum()
}

/// Every profile's lock in `target`, shared, so a build there waits till they're dropped; none
/// while one runs: a clone then may take half its writes.
fn hold(target: &Path) -> Option<Vec<File>> {
    let locks = profiles(target)
        .into_iter()
        .flat_map(|d| CARGO_LOCKS.map(|l| d.join(l)));
    (locks.filter_map(|l| File::open(l).ok()))
        .map(|f| match f.try_lock_shared() {
            Err(fs::TryLockError::WouldBlock) => None,
            _ => Some(f),
        })
        .collect()
}

/// Whether a cargo build runs in `target`.
pub(super) fn building(target: &Path) -> bool {
    hold(target).is_none()
}

/// Whether `target` has a build to share, none running in it.
pub(super) fn usable(target: &Path) -> bool {
    !built(target).is_empty() && !building(target)
}

/// Whether `target` is a real folder with no crate built in it, which a warm one fills.
pub(super) fn stub(target: &Path) -> bool {
    target.file_name().is_some_and(|n| n == "target")
        && target.symlink_metadata().is_ok_and(|m| m.is_dir())
        && built(target).is_empty()
}

/// Whether `from`'s `target` is `usable` and built since its `Cargo.lock` took the text `to`'s has.
pub(super) fn fresh(from: &Path, to: &Path) -> bool {
    let (target, lock) = (from.join("target"), from.join("Cargo.lock"));
    let time = |p: &Path| p.metadata().and_then(|m| m.modified()).ok();
    usable(&target)
        && fs::read(&lock).ok() == fs::read(to.join("Cargo.lock")).ok()
        && (built(&target).iter()).any(|p| time(&p.join(".fingerprint")) >= time(&lock))
}

/// Clones `from` by way of `tmp` into `at`, whose profiles' locks are held from before the clone
/// till `sync` has run: a cargo that starts meanwhile waits for the warm build, as it does for any
/// other build. An error where one runs there already, or has built: that `target` stays its own.
pub(super) fn share(
    from: &Path,
    at: &Path,
    tmp: &Path,
    place: &Place<'_>,
    sync: impl FnOnce() -> io::Result<()>,
) -> io::Result<()> {
    let source = hold(from).ok_or(io::ErrorKind::WouldBlock)?;
    let mut claimed = vec![];
    place(&mut || {
        claimed = claim(from, at)?;
        Ok(())
    })?;
    clone_target(from, tmp, 0)?;
    drop(source);
    place(&mut || land(tmp, at))?;
    let _ = crate::os::remove_tree(tmp);
    let _ = sync();
    Ok(())
}

/// Makes `at` with the locks `from`'s profiles have, each held.
fn claim(from: &Path, at: &Path) -> io::Result<Vec<File>> {
    let mut held = vec![];
    for profile in built(from) {
        let dir = at.join(profile.strip_prefix(from).map_err(io::Error::other)?);
        fs::create_dir_all(&dir)?;
        for name in CARGO_LOCKS.iter().filter(|l| profile.join(l).is_file()) {
            let mut open = File::options();
            let lock = (open.create(true).truncate(false).write(true)).open(dir.join(name))?;
            lock.try_lock()?;
            held.push(lock);
        }
    }
    match stub(at) {
        true => Ok(held),
        false => Err(io::ErrorKind::AlreadyExists.into()),
    }
}

/// Moves what's in `from` into `to`, whose own files stay: the held locks among them.
fn land(from: &Path, to: &Path) -> io::Result<()> {
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let (src, dst) = (entry.path(), to.join(entry.file_name()));
        match dst.symlink_metadata() {
            Err(_) => crate::os::trash::rename_with_retry(&src, &dst)?,
            Ok(m) if m.is_dir() && entry.file_type()?.is_dir() => land(&src, &dst)?,
            Ok(_) => {}
        }
    }
    Ok(())
}
