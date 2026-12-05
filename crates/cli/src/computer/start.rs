//! The helper's start: one at a time, under the guard the switch's write and Off also take.

#[cfg(windows)]
pub(super) use super::start_windows::open_helper;
use super::{HUB, fetch, lock, on, stop_helper, verbs};
use std::io;
use std::path::Path;
#[cfg(not(windows))]
use std::process::Command;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// One start of the helper at a time, from its check of the switch to its open: every launch and
/// the download's own take it, and so do the switch's write and a helper's connecting, so Off never
/// lands between them. The signature check comes before it, so neither Off nor status waits on one.
static START: Mutex<()> = Mutex::new(());
/// What the last launch asked macOS for.
static LAST_ASK: Mutex<Option<String>> = Mutex::new(None);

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
    let since = Instant::now();
    if !on(data) {
        return Err(io::Error::other(verbs::OFF));
    }
    let app = fetch::need(data, &|| false).map_err(io::Error::other)?;
    if fetch::cached(&app).is_err() {
        let _ = app.parent().map(std::fs::remove_dir_all);
        #[cfg(windows)]
        super::fetch_windows::changed();
        fetch::helper(data, Some(Duration::ZERO), ask);
        return Ok(());
    }
    let start = start_guard();
    if seen.is_some_and(|seen| *lock(&HUB.launched) != seen) {
        return Ok(());
    }
    // Another launch landed while this one checked the signature, asking as much: it stands.
    let had = lock(&LAST_ASK).clone();
    let covered = had.as_deref() == Some("all") || had.as_deref() == ask;
    if ask.is_some() && covered && lock(&HUB.launched).is_some_and(|at| at > since) {
        return Ok(());
    }
    open_helper(&start, data, &app, ask)
}

/// Starts `app`, checked by the caller, through LaunchServices, behind the user's apps, so macOS
/// charges the grants to it [D913]; `ask` has it ask macOS for a grant first. Every other helper
/// goes first, connected or not yet, so two starts leave one. Only while computer use is on, read
/// here under `_start`, right before the open.
#[cfg(not(windows))]
pub(super) fn open_helper(
    _start: &Starting,
    data: &Path,
    app: &Path,
    ask: Option<&str>,
) -> io::Result<()> {
    if !on(data) {
        return Err(io::Error::other(verbs::OFF));
    }
    // A helper signed by a team takes only a daemon that team signed (its `ours`), so one started
    // by a dev build would refuse it and never connect.
    if crate::download::TEAM.is_none() && crate::download::team(app).is_some() {
        return Err(io::Error::other(
            "Brigadier Computer Use works only with a Brigadier signed by the same developer, and this build isn't. Use the released app, or sign this build's brigadierd with that Developer ID.",
        ));
    }
    end_helpers(data);
    *lock(&HUB.launched) = Some(Instant::now());
    *lock(&LAST_ASK) = ask.map(String::from);
    if let Some(ask) = ask {
        let (a, s) = asked(data);
        // "all" asks for Screen Recording only once Accessibility is allowed (the helper's `ask`):
        // until then its step still asks, so its list gets the app before Settings opens on it.
        let ax = lock(&HUB.grants).is_some_and(|(ax, _)| ax);
        let both = [
            (a || ask != "screenRecording", "accessibility"),
            (
                s || ask == "screenRecording" || (ask == "all" && ax),
                "screenRecording",
            ),
        ];
        let words: Vec<&str> = both
            .iter()
            .filter(|(yes, _)| *yes)
            .map(|(_, w)| *w)
            .collect();
        let _ = std::fs::write(data.join("computer").join("asked"), words.join(" "));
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

/// The grants a helper was launched to ask macOS for, ever, as `<data>/computer/asked` keeps them:
/// Accessibility, Screen Recording. macOS asks once, so the page's step opens System Settings after.
pub(super) fn asked(data: &Path) -> (bool, bool) {
    #[cfg(windows)]
    if super::fetch_windows::cache_root(&data.join("computer")).is_err() {
        return (false, false);
    }
    let kept = std::fs::read_to_string(data.join("computer").join("asked")).unwrap_or_default();
    (
        kept.contains("accessibility"),
        kept.contains("screenRecording"),
    )
}

/// Ends every helper run from this data's downloads, also one opened that hasn't connected yet.
pub(super) fn end_helpers(data: &Path) {
    stop_helper();
    #[cfg(windows)]
    if super::fetch_windows::cache_root(&data.join("computer")).is_err() {
        return;
    }
    let Ok(dir) = brigadier_frames::canonical(data.join("computer")) else {
        return;
    };
    for p in brigadier_frames::procs::all() {
        if brigadier_frames::procs::exe(p.pid).is_some_and(|e| e.starts_with(&dir)) {
            #[cfg(unix)]
            unsafe {
                libc::kill(p.pid, libc::SIGTERM)
            };
            #[cfg(windows)]
            brigadier_frames::procs::kill_checked(p.pid, p.start_us);
        }
    }
}
