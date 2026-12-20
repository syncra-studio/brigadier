//! A worker's bounds: its level never wider than its lead's, and its builds and processes sharing
//! the machine with its siblings' and the user's own.

use crate::Spec;
use std::path::Path;

/// `level` held to `cap` (ask < auto < full): past it, the widest of `levels` within it.
pub fn within(level: Option<String>, cap: Option<&str>, levels: &[&str]) -> Option<String> {
    let rank = |l: &str| ["ask", "auto", "full"].iter().position(|x| *x == l);
    let Some(cap) = cap.and_then(rank) else {
        return level;
    };
    match level.as_deref().and_then(rank) {
        Some(at) if at <= cap => level,
        _ => (levels.iter().rev())
            .find(|l| rank(l).is_some_and(|at| at <= cap))
            .map(|l| l.to_string()),
    }
}

/// A worker's builds share the machine with its siblings' and the user's own: half its cores each
/// for cargo's jobs and rayon's threads, unless the user set them.
pub(super) fn bounded(spec: &Spec) -> Vec<(String, String)> {
    if !spec.dir.join("worker.json").exists() {
        return vec![];
    }
    let cores = std::thread::available_parallelism().map_or(4, |n| n.get());
    let half = (cores / 2).max(2).to_string();
    let login = crate::adapters::setup::login().vars;
    (["CARGO_BUILD_JOBS", "RAYON_NUM_THREADS"].into_iter())
        .filter(|k| std::env::var_os(k).is_none() && !login.contains_key(*k))
        .map(|k| (k.to_string(), half.clone()))
        .collect()
}

/// A worker's host, and so its agent and all it runs, at a lower priority than the user's apps and
/// Brigadier's own windows, so many parallel workers never starve them. Best effort;
/// any other session's host keeps its own.
pub fn lower(dir: &Path) {
    if !dir.join("worker.json").exists() {
        return;
    }
    let owner: serde_json::Value =
        serde_json::from_slice(&std::fs::read(dir.join("owner.json")).unwrap_or_default())
            .unwrap_or_default();
    let Some(pid) = owner["pid"].as_u64().filter(|p| *p > 1) else {
        return;
    };
    // Only its live host: a stale record's pid may be another process's by now.
    let start = owner["start_us"].as_u64().unwrap_or(0);
    if !brigadier_frames::lock_held(&dir.join("owner.lock"))
        || brigadier_frames::procs::same(pid as i32, start).is_none()
    {
        return;
    }
    #[cfg(unix)]
    unsafe {
        let pid = pid as libc::id_t;
        if libc::getpriority(libc::PRIO_PROCESS, pid) < 10 {
            libc::setpriority(libc::PRIO_PROCESS, pid, 10);
        }
    }
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            BELOW_NORMAL_PRIORITY_CLASS, OpenProcess, PROCESS_SET_INFORMATION, SetPriorityClass,
        };
        let handle = OpenProcess(PROCESS_SET_INFORMATION, 0, pid as u32);
        if !handle.is_null() {
            SetPriorityClass(handle, BELOW_NORMAL_PRIORITY_CLASS);
            CloseHandle(handle);
        }
    }
}
