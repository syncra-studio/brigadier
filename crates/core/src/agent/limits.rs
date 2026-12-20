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

/// Every session's builds share the machine-wide daemon token pool on Unix via `RUSTC_WRAPPER`
/// (with no fixed cores/2 cap), and pass through any `CARGO_BUILD_JOBS`, `RAYON_NUM_THREADS` or
/// `RUSTC_WRAPPER` the user set instead of letting `env_clear` drop them. Windows keeps half its
/// cores for workers.
pub(super) fn bounded(spec: &Spec) -> Vec<(String, String)> {
    let login = crate::adapters::setup::login().vars;
    let user_var = |k: &str| std::env::var(k).ok().or_else(|| login.get(k).cloned());
    #[cfg(unix)]
    {
        let _ = spec;
        let existing = user_var("RUSTC_WRAPPER")
            .filter(|w| !super::budget::is_brigadier_wrapper(w))
            .or_else(|| {
                user_var("CARGO_BUILD_RUSTC_WRAPPER")
                    .filter(|w| !super::budget::is_brigadier_wrapper(w))
            });
        let inner = user_var(super::budget::INNER_WRAPPER);
        let mut vars = super::budget::env_vars(existing, inner);
        for k in ["CARGO_BUILD_JOBS", "RAYON_NUM_THREADS"] {
            if let Some(v) = user_var(k).filter(|v| !v.is_empty()) {
                vars.push((k.into(), v));
            }
        }
        vars
    }
    #[cfg(windows)]
    {
        let worker = spec.dir.join("worker.json").exists();
        let cores = std::thread::available_parallelism().map_or(4, |n| n.get());
        let half = (cores / 2).max(2).to_string();
        let mut vars = Vec::new();
        for k in ["CARGO_BUILD_JOBS", "RAYON_NUM_THREADS"] {
            if let Some(v) = user_var(k).filter(|v| !v.is_empty()) {
                vars.push((k.into(), v));
            } else if worker {
                vars.push((k.into(), half.clone()));
            }
        }
        vars
    }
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
