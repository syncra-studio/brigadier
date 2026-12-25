//! Machine-wide build budget: one per-user named-pipe token pool owned by the daemon, shared by
//! leads, workers, checks, previews and test copies. On Unix, `RUSTC_WRAPPER=brigadier` takes one
//! token per `rustc` and hands the same pipe to `rustc`'s codegen threads via `CARGO_MAKEFLAGS`.
//! On Windows, a named semaphore plays the pipe's part (`budget/windows.rs`).

#[cfg(unix)]
mod cpu;
mod inner;
#[cfg(unix)]
mod pool;
#[cfg(unix)]
mod queue;
#[cfg(unix)]
mod unix;
#[cfg(windows)]
mod windows;

use std::path::Path;
use std::process::Command;
use std::sync::atomic::AtomicBool;

/// A user's or project's own `RUSTC_WRAPPER` (such as `sccache`), chained inside ours.
pub const INNER_WRAPPER: &str = "BRIGADIER_RUSTC_INNER";
/// Set in a wrapped `rustc`'s environment so a nested `rustc` never waits on a second token.
pub const HELD: &str = "BRIGADIER_BUDGET_HELD";

/// Live pool state for `brigadier sessions`.
#[derive(Clone, Copy, Debug)]
pub struct Status {
    pub out: usize,
    pub total: usize,
    pub waiting: usize,
    /// Checks and preview starts waiting for a free core.
    pub checks: usize,
}

/// Held while a check or preview start that took its turn runs: the next in line counts it.
pub struct Turn {
    #[cfg(unix)]
    _held: Option<queue::Entry>,
}

/// Before a check or preview start runs `cmd`: waits in arrival order while the daemon measures
/// every core busy with tools other than Rust or `pressed` says memory is short, saying so on
/// stderr, then lets it run unchanged. Never for cargo, whose each rustc the pool gates already.
/// Runs at once when no other check or preview start runs, without the daemon's pool, and after
/// five minutes. Hold the turn while it runs.
pub fn turn(cmd: &str, pressed: &dyn Fn() -> bool) -> Turn {
    #[cfg(unix)]
    {
        Turn {
            _held: queue::wait(cmd, pressed),
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (cmd, pressed);
        Turn {}
    }
}

/// Fast path at the very top of `brigadier`'s `main`: if invoked as `RUSTC_WRAPPER`, acquires a
/// token (or runs immediately when the daemon or pipe is absent), runs `rustc` (or the chained
/// inner wrapper) and exits with its status. Returns immediately for every other command.
pub fn wrap() {
    #[cfg(unix)]
    unix::wrap();
    #[cfg(windows)]
    windows::wrap();
}

/// Starts the daemon's background pool manager and non-Rust CPU governor.
pub fn spawn_daemon(stop: &'static AtomicBool) {
    #[cfg(unix)]
    pool::spawn(stop);
    #[cfg(windows)]
    windows::spawn(stop);
}

/// Wakes the daemon's pool manager so it exits promptly on shutdown without polling `stop`.
pub fn stop_daemon() {
    #[cfg(unix)]
    pool::wake();
}

/// Live counts of cores handed out and compiles waiting, or `None` when no pool is active.
pub fn status() -> Option<Status> {
    #[cfg(unix)]
    {
        unix::status()
    }
    #[cfg(windows)]
    {
        windows::status()
    }
}

/// Whether `path` names Brigadier's own CLI binary or wrapper entry point (to avoid wrapping
/// ourselves or hashing it).
pub fn is_brigadier_wrapper(path: &str) -> bool {
    let Some(name) = Path::new(path).file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    name == "brigadier"
        || name.starts_with("brigadier-rustc")
        || (cfg!(windows) && name.eq_ignore_ascii_case("brigadier.exe"))
}

/// Budget environment variables for a session's agent: sets `RUSTC_WRAPPER` to Brigadier's
/// wrapper entry point and chains any existing wrapper (`RUSTC_WRAPPER` /
/// `CARGO_BUILD_RUSTC_WRAPPER`) inside ours.
pub(crate) fn env_vars(
    existing_wrapper: Option<String>,
    existing_inner: Option<String>,
) -> Vec<(String, String)> {
    #[cfg(unix)]
    let path = unix::wrapper_path();
    #[cfg(windows)]
    let path = windows::wrapper_path();
    let mut vars = vec![("RUSTC_WRAPPER".into(), path)];
    let inner = existing_wrapper
        .filter(|w| !is_brigadier_wrapper(w))
        .or_else(|| existing_inner.filter(|w| !is_brigadier_wrapper(w)));
    if let Some(w) = inner {
        vars.push((INNER_WRAPPER.into(), w));
    }
    vars
}

/// Applies the machine-wide budget wrapper (and user's login job settings when missing) to a
/// command started outside a session's agent shell, such as daemon checks and previews.
pub fn apply(cmd: &mut Command) {
    let login = crate::adapters::setup::login().vars;
    let var = |k: &str| std::env::var(k).ok().or_else(|| login.get(k).cloned());
    let existing = var("RUSTC_WRAPPER")
        .filter(|w| !is_brigadier_wrapper(w))
        .or_else(|| var("CARGO_BUILD_RUSTC_WRAPPER").filter(|w| !is_brigadier_wrapper(w)));
    let inner = var(INNER_WRAPPER);
    for (k, v) in env_vars(existing, inner) {
        cmd.env(k, v);
    }
    for k in ["CARGO_BUILD_JOBS", "RAYON_NUM_THREADS"] {
        if std::env::var_os(k).is_none()
            && let Some(v) = login.get(k)
        {
            cmd.env(k, v);
        }
    }
}
