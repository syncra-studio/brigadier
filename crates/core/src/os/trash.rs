//! Atomic rename-aside trash and resilient parallel tree removal across macOS, Linux and Windows.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

/// True inside `brigadierd`, where trashed folders purge asynchronously in the background.
/// Standalone CLI processes keep this false so they finish purging before exiting (zero trace).
static DAEMON_MODE: AtomicBool = AtomicBool::new(false);
static PURGING: AtomicBool = AtomicBool::new(false);

pub fn set_daemon_mode(on: bool) {
    DAEMON_MODE.store(on, Ordering::Relaxed);
}

pub fn is_daemon_mode() -> bool {
    DAEMON_MODE.load(Ordering::Relaxed)
}

pub fn trash_dir(data: &Path) -> PathBuf {
    if cfg!(target_os = "macos") {
        data.join(".trash.noindex")
    } else {
        data.join(".trash")
    }
}

/// Atomically moves `path` into `<data>/.trash/<uuid>` so callers unblock in O(1), then purges
/// it in the background (in the daemon) or immediately in parallel (in standalone CLI calls).
/// Falls back to direct resilient removal when rename fails (e.g. across volumes).
pub fn trash_aside(data: &Path, path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
        Ok(_) => {}
    }
    let root = trash_dir(data);
    let moved = fs::create_dir_all(&root).and_then(|()| {
        let dest = root.join(crate::adapters::uuid());
        rename_with_retry(path, &dest).map(|()| dest)
    });
    match moved {
        Ok(dest) => {
            if is_daemon_mode() {
                wake_purge(data.to_path_buf());
                Ok(())
            } else {
                let res = remove_tree_resilient(&dest);
                let _ = fs::remove_dir(&root);
                res
            }
        }
        Err(_) => remove_tree_resilient(path),
    }
}

/// Drains `<data>/.trash[.noindex]/` using bounded parallelism. Safe to call at startup or repeatedly.
pub fn purge_trash(data: &Path) {
    purge_dir(&trash_dir(data));
    if cfg!(target_os = "macos") {
        purge_dir(&data.join(".trash"));
    }
}

fn purge_dir(root: &Path) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let items: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    if items.is_empty() {
        let _ = fs::remove_dir(root);
        return;
    }
    // Up to 4 workers in parallel so multi-deletes drain fast without thrashing I/O.
    for batch in items.chunks(4) {
        std::thread::scope(|s| {
            for item in batch {
                s.spawn(move || {
                    let gone = match fs::symlink_metadata(item) {
                        Ok(m) if m.file_type().is_dir() => remove_tree_resilient(item),
                        Ok(_) => remove_file_resilient(item),
                        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
                        Err(e) => Err(e),
                    };
                    if let Err(e) = gone {
                        eprintln!("brigadier: trash {}: {e}", item.display());
                    }
                });
            }
        });
    }
    let _ = fs::remove_dir(root);
}

fn wake_purge(data: PathBuf) {
    if PURGING.swap(true, Ordering::AcqRel) {
        return;
    }
    std::thread::spawn(move || {
        struct Reset;
        impl Drop for Reset {
            fn drop(&mut self) {
                PURGING.store(false, Ordering::Release);
            }
        }
        let _reset = Reset;
        // Loop once more if new entries landed while we were purging.
        for _ in 0..8 {
            purge_trash(&data);
            let more = fs::read_dir(trash_dir(&data))
                .ok()
                .and_then(|mut d| d.next())
                .is_some();
            if !more {
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    });
}

/// Rename with short backoff on Windows transient access/sharing locks (Defender, indexers).
pub(crate) fn rename_with_retry(from: &Path, to: &Path) -> io::Result<()> {
    #[cfg(not(windows))]
    {
        fs::rename(from, to)
    }
    #[cfg(windows)]
    {
        let mut last = None;
        for delay in [0u64, 10, 25, 50, 100, 150, 200] {
            if delay > 0 {
                std::thread::sleep(Duration::from_millis(delay));
            }
            match fs::rename(from, to) {
                Ok(()) => return Ok(()),
                Err(e) if is_transient_win(&e) => last = Some(e),
                Err(e) => return Err(e),
            }
        }
        Err(last.unwrap_or_else(|| io::Error::other("rename failed")))
    }
}

/// Removes a directory tree reliably across platforms:
/// - Parallelizes top-level subdirectories for large trees (e.g. `target/`, `node_modules/`).
/// - Clears read-only attributes on Windows (e.g. `.git/objects/pack/*`) and `0o555` dirs on Unix.
/// - Retries transient Windows sharing violations / `ENOTEMPTY` with short backoff.
/// - Falls back to windowless `icacls /reset` on Windows only if ACLs block the owner.
/// - A path already gone, say by a second delete of the same session racing this one, is removed.
pub(crate) fn remove_tree_resilient(path: &Path) -> io::Result<()> {
    let meta = match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        meta => meta?,
    };
    if !meta.file_type().is_dir() {
        return remove_file_resilient(path);
    }
    // For directories with several child directories, delete children across up to 4 threads
    // to dramatically cut unlink latency on macOS/Windows/Linux for huge `target`/`node_modules`.
    if let Ok(read) = fs::read_dir(path) {
        let children: Vec<(PathBuf, bool)> = read
            .flatten()
            .map(|e| {
                let is_dir = e.file_type().is_ok_and(|t| t.is_dir());
                (e.path(), is_dir)
            })
            .collect();
        if children.len() >= 4 {
            let chunk = children.len().div_ceil(4);
            std::thread::scope(|s| {
                for slice in children.chunks(chunk) {
                    s.spawn(move || {
                        for (child, is_dir) in slice {
                            let _ = if *is_dir {
                                remove_dir_attempts(child)
                            } else {
                                remove_file_resilient(child)
                            };
                        }
                    });
                }
            });
        }
    }
    remove_dir_attempts(path)
}

fn remove_dir_attempts(path: &Path) -> io::Result<()> {
    let mut cleared = false;
    #[cfg(windows)]
    let mut reset_acl = false;
    let mut last = None;
    for delay in [0u64, 15, 35, 75, 150, 250] {
        if delay > 0 {
            std::thread::sleep(Duration::from_millis(delay));
        }
        match fs::remove_dir_all(path) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(e) if e.kind() == io::ErrorKind::PermissionDenied => {
                if !cleared {
                    cleared = true;
                    make_writable(path);
                    continue;
                }
                #[cfg(windows)]
                if !reset_acl {
                    reset_acl = true;
                    let _ = brigadier_frames::spawn::windowless("icacls")
                        .arg(path)
                        .args(["/reset", "/T", "/C", "/Q"])
                        .output();
                    make_writable(path);
                    continue;
                }
                last = Some(e);
            }
            Err(e) if is_transient_rm(&e) => {
                last = Some(e);
            }
            Err(e) => return Err(e),
        }
    }
    Err(last.unwrap_or_else(|| io::Error::other("remove_dir_all failed")))
}

