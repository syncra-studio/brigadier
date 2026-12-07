//! The app's live read of computer use, and its Test screen access [D911, D912, C91].

#[cfg(not(windows))]
use super::RECHECK;
use super::{
    CALL_WAIT, Fail, HUB, START_WAIT, fetch, lock, on, relaunch, stop_helper, tool, verbs, waited,
};
use serde_json::{Value, json};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, mpsc};
use std::time::{Duration, Instant};
use std::{io, thread};

/// How long a test's capture may wait on the user answering macOS's alert: the driver may hold it
/// that long, so the test keeps the computer, and status keeps off the driver, until it's answered.
const ALERT_WAIT: Duration = Duration::from_secs(120);
/// How long status waits on the driver's read before it answers with what it knew: a read takes
/// ~20 ms, a stuck driver up to CALL_WAIT. A launch it starts is never waited on.
const QUICK: Duration = Duration::from_millis(150);
/// A read or launch running behind status, one at a time, and what the last one failed with, when.
static BUSY: AtomicBool = AtomicBool::new(false);
static FAILED: Mutex<Option<(String, Instant)>> = Mutex::new(None);

/// The last failure behind status, unless the helper was launched since (Try again, a restart).
fn failed() -> Option<String> {
    let (why, at) = lock(&FAILED).clone()?;
    lock(&HUB.launched)
        .is_none_or(|launched| launched < at)
        .then_some(why)
}

/// Runs `work` behind status unless one runs already: its answer if it comes within `wait`.
fn behind<T: Send + 'static>(
    data: &Path,
    wait: Duration,
    work: impl FnOnce(&Path) -> Result<T, String> + Send + 'static,
) -> Option<Result<T, String>> {
    if BUSY.swap(true, Ordering::SeqCst) {
        return None;
    }
    let (to, got) = mpsc::channel();
    let data = data.to_path_buf();
    thread::spawn(move || {
        let done = work(&data);
        *lock(&FAILED) = done.as_ref().err().map(|why| (why.clone(), Instant::now()));
        BUSY.store(false, Ordering::SeqCst);
        let _ = to.send(done);
    });
    got.recv_timeout(wait).ok()
}

pub(super) fn status(data: &Path) -> Value {
    #[cfg(not(windows))]
    let last = *lock(&HUB.grants);
    #[cfg(windows)]
    let last = lock(&HUB.link).uia.map(|uia| (uia, uia));
    let no_cursor = lock(&HUB.link).no_cursor.clone();
    let (a, s) = super::start::asked(data);
    let asked: Vec<&str> = [(a, "accessibility"), (s, "screenRecording")]
        .into_iter()
        .filter_map(|(yes, name)| yes.then_some(name))
        .collect();
    let reply = |helper: &str, grants: Option<(bool, bool)>, error: Option<String>| {
        #[cfg(windows)]
        let (helper, grants) = {
            let current = lock(&HUB.link).uia.map(|uia| (uia, uia));
            if helper == "ready" && current != Some((true, true)) {
                ("starting", current)
            } else {
                (helper, grants.and(current))
            }
        };
        let mut r = json!({"ok": true, "on": on(data), "helper": helper, "accessibility": word(grants.map(|g| g.0)), "screenRecording": word(grants.map(|g| g.1)), "noCursor": no_cursor, "asked": asked});
        if let Some(e) = error {
            r["error"] = e.into();
        }
        // From macOS 15 Screen Recording isn't all: macOS asks once more, at the helper's first
        // capture and about monthly after, whether it may capture directly. Nothing says how it
        // was answered, so Settings shows the last Test screen access, read from a file: never
        // behind the driver, so the page's kept copy is set right at once [C91].
        #[cfg(target_os = "macos")]
        {
            r["consent"] = consent().into();
            r["tested"] = std::fs::read(data.join("computer").join("tested"))
                .ok()
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or(Value::Null);
        }
        r
    };
    if !on(data) {
        *lock(&FAILED) = None;
        return reply("off", None, None);
    }
    match fetch::helper(data, None, None) {
        fetch::Helper::Absent => return reply("absent", None, None),
        fetch::Helper::Downloading { done, size } => {
            let mut r = reply("downloading", last, None);
            (r["done"], r["size"]) = (done.into(), size.into());
            return r;
        }
        fetch::Helper::Failed(e) => return reply("failed", last, Some(e)),
        fetch::Helper::Ready(_) => {}
    }
    if !lock(&HUB.link).ready {
        let launched = *lock(&HUB.launched);
        if launched.is_none_or(|at| at.elapsed() > START_WAIT) {
            let failed = launched.is_some();
            // Not waited on, as a launch checks the helper's signature first: a failure shows next read.
            behind(data, Duration::ZERO, move |data| {
                relaunch(data, launched).map_err(|e| e.to_string())
            });
            if failed {
                return reply(
                    "failed",
                    last,
                    Some(
                        "Brigadier Computer Use didn't start; Brigadier is starting it again."
                            .into(),
                    ),
                );
            }
        }
        // A launch that failed behind an earlier status.
        let failed = failed();
        return reply(
            if failed.is_some() {
                "failed"
            } else {
                "starting"
            },
            last,
            failed,
        );
    }
    // A test's capture may wait behind macOS's alert, and the driver with it: the last grants stand.
    if verbs::testing() {
        return reply("ready", last, None);
    }
    let read = behind(data, QUICK, |data| {
        grants(data).map_err(|f| match f {
            Fail::NotSent(e) => e,
            Fail::Unknown => "Brigadier Computer Use didn't answer.".into(),
        })
    });
    match read {
        Some(Ok(g)) => reply("ready", Some(g), None),
        Some(Err(e)) => reply("failed", last, Some(e)),
        // Still reading: what the last read said, or how it failed; none yet is still starting.
        None => match failed() {
            Some(e) => reply("failed", last, Some(e)),
            None if last.is_none() => reply("starting", None, None),
            None => reply("ready", last, None),
        },
    }
}

