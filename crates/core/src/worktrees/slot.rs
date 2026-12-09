//! A new worker can start in the worktree a finished sibling left, moved rather than made [D15]:
//! on its own branch, with no file but git's, its includes and the build output `seed` would give
//! it. Taken only when nothing there can touch the new task; on any doubt, a fresh one is made.
//! The earlier worker's record keeps its path and branch: its next message makes it a fresh one
//! there (`crate::session::FREED`).

use super::{busy, git, live, lost, read};
use crate::Spec;
use std::cell::RefCell;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

thread_local! {
    static OFFERED: RefCell<Option<PathBuf>> = const { RefCell::new(None) };
}

/// Runs `make` with the worktree of the session in `old` on offer to the one it makes. The caller
/// holds what keeps that session still: its queue's lock and `super::lock`, its agent stopped.
pub fn offered<T>(old: &Path, make: impl FnOnce() -> T) -> T {
    OFFERED.set(Some(old.to_path_buf()));
    let made = make();
    OFFERED.set(None);
    made
}

/// Puts a worktree at `path` on `branch`: the one on offer when it may be taken, else a new one.
pub(super) fn add(
    spec: &Spec,
    repo: &Path,
    path: &Path,
    branch: &str,
    picks: &[String],
) -> io::Result<String> {
    if let Some(old) = OFFERED.take() {
        match taken(spec, &old, repo, path, branch, picks) {
            Ok(true) => return Ok(String::new()),
            Ok(false) => {}
            Err(e) => eprintln!("slot {}: {e}", old.display()),
        }
    }
    let to = path.to_string_lossy();
    git(repo, &["worktree", "add", "--quiet", &to, branch])
}

fn taken(
    spec: &Spec,
    old: &Path,
    repo: &Path,
    path: &Path,
    branch: &str,
    picks: &[String],
) -> io::Result<bool> {
    // Windows can't tell what runs in a folder (`busy::in_use`), so whether one does isn't known.
    if cfg!(windows) {
        return Ok(false);
    }
    let Some(owned) = read(old)?.filter(|o| !o.failed && Path::new(&o.repo) == repo) else {
        return Ok(false);
    };
    let (Some(from), Some(admin), Some(back)) = (live(&owned), &owned.admin, &owned.branch) else {
        return Ok(false);
    };
    let from = from.to_path_buf();
    // A git command at work in it, or anything running there: the user's shell, a server.
    if Path::new(admin).join("index.lock").exists() {
        return Ok(false);
    }
    busy::in_use(old, &[old])?;
    if !git(&from, &["status", "--porcelain", "--untracked-files=all"])?.is_empty() {
        return Ok(false);
    }
    let Some(kept) = lost::kept(&from, repo, picks, branch)? else {
        return Ok(false);
    };
    let freed = old.join(crate::session::FREED);
    fs::write(&freed, b"")?;
    let moved = git(&from, &["checkout", "-q", branch]).and_then(|_| {
        let (from, to) = (from.to_string_lossy(), path.to_string_lossy());
        git(repo, &["worktree", "move", &from, &to]).inspect_err(|_| {
            let _ = git(Path::new(from.as_ref()), &["checkout", "-q", back]);
        })
    });
    if let Err(e) = moved {
        let _ = fs::remove_file(&freed);
        return Err(e);
    }
    // The new worker's now: what it can't use goes, else it goes whole and a fresh one is made.
    let cleared = clear(spec, path, &kept);
    if let Err(e) = cleared {
        let to = path.to_string_lossy();
        git(repo, &["worktree", "remove", "--force", &to])?;
        return Err(e);
    }
    Ok(true)
}

/// Takes every file git doesn't track out of `path` but the build folders in `kept`, into the
/// session's own trash, which empties beside its agent.
fn clear(spec: &Spec, path: &Path, kept: &[PathBuf]) -> io::Result<()> {
    let all = git(path, &["ls-files", "-z", "--others", "--directory"])?;
    let gone: Vec<PathBuf> = (all.split('\0'))
        .map(|rel| rel.trim_end_matches('/'))
        .filter(|rel| !rel.is_empty() && !kept.iter().any(|k| k == Path::new(rel)))
        .map(|rel| path.join(rel))
        .collect();
    if gone.is_empty() {
        return Ok(());
    }
    crate::session::unbuild(spec, &gone)?;
    let dir = spec.dir.clone();
    std::thread::spawn(move || crate::session::unbuilt(&dir));
    Ok(())
}
