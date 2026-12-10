//! A new worker can start in the worktree a finished sibling left, moved rather than made [D15]:
//! on its own branch, with no file but git's, its includes and the build output `seed` would give
//! it. Taken only when nothing there can touch the new task; on any doubt, a fresh one is made.
//! The earlier worker's record keeps its path and branch: its next message makes it a fresh one
//! there (`crate::session::FREED`).

use super::{busy, git, live, lost, modes, read};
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
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            OFFERED.set(None);
        }
    }
    OFFERED.set(Some(old.to_path_buf()));
    let _reset = Reset;
    make()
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
    super::copy::drain_copy(old);
    let Some(owned) =
        read(old)?.filter(|o| !o.failed && crate::os::same_path(Path::new(&o.repo), repo))
    else {
        return Ok(false);
    };
    let (Some(from), Some(admin)) = (live(&owned), &owned.admin) else {
        return Ok(false);
    };
    let from = from.to_path_buf();
    // A git command at work in it, or a sparse checkout a new one wouldn't have; then anything
    // running there: the user's shell, a server.
    let admin = Path::new(admin);
    if admin.join("index.lock").exists() || admin.join("info/sparse-checkout").exists() {
        return Ok(false);
    }
    // Brigadier's own git reads in it end in moments: what's still there 300 ms on is someone's.
    let mut in_use = Ok(());
    for attempt in 0..4 {
        if attempt > 0 {
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        in_use = busy::in_use(old, &[old]);
        if in_use.is_ok() {
            break;
        }
    }
    in_use?;
    // Clean, and no file git is told to skip (`assume-unchanged`, `skip-worktree`): a new worker's
    // edits there would go unseen.
    let flagged = |l: &str| l.starts_with(|c: char| c.is_ascii_lowercase() || c == 'S');
    if !git(&from, &["status", "--porcelain", "--untracked-files=all"])?.is_empty()
        || git(&from, &["ls-files", "-v"])?.lines().any(flagged)
    {
        return Ok(false);
    }
    let Some(kept) = lost::kept(&from, repo, picks, branch)? else {
        return Ok(false);
    };
    // Marked first, then moved whole: cut short anywhere, the earlier worker's next message finds
    // its folder on its branch, or gone and made again; the new one's undo takes what it moved.
    // Its files' modes, which git doesn't keep, for its next message's checkout, as a free does.
    modes::keep(old, &from)?;
    let freed = old.join(crate::session::FREED);
    fs::write(&freed, b"")?;
    let (from, to) = (from.to_string_lossy(), path.to_string_lossy());
    if let Err(e) = git(repo, &["worktree", "move", &from, &to]) {
        let _ = fs::remove_file(&freed);
        return Err(e);
    }
    // The new worker's now: what it can't use goes, else it goes whole and a fresh one is made.
    let cleared = git(path, &["checkout", "-q", branch]).and_then(|_| clear(spec, path, &kept));
    if let Err(e) = cleared {
        git(repo, &["worktree", "remove", "-f", "-f", &to])?;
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
