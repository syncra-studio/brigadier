//! The helper's start: one at a time, under the guard the switch's write and Off also take.

use super::{HUB, fetch, lock, on, stop_helper, verbs};
use std::io;
use std::path::Path;
use std::process::Command;
use std::sync::{Mutex, MutexGuard};
use std::time::Instant;

/// One start of the helper at a time, from its check of the switch to its open: every launch and
/// the download's own take it, and so do the switch's write and a helper's connecting, so Off never
/// lands between them.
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
    let start = start_guard();
    launch_on(&start, data, Some(ask))
}

/// Starts the helper afresh, unless one was launched since the caller found `seen`.
pub(super) fn relaunch(data: &Path, seen: Option<Instant>) -> io::Result<()> {
    let start = start_guard();
    if *lock(&HUB.launched) != seen {
        return Ok(());
    }
    launch_on(&start, data, None)
}

fn launch_on(start: &Starting, data: &Path, ask: Option<&str>) -> io::Result<()> {
    if !on(data) {
        return Err(io::Error::other(verbs::OFF));
    }
    let app = fetch::need(data).map_err(io::Error::other)?;
    open_helper(start, data, &app, ask)
}

/// Starts `app` through LaunchServices, behind the user's apps, so macOS charges the grants to it
/// [D913]; `ask` has it ask macOS for a grant first. The one running goes. Its signature is checked
/// again each time. The caller checked the switch under `_start`.
pub(super) fn open_helper(
    _start: &Starting,
    data: &Path,
    app: &Path,
    ask: Option<&str>,
) -> io::Result<()> {
    if let Err(why) = fetch::verify(app) {
        // Changed since it was checked: it goes, so trying again downloads it afresh.
        let _ = app.parent().map(std::fs::remove_dir_all);
        return Err(io::Error::other(why));
    }
    stop_helper();
    *lock(&HUB.launched) = Some(Instant::now());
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