/// Test screen access, the user's click in Settings › Computer use: one throwaway capture of the
/// window they clicked in (`pid`, `window`), so macOS's capture alert comes now, while they're
/// there, and not at an agent's first screenshot mid-task [C91, D2032, D909]. It holds the
/// computer as a session would, so none takes it meanwhile [D907]; nothing is kept.
pub(super) fn test(
    data: &Path,
    args: &[String],
    rows: &dyn Fn() -> Vec<Value>,
) -> io::Result<Value> {
    let n = |i: usize| (args.get(i)?.parse::<i64>().ok()).filter(|v| *v > 0);
    let (Some(pid), Some(window)) = (n(2), n(3)) else {
        return Err(io::Error::other(
            "usage: brigadier computer test <pid> <window>",
        ));
    };
    if !on(data) {
        return Err(io::Error::other("Turn computer use on first."));
    }
    // Before taking the computer, so a call that can't run never holds it.
    fetch::need(data, &|| false).map_err(io::Error::other)?;
    verbs::test_take(rows).map_err(io::Error::other)?;
    // Pixels only: a PNG read with no session would also mint the driver's capture, which needs a
    // session ("capture binding is invalid", Cua 0.54.0) [C130].
    let shot = json!({"pid": pid, "window_id": window, "include_accessibility_tree": false, "display_only": true});
    #[cfg(target_os = "macos")]
    let record = data.join("computer").join("tested");
    let (to, answer) = mpsc::channel();
    let data = data.to_path_buf();
    thread::spawn(move || {
        let capture = |shot| {
            waited(
                &data,
                "get_window_state",
                shot,
                ALERT_WAIT,
                &|| false,
                false,
            )
        };
        let found = verbs::shot::throwaway(shot, capture);
        // Still unanswered: the driver would hold every later call behind it, so the helper goes.
        if matches!(found, Err(Fail::Unknown)) {
            stop_helper();
        }
        verbs::test_done();
        let _ = to.send(found);
    });
    let found = answer.recv_timeout(CALL_WAIT).unwrap_or(Err(Fail::Unknown));
    let passed = matches!(&found, Ok(Ok(f)) if !f["screenshot_file_path"].is_null());
    // The last test's result and when, for status: a failed one replaces a pass.
    #[cfg(target_os = "macos")]
    {
        let at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let _ = std::fs::write(record, json!({"ok": passed, "at": at}).to_string());
    }
    let why = match found {
        _ if passed => return Ok(json!({"ok": true})),
        // The driver's own words go to the log; the row gets plain ones (proposed) [C130].
        Ok(found) => {
            let raw = match found {
                Ok(found) => found["screenshot_error"].to_string(),
                Err(why) => why,
            };
            eprintln!("brigadierd: computer test: {raw}");
            "Couldn't take a test picture of Brigadier's window. Test again in a moment.".into()
        }
        Err(Fail::NotSent(why)) => why,
        // Proposed: the capture may be waiting on macOS's own question; it goes on behind.
        Err(Fail::Unknown) => "Brigadier Computer Use didn't answer in time. If macOS asks you to allow it, choose Allow.".into(),
    };
    Err(io::Error::other(why))
}

