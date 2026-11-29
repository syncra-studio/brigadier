//! The helper's start: one at a time, under the guard the switch's write and Off also take.

use super::{HUB, fetch, lock, on, stop_helper, verbs};
use std::io;
use std::path::Path;
use std::process::Command;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// One start of the helper at a time, from its check of the switch to its open: every launch and
/// the download's own take it, and so do the switch's write and a helper's connecting, so Off never
/// lands between them. The signature check comes before it, so neither Off nor status waits on one.
static START: Mutex<()> = Mutex::new(());

/// START, held: only `start_guard` makes one, so what takes it can only run under START.
pub(crate) struct Starting {
    _held: MutexGuard<'static, ()>,
}

pub(crate) fn start_guard() -> Starting {
    Starting {
        _held: lock(&START),
    }
}

/// Starts the helper while computer use is on, asking macOS for `ask` first.
pub(super) fn launch(data: &Path, ask: &str) -> io::Result<()> {
    start_checked(data, Some(ask), None)
}

/// Starts the helper afresh, unless one was launched since the caller found `seen`.
pub(super) fn relaunch(data: &Path, seen: Option<Instant>) -> io::Result<()> {
    start_checked(data, None, Some(seen))
}

/// The cached helper, its signature checked again: one that fails it goes and downloads afresh,
/// carrying `ask` to the download's own launch.
fn start_checked(data: &Path, ask: Option<&str>, seen: Option<Option<Instant>>) -> io::Result<()> {
    if !on(data) {
        return Err(io::Error::other(verbs::OFF));
    }
    let app = fetch::need(data, &|| false).map_err(io::Error::other)?;
    if fetch::verify(&app).is_err() {
        let _ = app.parent().map(std::fs::remove_dir_all);
        fetch::helper(data, Some(Duration::ZERO), ask);
        return Ok(());
    }
    let start = start_guard();
    if seen.is_some_and(|seen| *lock(&HUB.launched) != seen) {
        return Ok(());
    }
    open_helper(&start, data, &app, ask)
}

/// Starts `app`, checked by the caller, through LaunchServices, behind the user's apps, so macOS
/// charges the grants to it [D913]; `ask` has it ask macOS for a grant first. Every other helper
/// goes first, connected or not yet, so two starts leave one. Only while computer use is on, read
/// here under `_start`, right before the open.
pub(super) fn open_helper(
    _start: &Starting,
    data: &Path,
    app: &Path,
    ask: Option<&str>,
) -> io::Result<()> {
    if !on(data) {
        return Err(io::Error::other(verbs::OFF));
    }
    end_helpers(data);
    *lock(&HUB.launched) = Some(Instant::now());
    if let Some(ask) = ask {
        let mut asked = lock(&HUB.asked);
        asked.0 |= ask != "screenRecording";
        asked.1 |= ask != "accessibility";
    }
    let mut open = Command::new("/usr/bin/open");
    open.stderr(std::process::Stdio::null());
    open.args(["-g", "-j", "-n", "-a"])
        .arg(app)
        .args(["--args", "--data"])
        .arg(data);
    if let Some(ask) = ask {
        open.args(["--ask", ask]);
    }
    match open.status()?.success() {
        true => Ok(()),
        false => Err(io::Error::other(
            "macOS couldn't open Brigadier Computer Use.",
        )),
    }
}

/// Ends every helper run from this data's downloads, also one opened that hasn't connected yet.
pub(super) fn end_helpers(data: &Path) {
    stop_helper();
    let Ok(dir) = std::fs::canonicalize(data.join("computer")) else {
        return;
    };
    for p in brigadier_frames::procs::all() {
        if brigadier_frames::procs::exe(p.pid).is_some_and(|e| e.starts_with(&dir)) {
            #[cfg(unix)]
            unsafe {
                libc::kill(p.pid, libc::SIGTERM)
            };
        }
    }
}
