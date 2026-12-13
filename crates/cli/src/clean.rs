//! Unified startup & background hygiene sweep: drains `.trash/`, prunes dead Brigadier worktree
//! registrations pointing under `<data>/sessions/`, cleans stale temp/socket/process-mark files,
//! `sim-records/` and the simulators no live session uses, removed-project `home-draft-*`, and stale review jobs.

use brigadier_core::{self as core, os, projects};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Runs once off the daemon's startup path so `daemon.sock` binds immediately while leftovers
/// from crashes, offline deletes, or older builds are quietly cleaned up.
pub fn startup(data: PathBuf) {
    std::thread::spawn(move || {
        os::purge_trash(&data);
        sweep_temp_and_marks(&data);
        crate::attach::sweep_home(&data);
        crate::workers::prune_reviews(&data);
        crate::sim::startup_sweep(&data);
        prune_project_worktrees(&data);
    });
}

/// Removes dead `.git/worktrees/*` admin dirs whose `gitdir` points under `<data>/sessions/` and
/// whose worktree folder no longer exists. Never touches non-Brigadier worktrees.
fn prune_project_worktrees(data: &Path) {
    for p in projects::list(data).unwrap_or_default() {
        let folder = Path::new(&p.folder);
        if folder.is_dir() {
            let _ = core::worktrees::prune::prune_brigadier(data, folder);
        }
    }
}

/// Sweeps stale temp symlinks/socket aliases and interrupted `process-marks.*.tmp` files.
fn sweep_temp_and_marks(data: &Path) {
    let cutoff = SystemTime::now() - Duration::from_secs(5 * 60);
    // Interrupted `process-marks.<pid>-<nonce>.tmp` files in `<data>`.
    for entry in fs::read_dir(data).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with("process-marks.")
            && name.ends_with(".tmp")
            && entry
                .metadata()
                .and_then(|m| m.modified())
                .is_ok_and(|t| t < cutoff)
        {
            let _ = fs::remove_file(entry.path());
        }
    }
    #[cfg(unix)]
    {
        // Dead `/tmp/brigadier-<uid>/*` symlinks pointing at gone session `tmp` dirs.
        let uid = unsafe { libc::getuid() };
        let links = PathBuf::from(format!("/tmp/brigadier-{uid}"));
        for entry in fs::read_dir(&links).into_iter().flatten().flatten() {
            let p = entry.path();
            if let Ok(target) = fs::read_link(&p)
                && !target.exists()
            {
                let _ = fs::remove_file(&p);
            }
        }
        let _ = fs::remove_dir(&links);
        // Orphaned `/tmp/brigadier-socket-*` dirs left by a SIGKILL mid-bind/connect.
        for entry in fs::read_dir("/tmp").into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with("brigadier-socket-")
                && entry
                    .metadata()
                    .and_then(|m| m.modified())
                    .is_ok_and(|t| t < cutoff)
            {
                let _ = os::remove_tree(&entry.path());
            }
        }
    }
}
