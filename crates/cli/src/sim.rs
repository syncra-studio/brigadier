//! `brigadier sim …`: agents drive iOS Simulators and Android emulators, as they drive the browser.
//! iOS's lifecycle goes through `simctl`, its touch, keys and elements through Brigadier Simulator,
//! a helper downloaded on first use (fetch.rs); Android's all through adb (android.rs).
//! Plugins › Simulators sets them up (setup.rs). Each device is one session's at a time (holder.rs).

mod act;
mod alert;
mod android;
mod apk;
mod asks;
pub mod control;
mod create;
mod droid;
mod dropped;
mod emulator;
mod fetch;
mod helper;
mod holder;
mod jdk;
mod layout;
pub mod live;
#[cfg(target_os = "linux")]
mod openh264;
mod reader;
mod records;
mod screen;
mod sdk;
mod setup;
pub mod shape;
mod simctl;
mod tail;
mod tools;
mod verbs;
pub mod views;
mod warm;

pub(crate) use act::{played, shown};
pub use asks::{answered, live};
pub use fetch::started;
pub use setup::run;

use serde_json::Value;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

pub(crate) const HELP: &str = include_str!("sim/help.txt");

/// The live view's element outlines use the same frames as the simulator snapshot.
pub fn pointing(data: &Path, id: &str, turn: u64) -> Value {
    let read = || {
        let device = verbs::devices()?
            .into_iter()
            .find(|d| d.udid == id && d.booted)
            .ok_or("The device isn't running.")?;
        screen::pointing(data, &device, turn)
    };
    read().unwrap_or_else(|error| serde_json::json!({"ok": false, "error": error}))
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

struct BootError {
    reason: String,
    timed_out: bool,
}

impl BootError {
    fn timeout(limit: Duration, stopped: bool) -> Self {
        let minutes = limit.as_secs() / 60;
        let stopped = if stopped {
            " Brigadier shut it down."
        } else {
            ""
        };
        Self {
            reason: format!("The device didn't finish booting in {minutes} minutes.{stopped}"),
            timed_out: true,
        }
    }
}

impl From<String> for BootError {
    fn from(reason: String) -> Self {
        Self {
            reason,
            timed_out: false,
        }
    }
}

impl From<&str> for BootError {
    fn from(reason: &str) -> Self {
        reason.to_string().into()
    }
}

impl From<BootError> for String {
    fn from(error: BootError) -> Self {
        error.reason
    }
}

/// An agent's `brigadier sim …`. A chat's lead hands driving to a worker, as computer use [D931].
pub fn agent(
    data: &Path,
    me: &str,
    args: &[String],
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Value {
    let help =
        args.get(1).is_some_and(|v| v == "help") || args.iter().any(|a| a == "--help" || a == "-h");
    if help {
        let verb = args.get(1 + usize::from(args.get(1).is_some_and(|v| v == "help")));
        if verb.is_none_or(|v| v.starts_with('-')) {
            crate::relay::guides::mark(data, me, "sim");
        }
        return serde_json::json!({"ok": true, "text": usage(verb.map(String::as_str))});
    }
    if !crate::mods::simulators_on(data) {
        return crate::agent::refuse("Not sent: Simulators isn't on.");
    }
    // A lead places views and runs the lifecycle itself; its other verbs go to a worker (verbs/place.rs).
    use crate::routing::asked;
    // Not "computer": a custom computer-use job isn't the user's job for simulators; `drive` is.
    let job = asked::device_job(data, me, &["simulator", "emulator"], args);
    let line = job.map(|j| asked::device_refusal("Driving a simulator", &j, args));
    let words = asked::without_asked(args);
    let said = |id: &str| asked::user_asked(&brigadier_core::session_dir(data, id), args);
    // A worker may quote what the user wrote its lead.
    let said = || said(me) || said(&crate::workers::place(data, me).0);
    let quoted = (words.len() < args.len()).then(said);
    let how = (asked::is_lead(data, me), line.as_deref(), quoted);
    verbs::run(data, me, &words[1..], rows, here, how)
}

/// What a wrong `brigadier sim <verb> …` gets: `why`, and the verb's form.
fn wrong(why: &str, verb: &str) -> String {
    crate::agent::form::taught(why, HELP, &["sim", verb])
}

/// `brigadier sim <verb> --help`: the help's lines for that verb and the notes on it; the whole
/// help for none.
fn usage(verb: Option<&str>) -> String {
    let Some(verb) = verb.filter(|v| !v.starts_with('-')) else {
        return HELP.into();
    };
    let first = |l: &str| l.split_whitespace().next() == Some(verb);
    // `brigadier sim <verb>`, or one of several on a line: `… · twist <degrees>`.
    let names = |l: &str| {
        let mut parts = l.trim_start().split("   ·   ");
        parts
            .next()
            .and_then(|p| p.strip_prefix("brigadier sim "))
            .is_some_and(first)
            || parts.any(first)
    };
    let (mut out, mut inside) = (vec![], false);
    for line in HELP.lines() {
        // A line indented past the verbs' goes on with the one before (set's values).
        let goes_on = inside && line.starts_with("      ");
        inside = names(line) || goes_on;
        if inside {
            let indent = if goes_on { "  " } else { "" };
            out.push(format!("{indent}{}", line.trim_start()));
        }
    }
    if out.is_empty() {
        return verbs::unknown(verb);
    }
    let drives = "tap double-tap type key swipe pinch twist wait run";
    let drives = drives.split(' ').any(|v| v == verb);
    for note in HELP.lines().filter(|l| !l.starts_with(' ')) {
        let opens = note
            .split_whitespace()
            .take(2)
            .any(|w| w.eq_ignore_ascii_case(verb));
        if opens || drives && note.starts_with("Refs last") {
            out.push(String::new());
            out.push(note.into());
        }
    }
    out.push(String::new());
    out.push("Every verb takes --device. `brigadier sim --help` has them all.".into());
    out.join("\n")
}

/// A launchable build's extension, shared with the CLI's path resolution.
pub fn artifact_extension(arg: &str) -> Option<&'static str> {
    let ext = std::path::Path::new(arg).extension()?.to_str()?;
    ["app", "apk"]
        .into_iter()
        .find(|e| ext.eq_ignore_ascii_case(e))
}

/// A turn of `id`'s ended: its Ask yes goes, and so does its hold on any device. Heard late, with
/// its next turn `running` already: that turn keeps its yes, its card and the device.
pub fn turn_ended(data: &Path, id: &str, running: bool) {
    if !running {
        act::turn_ended(data, id, None);
        return gone(data, id);
    }
    let (data, id) = (data.to_path_buf(), id.to_string());
    // Its log is read, so not on the daemon's own pass.
    std::thread::spawn(move || {
        let now = asks::turn(&data, &id);
        asks::ended(&id, now.as_deref());
        act::turn_ended(&data, &id, now.as_deref());
    });
}

fn gone(data: &Path, id: &str) {
    asks::ended(id, None);
    holder::release(id);
    holder::idle(data, id);
}

/// Session `id` was deleted: its hold, sticky leases, views, and asks go, and so do the apps it
/// installed and the devices the feature booted that no live session uses (D88).
pub fn removed(data: &Path, id: &str) {
    act::turn_ended(data, id, None);
    gone(data, id);
    act::secrets::ended(id);
    control::routes_ended(id);
    holder::unlease_session(id);
    views::remove_session(data, id);
    records::gone(data, id);
    let mut devices = records::let_go(data, id);
    // Workers' own records from older builds, whose sessions went before.
    devices.extend(let_go_stale(data));
    settle(data, devices);
}

/// The uninstalls owed, then `devices` shut down unless a live session uses them: right away in a
/// standalone CLI (which would exit first), else off the daemon's own pass (adb and simctl take seconds).
pub(super) fn settle(data: &Path, devices: Vec<String>) {
    let data = data.to_path_buf();
    let run = move || {
        verbs::owed(&data);
        stopped(verbs::stop(&data, devices, true));
    };
    match brigadier_core::os::is_daemon_mode() {
        true => drop(std::thread::spawn(run)),
        false => run(),
    }
}

/// The `used` records of sessions gone or archived, dropped: the booted devices they named.
fn let_go_stale(data: &Path) -> Vec<String> {
    let mut devices = vec![];
    for id in records::sessions(data, "used") {
        if stale(data, &id) {
            devices.extend(records::let_go(data, &id));
        }
    }
    devices
}

/// Whether a `used` record's session is gone or archived; a Home draft's never is.
fn stale(data: &Path, id: &str) -> bool {
    let dir = brigadier_core::session_dir(data, id);
    !id.starts_with("@home")
        && (!dir.join("session.json").exists()
            || matches!(
                brigadier_core::session::lifecycle(&dir),
                (Some(_), Value::Null)
            ))
}

/// How many running devices removing `sessions` would shut down: those Brigadier booted that they
/// use and no other live session does (`projects remove --check`).
pub fn stopping(data: &Path, sessions: &[String]) -> usize {
    use std::collections::HashSet;
    let ours: Vec<String> = sessions.iter().map(|s| s.replace(':', "_")).collect();
    let (mut mine, mut kept) = (HashSet::new(), HashSet::new());
    for (id, devices) in records::all_used(data) {
        if ours.contains(&id) {
            mine.extend(devices);
        } else if !stale(data, &id) {
            kept.extend(devices);
        }
    }
    let mine: Vec<String> = (records::all_booted(data).into_iter())
        .filter(|d| mine.contains(d) && !kept.contains(d))
        .collect();
    if mine.is_empty() {
        return 0;
    }
    match verbs::devices() {
        Ok(all) => (all.iter())
            .filter(|d| (d.booted || d.booting) && mine.contains(&d.udid))
            .filter(|d| records::ours(data, d))
            .count(),
        Err(_) => mine.len(),
    }
}

/// The daemon's start: what a crash, an offline delete or an older build left is put right. The
/// apps of sessions gone become owed, records of sessions gone or archived go, owed uninstalls
/// run, and every device Brigadier booted that no live session uses shuts down.
pub fn startup_sweep(data: &Path) {
    let _ = std::fs::remove_file(data.join("sim-owners.json"));
    let _ = std::fs::remove_file(data.join("sim-owners.lock"));
    for id in records::sessions(data, "apps") {
        if !brigadier_core::session_dir(data, &id)
            .join("session.json")
            .exists()
        {
            records::gone(data, &id);
        }
    }
    let_go_stale(data);
    verbs::owed(data);
    // Before the devices go: a recording is pulled from its emulator.
    control::finish_left(data);
    records::unstamped(data);
    stopped(verbs::stop(data, records::all_booted(data), true));
    let data = data.to_path_buf();
    std::thread::spawn(move || keep(&data));
}

/// Each minute while Brigadier has a device it booted or shows, for those it booted or a session
/// uses: an emulator hears from it, so its idle timeout ends only one left behind, and a
/// simulator's clipboard syncs with the Mac's; one it booted and left unused shuts down. With
/// none, no device list is read.
fn keep(data: &Path) {
    loop {
        records::lapsed(data);
        let mine = records::all_booted(data);
        let none = mine.is_empty() && live::viewed().is_empty();
        let all = (!none).then(verbs::devices).and_then(Result::ok);
        let all = all.unwrap_or_default();
        for d in &all {
            if !d.booted || !(mine.contains(&d.udid) || records::in_use(data, &d.udid)) {
                continue;
            }
            match d.android() {
                true => emulator::keep(data, d),
                false => simctl::sync_clipboard(data, &d.udid),
            }
        }
        warm::idle(data, &all, &mine);
        std::thread::sleep(Duration::from_secs(60));
    }
}

/// Session `id`'s archive began: its sticky leases release right away, and once the archive
/// finishes its detached windows close and any unused devices the feature booted shut down (D88).
pub fn archived(data: &Path, id: &str) {
    holder::unlease_session(id);
    let (data, id) = (data.to_path_buf(), id.to_string());
    // Done once no archive, restore or delete is under way: archived then, or called off. However
    // long it takes; a daemon restart meanwhile finds the row archived and looks again.
    std::thread::spawn(move || {
        let dir = brigadier_core::session_dir(&data, &id);
        loop {
            if !dir.join("session.json").exists()
                || dir.join(brigadier_core::session::FAILED).exists()
            {
                return;
            }
            match brigadier_core::session::lifecycle(&dir) {
                (Some(_), Value::Null) => {
                    views::clear_windows(&data, &id);
                    control::routes_ended(&id);
                    holder::unlease_session(&id);
                    if records::uses(&data, &id) {
                        let devices = records::let_go(&data, &id);
                        stopped(verbs::stop(&data, devices, true));
                    }
                    return;
                }
                (None, Value::Null) => return,
                _ => std::thread::sleep(Duration::from_secs(2)),
            }
        }
    });
}

/// The app's quit (`{"op": "sim_quit"}`), in the daemon: each recording ends whole, every device
/// the feature booted shuts down (D88), and the screen readers this copy started on the emulators
/// left up end. Not on an update's restart.
pub fn quit(data: &Path) -> Value {
    for d in verbs::devices().unwrap_or_default() {
        control::stop_for_shutdown(&d.udid);
    }
    stopped(verbs::stop(data, records::all_booted(data), false));
    // The emulators left up are the owner's: the readers this copy started on them end, never
    // one another copy started. Asked only of an adb server already up, as asking starts one.
    let mine = records::take_readers(data);
    if !mine.is_empty() && std::net::TcpStream::connect(("127.0.0.1", 5037)).is_ok() {
        for (serial, avd) in android::running() {
            if mine.contains(&format!("{serial}\t{avd}")) {
                reader::stop(&serial);
            }
        }
    }
    serde_json::json!({"ok": true})
}

/// The app's quit, once the daemon has stopped and can't start them again: every clipboard sync
/// still running ends, the simulators it leaves up too.
pub fn end_clipboard_syncs(data: &Path) {
    simctl::end_clipboard_syncs(data);
}

fn stopped(done: Result<(), String>) {
    if let Err(e) = done {
        eprintln!("brigadier: a device didn't shut down: {e}");
    }
}

/// Whether an agent that starts a simulator or emulator outside Brigadier hears of `brigadier sim`:
/// only while the extension is on. One never set up gets the user a one-time notice in the chat.
pub fn steers(command: &str) -> bool {
    let dir = std::env::var_os(brigadier_core::agent::SESSION).map(std::path::PathBuf::from);
    let Some((data, me)) = dir
        .as_deref()
        .and_then(|d| Some((d.parent()?.parent()?, d.file_name()?.to_str()?)))
    else {
        return true;
    };
    if crate::mods::simulators_on(data) {
        return true;
    }
    let set = brigadier_core::mods::load_state(&brigadier_core::mods::mod_dir(data, "simulators"));
    let told = data.join("sim-extension-hint");
    if set.is_none() && !told.exists() {
        let (chat, _) = crate::workers::place(data, me);
        // What the notice's card sets up.
        let android = ["android", "emulator"]
            .iter()
            .any(|w| command.to_ascii_lowercase().contains(w));
        let target = match android || !cfg!(target_os = "macos") {
            true => "android",
            false => "ios",
        };
        let note = serde_json::json!({"op": "note", "data": {"event": "account", "id": "other_sim", "target": target}});
        if crate::owner::call(data, &chat, note).is_ok_and(|r| r["ok"] == true) {
            let _ = std::fs::write(told, "");
        }
    }
    false
}

/// Simulator commands that take a file resolve it from this shell's folder.
pub fn resolve_paths(mut args: Vec<String>) -> Vec<String> {
    if args.first().map(String::as_str) != Some("sim") {
        return args;
    }
    // --device and a lead's --asked can appear before the verb or after it.
    let words: Vec<usize> = (1..args.len())
        .filter(|&i| {
            !args[i].starts_with("--") && !["--device", "--asked"].contains(&&*args[i - 1])
        })
        .collect();
    let nth = match words.first().map(|&i| args[i].as_str()) {
        // `install android|jdk|ios` is Settings › Simulators' setup, not a file.
        Some("install")
            if words.get(1).is_some_and(|&i| {
                matches!(args[i].as_str(), "android" | "jdk" | "ios" | "openh264")
            }) =>
        {
            return args;
        }
        Some("install" | "add-media") => 1,
        Some("launch")
            if words.get(1).is_some_and(|&i| {
                let arg = &args[i];
                artifact_extension(arg).is_some_and(|ext| {
                    let path = Path::new(arg);
                    arg.contains(['/', '\\'])
                        || if ext == "app" {
                            path.is_dir()
                        } else {
                            path.is_file()
                        }
                })
            }) =>
        {
            1
        }
        Some("push") => 2,
        // `set route <file>`, not `set route stop`.
        Some("set")
            if words.get(1).is_some_and(|&i| args[i] == "route")
                && words.get(2).is_some_and(|&i| args[i] != "stop") =>
        {
            2
        }
        _ => return args,
    };
    if let (Some(&at), Ok(here)) = (words.get(nth), std::env::current_dir()) {
        args[at] = here.join(&args[at]).to_string_lossy().into_owned();
    }
    args
}