/// macOS asks for its direct-capture consent from 15 on; 13 and 14 have only the grant.
#[cfg(target_os = "macos")]
fn consent() -> bool {
    static MAJOR: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
    *MAJOR.get_or_init(|| {
        let mut buf = [0u8; 32];
        let mut len = buf.len();
        let ok = unsafe {
            libc::sysctlbyname(
                c"kern.osproductversion".as_ptr(),
                buf.as_mut_ptr().cast(),
                &mut len,
                std::ptr::null_mut(),
                0,
            )
        } == 0;
        let version = String::from_utf8_lossy(&buf[..len]);
        let major = version.trim_end_matches('\0').split('.').next();
        major
            .filter(|_| ok)
            .and_then(|m| m.parse().ok())
            .unwrap_or(15)
    }) >= 15
}

fn word(granted: Option<bool>) -> &'static str {
    match granted {
        Some(true) => "granted",
        Some(false) => "notGranted",
        None => "unknown",
    }
}

/// Windows asks for no grants: both read as the driver reaching UI Automation, which it checks
/// once per helper, as each check starts PowerShell. Without it nothing can be read or done.
#[cfg(windows)]
pub(crate) fn grants(data: &Path) -> Result<(bool, bool), Fail> {
    let (conn, known) = {
        let link = lock(&HUB.link);
        (link.conn, link.uia)
    };
    let uia = match known {
        Some(uia) => uia,
        None => {
            let found =
                tool(data, "check_permissions", json!({}), &|| false)?.map_err(Fail::NotSent)?;
            found["uia"] == true
        }
    };
    // Kept only as this helper's, still the one linked; a replaced one's answer is never shown.
    {
        let mut link = lock(&HUB.link);
        if link.conn != conn {
            return Err(Fail::NotSent(
                "Brigadier Computer Use started again.".into(),
            ));
        }
        link.uia = Some(uia);
        *lock(&HUB.grants) = Some((uia, uia));
    }
    match uia {
        true => Ok((true, true)),
        false => Err(Fail::NotSent(
            "Brigadier Computer Use can't reach Windows' UI Automation, so it can't read or use apps. Restart Windows, then try again.".into(),
        )),
    }
}

/// The grants as the driver says now: Accessibility, Screen Recording. A missing one starts the
/// helper afresh now and then, as macOS answers each process once.
#[cfg(not(windows))]
pub(crate) fn grants(data: &Path) -> Result<(bool, bool), Fail> {
    let found = tool(data, "check_permissions", json!({}), &|| false)?.map_err(Fail::NotSent)?;
    let both = (
        found["accessibility"] == true,
        found["screen_recording"] == true,
    );
    *lock(&HUB.grants) = Some(both);
    let launched = *lock(&HUB.launched);
    let stale = launched.is_none_or(|at| at.elapsed() > RECHECK);
    // A restart drops the driver's reads, so never under a session or a test that holds the computer.
    if !(both.0 && both.1) && stale && verbs::holder().is_none() && !verbs::testing() {
        // Behind, so the read (and status behind it) never waits on the signature check.
        let data = data.to_path_buf();
        std::thread::spawn(move || relaunch(&data, launched));
    }
    Ok(both)
}
