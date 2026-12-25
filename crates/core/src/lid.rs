//! Keeping going with the lid closed, the old app's way [D333, D336]. No sleep assertion stops a
//! closed lid sleeping a Mac or a Windows laptop, so while it is wanted the daemon turns the
//! system's own lever: `pmset disablesleep 1` on macOS (lid/mac.rs), the power plan's lid action set
//! to Do nothing on Windows (lid/windows.rs, D1 of #868). The setting outlives the daemon and a
//! reboot, so a marker in the data folder records it before it is set: a guard process restores
//! it when the daemon dies, and a starting daemon restores what a crash or reboot left behind. A
//! lever another app or the user turned already is theirs: never turned back.
//!
//! Before the battery is that low, the app warns once per discharge (`warned-low`, so a restart
//! doesn't warn again); after a low battery slept the computer, `slept-low` says when and at what
//! charge until the user has seen it.
//!
//! `awake lid` says how it stands, `awake lid-setup` sets it up (the Mac's sudoers rule),
//! `awake lid-seen` clears the sleep the user has seen. A debug build started with
//! `BRIGADIER_LID_DRY_RUN=1` changes nothing: the marker alone stands for the setting.

use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::Child;
use std::time::{Duration, Instant};
use std::{fs, io, thread};

#[cfg_attr(target_os = "macos", path = "lid/mac.rs")]
#[cfg_attr(windows, path = "lid/windows.rs")]
mod os;

/// On battery at or below this charge the lid sleeps the computer again, as the old app and Vorssaint.
const MIN_PERCENT: u32 = 10;
/// On battery at or below this charge, above MIN_PERCENT, the app warns of it.
const WARN_PERCENT: u32 = 15;
/// On power or above WARN_PERCENT this long, the next discharge warns again: a moment's plug-in doesn't.
const RECHARGED: Duration = Duration::from_secs(60);
/// How often battery and another app's hold are looked at again while the lid is wanted.
const CHECK_EVERY: Duration = Duration::from_secs(10);

fn dry_run() -> bool {
    cfg!(debug_assertions)
        && std::env::var_os("BRIGADIER_LID_DRY_RUN").is_some_and(|v| !v.is_empty())
}

/// Sleep disabled by this daemon; holds its pid.
fn marker(data: &Path) -> PathBuf {
    data.join("sleep-disabled")
}

/// This discharge's warning, `{at, percent}`: there until the battery has been charged.
fn warned(data: &Path) -> PathBuf {
    data.join("warned-low")
}

/// The last sleep a low battery had Brigadier ask for, `{at, percent}`, until the user has seen it.
fn slept(data: &Path) -> PathBuf {
    data.join("slept-low")
}

fn write_note(file: &Path, at: u64, percent: u32) {
    let note = json!({"at": at, "percent": percent}).to_string();
    if let Err(e) = crate::write_atomic(file, note.as_bytes()) {
        eprintln!("brigadierd: {}: {e}", file.display());
    }
}

fn read_note(file: &Path) -> Value {
    fs::read(file)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// `awake lid-seen AT`: the user has seen that the Mac slept then; a later sleep stays.
pub fn seen(data: &Path, at: Option<&String>) -> io::Result<Value> {
    let at = at.and_then(|at| at.parse().ok());
    if at.is_none() || read_note(&slept(data))["at"].as_u64() != at {
        return Ok(json!({"ok": true}));
    }
    match fs::remove_file(slept(data)) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(json!({"ok": true})),
    }
}

/// `awake lid`: `unsupported` (Windows without a lid or a plan this user may change: rows hidden),
/// `setup` (no rule lets sudo do it without a password), `low` (on battery at or below
/// MIN_PERCENT), `on` (the lever is turned now, by Brigadier or another app) or `ready`.
pub fn status(data: &Path) -> io::Result<Value> {
    let state = if !os::shown() {
        "unsupported"
    } else if sleep_disabled(data) == Some(true) {
        "on"
    } else if !authorized() {
        "setup"
    } else if os::battery().is_some_and(|b| b.low()) {
        "low"
    } else {
        "ready"
    };
    Ok(json!({"ok": true, "lid": state}))
}

/// `awake lid-setup`: on macOS installs the rule behind one administrator prompt; then says how it
/// stands.
pub fn set_up(data: &Path) -> io::Result<Value> {
    if !authorized() {
        os::install()?;
    }
    status(data)
}

fn authorized() -> bool {
    dry_run() || os::authorized()
}

/// Whether the lever is turned now; a dry run reads the marker instead.
fn sleep_disabled(data: &Path) -> Option<bool> {
    if dry_run() {
        return Some(marker(data).exists());
    }
    os::sleep_disabled()
}

