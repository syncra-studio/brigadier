//! Filesystem watch registration and path resolution helpers for `git::watch`.

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::path::{Path, PathBuf};

/// Watches `root`: native recursive watch on macOS (FSEvents) and Windows (ReadDirectoryChangesW);
/// on Linux, registers non-recursive inotify watches while skipping `.git`, `node_modules`,
/// `target`, and other heavy build directories so we never exhaust `fs.inotify.max_user_watches`.
pub(super) fn watch_root(watcher: &mut RecommendedWatcher, root: &Path) -> notify::Result<()> {
    #[cfg(not(target_os = "linux"))]
    {
        watcher.watch(root, RecursiveMode::Recursive)
    }
    #[cfg(target_os = "linux")]
    {
        watch_linux_tree(watcher, root)
    }
}

#[cfg(target_os = "linux")]
fn watch_linux_tree(watcher: &mut RecommendedWatcher, root: &Path) -> notify::Result<()> {
    const SKIP: &[&str] = &[
        ".git",
        "node_modules",
        "target",
        "dist",
        "build",
        "out",
        ".next",
        ".nuxt",
        ".svelte-kit",
        ".turbo",
        ".parcel-cache",
        ".cache",
        ".vite",
        "coverage",
        "__pycache__",
        ".pytest_cache",
        ".mypy_cache",
        ".ruff_cache",
        ".venv",
        "venv",
        ".gradle",
    ];
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        watcher.watch(&dir, RecursiveMode::NonRecursive)?;
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                if entry.file_type().is_ok_and(|t| t.is_dir()) {
                    let name = entry.file_name();
                    if !name.to_str().is_some_and(|n| SKIP.contains(&n)) {
                        stack.push(entry.path());
                    }
                }
            }
        }
    }
    Ok(())
}

/// A path as events name it, links resolved (`/private/tmp`, not `/tmp`), also when its last parts
/// aren't there yet.
pub(crate) fn resolved(path: &Path) -> PathBuf {
    for existing in path.ancestors() {
        if let (Ok(base), Ok(rest)) = (
            brigadier_frames::canonical(existing),
            path.strip_prefix(existing),
        ) {
            return match rest.as_os_str().is_empty() {
                true => base,
                false => base.join(rest),
            };
        }
    }
    path.to_path_buf()
}
