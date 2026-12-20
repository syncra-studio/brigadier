//! Machine-wide build budget: one per-user named-pipe token pool owned by the daemon, shared by
//! leads, workers, checks, previews and test copies. On Unix, `RUSTC_WRAPPER=brigadier` takes one
//! token per `rustc` and hands the same pipe to `rustc`'s codegen threads via `CARGO_MAKEFLAGS`.
//! On Windows, workers keep the half-cores job count in `limits.rs`.

#[cfg(unix)]
mod cpu;
#[cfg(unix)]
mod pool;
#[cfg(unix)]
mod unix;

use std::path::Path;
#[cfg(unix)]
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
}

/// Fast path at the very top of `brigadier`'s `main`: if invoked as `RUSTC_WRAPPER`, acquires a
/// token (or runs immediately when the daemon or pipe is absent), runs `rustc` (or the chained
/// inner wrapper) and exits with its status. Returns immediately for every other command.
pub fn wrap() {
    #[cfg(unix)]
    unix::wrap();
}

/// Starts the daemon's background pool manager and non-Rust CPU governor.
pub fn spawn_daemon(stop: &'static AtomicBool) {
    #[cfg(unix)]
    pool::spawn(stop);
    #[cfg(not(unix))]
    let _ = stop;
}

/// Live counts of cores handed out and compiles waiting, or `None` when no pool is active.
pub fn status() -> Option<Status> {
    #[cfg(unix)]
    {
        unix::status()
    }
    #[cfg(not(unix))]
    {
        None
    }
}

/// Whether `path` names Brigadier's own CLI binary (to avoid wrapping ourselves or hashing it).
pub fn is_brigadier_wrapper(path: &str) -> bool {
    let Some(name) = Path::new(path).file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    name == "brigadier" || (cfg!(windows) && name.eq_ignore_ascii_case("brigadier.exe"))
}

/// Path to Brigadier's CLI binary beside the running executable, else bare `"brigadier"`.
#[cfg(unix)]
pub(crate) fn wrapper_path() -> String {
    let beside = brigadier_frames::beside("brigadier");
    match beside.is_file() {
        true => beside.display().to_string(),
        false => "brigadier".into(),
    }
}

/// Budget environment variables for a session's agent on Unix: sets `RUSTC_WRAPPER` to Brigadier
/// and chains any existing wrapper (`RUSTC_WRAPPER` / `CARGO_BUILD_RUSTC_WRAPPER`) inside ours.
#[cfg(unix)]
pub(crate) fn env_vars(
    existing_wrapper: Option<String>,
    existing_inner: Option<String>,
) -> Vec<(String, String)> {
    let mut vars = vec![("RUSTC_WRAPPER".into(), wrapper_path())];
    let inner = existing_wrapper
        .filter(|w| !w.is_empty() && !is_brigadier_wrapper(w))
        .or_else(|| existing_inner.filter(|w| !w.is_empty() && !is_brigadier_wrapper(w)));
    if let Some(w) = inner {
        vars.push((INNER_WRAPPER.into(), w));
    }
    vars
}

/// Applies the machine-wide budget wrapper (and user's login job settings when missing) to a
/// command started outside a session's agent shell, such as daemon checks and previews.
#[cfg(unix)]
pub fn apply(cmd: &mut Command) {
    let login = crate::adapters::setup::login().vars;
    let var = |k: &str| {
        std::env::var(k)
            .ok()
            .filter(|v| !v.is_empty())
            .or_else(|| login.get(k).cloned())
    };
    let existing = var("RUSTC_WRAPPER").or_else(|| var("CARGO_BUILD_RUSTC_WRAPPER"));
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

#[cfg(not(unix))]
pub fn apply(_cmd: &mut std::process::Command) {}