/// Puts back what the marker stands for, then removes it; a failure keeps it for the next try.
fn restore(data: &Path) -> io::Result<()> {
    os::restore(data)?;
    let _ = fs::remove_file(marker(data));
    Ok(())
}

#[derive(Clone, Copy)]
struct Battery {
    percent: u32,
    /// Running on it, not on power.
    used: bool,
}

impl Battery {
    /// On battery at or below MIN_PERCENT.
    fn low(self) -> bool {
        self.used && self.percent <= MIN_PERCENT
    }

    /// Worth its warning: at or below WARN_PERCENT, not low yet.
    fn near(self) -> bool {
        self.used && self.percent <= WARN_PERCENT && !self.low()
    }
}

/// Whether keeping awake should hold with the lid closed too: Settings' `awake_lid`, off by default.
pub fn wanted(data: &Path) -> bool {
    type Stamp = Option<(std::time::SystemTime, u64)>;
    static CACHE: std::sync::Mutex<Option<(PathBuf, Stamp, bool)>> = std::sync::Mutex::new(None);
    let path = data.join("settings.json");
    let stamp = fs::metadata(&path)
        .ok()
        .and_then(|m| Some((m.modified().ok()?, m.len())));
    if let Some((p, s, val)) = CACHE.lock().unwrap_or_else(|e| e.into_inner()).as_ref()
        && *p == path
        && *s == stamp
    {
        return *val;
    }
    let saved: Value = fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let val = saved["awake_lid"] == "true";
    *CACHE.lock().unwrap_or_else(|e| e.into_inner()) = Some((path, stamp, val));
    val
}

/// Stat-cached read of `data/awake`, avoiding per-tick file reads while the daemon is idle.
pub fn awake_mode(data: &Path) -> &'static str {
    type Stamp = Option<(std::time::SystemTime, u64)>;
    static CACHE: std::sync::Mutex<Option<(PathBuf, Stamp, &'static str)>> =
        std::sync::Mutex::new(None);
    let path = data.join("awake");
    let stamp = fs::metadata(&path)
        .ok()
        .and_then(|m| Some((m.modified().ok()?, m.len())));
    if let Some((p, s, val)) = CACHE.lock().unwrap_or_else(|e| e.into_inner()).as_ref()
        && *p == path
        && *s == stamp
    {
        return val;
    }
    let set = fs::read_to_string(&path).unwrap_or_default();
    let val = crate::AWAKE_MODES
        .into_iter()
        .find(|m| *m == set.trim())
        .unwrap_or("work");
    *CACHE.lock().unwrap_or_else(|e| e.into_inner()) = Some((path, stamp, val));
    val
}

/// A starting daemon restores the sleep a crash or reboot left disabled; only its own, by the marker.
pub fn recover(data: &Path) {
    if !marker(data).exists() {
        return;
    }
    match restore(data) {
        Ok(()) => {
            eprintln!("brigadierd: restored sleep left disabled by an earlier run");
        }
        Err(e) => eprintln!("brigadierd: can't restore sleep left disabled: {e}"),
    }
}

/// Sleep held off for the lid. Not `owned` when another app had disabled it already: left to it.
struct Held {
    owned: bool,
    guard: Option<Child>,
}

impl Held {
    /// Puts sleep back, then ends the guard and removes the marker; a failure keeps both.
    fn restore(&mut self, data: &Path) -> io::Result<()> {
        os::restore(data)?;
        if let Some(guard) = &mut self.guard {
            let _ = guard.kill();
            let _ = guard.wait();
        }
        let _ = fs::remove_file(marker(data));
        Ok(())
    }
}

#[derive(Default)]
pub struct Lid {
    held: Option<Held>,
    next: Option<Instant>,
    /// When a restore that failed is tried again.
    retry: Option<Instant>,
    /// As last looked at.
    battery: Option<Battery>,
    /// When the battery is next looked at with the lid not wanted, to see a warned one charged.
    look: Option<Instant>,
    /// Since when it has been on power or above WARN_PERCENT.
    charged: Option<Instant>,
}