pub(crate) fn remove_file_resilient(path: &Path) -> io::Result<()> {
    let mut cleared = false;
    let mut last = None;
    for delay in [0u64, 15, 40, 100] {
        if delay > 0 {
            std::thread::sleep(Duration::from_millis(delay));
        }
        match fs::remove_file(path) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(e) if e.kind() == io::ErrorKind::PermissionDenied && !cleared => {
                cleared = true;
                clear_readonly_one(path);
            }
            Err(e) if is_transient_rm(&e) => last = Some(e),
            Err(e) => return Err(e),
        }
    }
    Err(last.unwrap_or_else(|| io::Error::other("remove_file failed")))
}

fn is_transient_rm(e: &io::Error) -> bool {
    #[cfg(windows)]
    {
        // ERROR_ACCESS_DENIED (5), ERROR_SHARING_VIOLATION (32), ERROR_LOCK_VIOLATION (33),
        // ERROR_DIR_NOT_EMPTY (145)
        matches!(e.raw_os_error(), Some(5 | 32 | 33 | 145))
    }
    #[cfg(unix)]
    {
        matches!(
            e.raw_os_error(),
            Some(libc::ENOTEMPTY | libc::EBUSY | libc::EAGAIN)
        )
    }
}

#[cfg(windows)]
fn is_transient_win(e: &io::Error) -> bool {
    matches!(e.raw_os_error(), Some(5 | 32 | 33))
}

fn clear_readonly_one(path: &Path) {
    if let Ok(m) = fs::symlink_metadata(path) {
        if m.file_type().is_symlink() {
            return;
        }
        #[cfg(windows)]
        {
            let mut p = m.permissions();
            if p.readonly() {
                // Windows only: clears the read-only attribute, no Unix mode bits.
                #[allow(clippy::permissions_set_readonly_false)]
                p.set_readonly(false);
                let _ = fs::set_permissions(path, p);
            }
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut p = m.permissions();
            let mode = p.mode();
            if mode & 0o200 == 0 {
                p.set_mode(mode | 0o200);
                let _ = fs::set_permissions(path, p);
            }
        }
    }
}

/// Clears read-only flags (Windows) or adds owner `rwx` on directories (Unix) without ever
/// following symlinks or junctions.
fn make_writable(root: &Path) {
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(meta) = fs::symlink_metadata(&dir) else {
            continue;
        };
        // Never traverse symlinks or Windows junctions.
        if !meta.file_type().is_dir() {
            clear_readonly_one(&dir);
            continue;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = meta.permissions();
            let mode = perms.mode();
            if mode & 0o700 != 0o700 {
                perms.set_mode(mode | 0o700);
                let _ = fs::set_permissions(&dir, perms);
            }
        }
        #[cfg(windows)]
        clear_readonly_one(&dir);
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if entry.file_type().is_ok_and(|t| t.is_dir()) {
                    stack.push(p);
                } else {
                    clear_readonly_one(&p);
                }
            }
        }
    }
}