impl Lid {
    /// Holds or lets go, each daemon pass. Battery and another app's hold are looked at every
    /// CHECK_EVERY, and a failed hold tried again then.
    pub fn set(&mut self, data: &Path, want: bool) {
        if !want {
            self.release(data, None);
            self.next = None;
            let due = self.look.is_none_or(|look| Instant::now() >= look);
            if due && warned(data).exists() {
                self.look = Some(Instant::now() + CHECK_EVERY);
                self.warn(data, os::battery());
            }
            return;
        }
        if self.next.is_some_and(|next| Instant::now() < next) {
            return;
        }
        self.next = Some(Instant::now() + CHECK_EVERY);
        let battery = os::battery();
        if let Some(low) = battery.filter(|b| b.low()) {
            self.warn(data, battery);
            self.release(data, Some(low.percent));
            return;
        }
        // A plan switched while held is let go and the new one taken (Windows).
        if self.owned()
            && !dry_run()
            && let Err(e) = os::follow(data)
        {
            eprintln!("brigadierd: can't follow the power plan: {e}");
        }
        // Borrowed from another app that has since let sleep back on: take it over.
        if self.held.as_ref().is_some_and(|h| !h.owned) && sleep_disabled(data) == Some(false) {
            self.held = None;
        }
        if self.held.is_none() {
            self.held = hold(data)
                .inspect_err(|e| eprintln!("brigadierd: can't keep going with the lid closed: {e}"))
                .ok();
        }
        self.warn(data, battery);
    }

    /// Whether this daemon holds it: another app's hold isn't let go when the battery is low.
    fn owned(&self) -> bool {
        self.held.as_ref().is_some_and(|h| h.owned)
    }

    /// Warns once per discharge, while this daemon holds the lid.
    fn warn(&mut self, data: &Path, battery: Option<Battery>) {
        self.battery = battery;
        let Some(battery) = battery else {
            return;
        };
        let file = warned(data);
        if !battery.used || battery.percent > WARN_PERCENT {
            let since = *self.charged.get_or_insert_with(Instant::now);
            if since.elapsed() >= RECHARGED {
                let _ = fs::remove_file(file);
            }
            return;
        }
        self.charged = None;
        if self.owned() && battery.near() && !file.exists() {
            write_note(&file, now_ms(), battery.percent);
        }
    }

    /// What the app shows: whether the lid is held, this discharge's warning at the charge now, only
    /// while it's still true, and the sleep not seen yet.
    pub fn shown(&self, data: &Path) -> Value {
        let mut note = Value::Null;
        if let Some(battery) = self.battery.filter(|b| b.near() && self.owned()) {
            note = read_note(&warned(data));
            if note.is_object() {
                note["percent"] = battery.percent.into();
            }
        }
        json!({"held": self.held.is_some(), "warned": note, "slept": read_note(&slept(data))})
    }

    /// Restores sleep if this daemon disabled it, then sleeps now if the lid is shut and that
    /// sleeps the computer: macOS and Windows look at the lid only when it opens or closes. A failed restore keeps
    /// the hold, its marker and guard, and is tried again after CHECK_EVERY. Let go at a `low`
    /// charge, the sleep it asked for is kept to tell the user.
    fn release(&mut self, data: &Path, low: Option<u32>) {
        // A take that failed part way, or a failed recover, left its marker: still ours to restore.
        if self.held.is_none() && marker(data).exists() {
            self.held = Some(Held {
                owned: true,
                guard: None,
            });
        }
        let Some(held) = &mut self.held else {
            return;
        };
        if held.owned {
            if self.retry.is_some_and(|retry| Instant::now() < retry) {
                return;
            }
            if let Err(e) = held.restore(data) {
                eprintln!("brigadierd: can't restore sleep: {e}");
                self.retry = Some(Instant::now() + CHECK_EVERY);
                return;
            }
            if !dry_run() {
                let slept = slept(data);
                thread::spawn(move || {
                    if let (Some(at), Some(percent)) = (os::sleep_if_lid_closed(), low) {
                        write_note(&slept, at, percent);
                    }
                });
            }
        }
        self.held = None;
        self.retry = None;
    }

    /// The daemon ends: restores sleep if this daemon disabled it, never putting a shut lid to
    /// sleep, as the daemon after it may hold it again. A failed restore leaves the guard to it.
    pub fn shutdown(&mut self, data: &Path) {
        // A bare pid on macOS, named in the record on Windows; another daemon's is left alone.
        let marked: Option<Value> = fs::read(marker(data))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok());
        let ours = match marked {
            Some(m) => m.as_u64().or(m["pid"].as_u64()) == Some(std::process::id().into()),
            None => self.owned(),
        };
        if !ours {
            return;
        }
        let mut held = self.held.take().unwrap_or(Held {
            owned: true,
            guard: None,
        });
        if let Err(e) = held.restore(data) {
            eprintln!("brigadierd: can't restore sleep: {e}");
        }
    }
}

/// Disables sleep, the marker first so that it is undone even after a crash.
fn hold(data: &Path) -> io::Result<Held> {
    // A take that failed part way, or a recover that failed, left its record: put that back first.
    if marker(data).exists() {
        restore(data)?;
    }
    if sleep_disabled(data) == Some(true) {
        return Ok(Held {
            owned: false,
            guard: None,
        });
    }
    Ok(Held {
        owned: true,
        guard: os::take(data)?,
    })
}
