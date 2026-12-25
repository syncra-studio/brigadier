//! Device screenshots' Desktop naming and screen recordings (iOS `simctl recordVideo` and Android
//! `screenrecord`, with `emu screenrecord` fallback for older Android images). Each is made out of
//! sight (`part`) and shows in its folder only once, whole (`place`), as Apple's Simulator does.
//! The owner's are written by the helper from its live frames at once where it can (`live`).

mod folder;
mod run;

use super::super::{android, droid, helper, lock, simctl};
use brigadier_frames::procs;
pub(in crate::sim) use folder::screenshot;
use folder::{cache, folder, moved, place};
use run::{pull_android, spawn_ready, wait_child};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const ON_DEVICE: &str = "/sdcard/.brigadier-rec";

struct Active {
    child: Option<Child>,
    /// Where it's written while it runs (`part`).
    file: PathBuf,
    /// The device's name, for the Desktop name, or the agent's own file it's moved to.
    name: String,
    into: Option<PathBuf>,
    /// The owner's folder for it, with no `into` (folder.rs).
    dir: PathBuf,
    /// The helper writing it, and its device there (`live`): stopped through it.
    helper: Option<(PathBuf, Value)>,
    started: SystemTime,
    /// Android adb serial (both on-device and `emu screenrecord` fallback).
    serial: Option<String>,
    /// Android on-device recording path, if using guest `screenrecord`.
    remote: Option<String>,
    /// Where it's noted while it runs (`note`).
    note: PathBuf,
    /// The agent's session that started it, and that session's turn then; None: the owner's own.
    by: Option<(String, Option<String>)>,
}

impl Active {
    /// One starting now, for `req`'s `into` and `by` (and its `turn`).
    fn of(note: PathBuf, dir: PathBuf, name: &str, req: &Value) -> Active {
        let by = (req["by"].as_str()).map(|s| (s.into(), req["turn"].as_str().map(String::from)));
        let (child, file, serial, remote) = (None, PathBuf::new(), None, None);
        let (name, started) = (name.into(), SystemTime::now());
        let into = req["into"].as_str().map(PathBuf::from);
        Active {
            child,
            file,
            name,
            into,
            dir,
            helper: None,
            started,
            serial,
            remote,
            note,
            by,
        }
    }
}

/// Every recording running, by device: the one record of who started each, which every way of
/// stopping one clears.
static RECORDING: Mutex<Option<HashMap<String, Active>>> = Mutex::new(None);
/// By session (an agent's) and by device, the recordings taken out of `RECORDING` and not yet saved.
static SAVING: Mutex<Option<HashMap<String, usize>>> = Mutex::new(None);
static SAVED: Condvar = Condvar::new();

/// A recording taken out of the record to be finished (`save`); one an agent started counts as
/// being saved till it's dropped, so `saved` waits for it. Its device's views hear it ended then.
pub(in crate::sim) struct Taken(Active, String);

/// `udid`'s recording out of `all`, its note gone.
fn take(all: &mut HashMap<String, Active>, udid: &str) -> Option<Taken> {
    let a = all.remove(udid)?;
    let _ = fs::remove_file(&a.note);
    let taken = Taken(a, udid.into());
    let mut all = lock(&SAVING);
    for key in taken.keys() {
        *all.get_or_insert_default().entry(key).or_default() += 1;
    }
    Some(taken)
}

impl Taken {
    fn keys(&self) -> impl Iterator<Item = String> {
        let by = self.0.by.as_ref().map(|(s, _)| s.clone());
        by.into_iter().chain([self.1.clone()])
    }
}

impl Drop for Taken {
    fn drop(&mut self) {
        super::super::live::tell_state(&self.1);
        let mut all = lock(&SAVING);
        let all = all.get_or_insert_default();
        for key in self.keys() {
            if all.get_mut(&key).is_some_and(|n| {
                *n -= 1;
                *n == 0
            }) {
                all.remove(&key);
            }
        }
        SAVED.notify_all();
    }
}

/// Session `me`'s recordings `which` picks (by device and the turn it started them in), out of the
/// record at once, each to be finished with `save`.
pub(in crate::sim) fn end_by(me: &str, which: impl Fn(&str, Option<&str>) -> bool) -> Vec<Taken> {
    let mut all = lock(&RECORDING);
    let all = all.get_or_insert_default();
    let mine: Vec<String> = (all.iter())
        .filter(|(u, a)| (a.by.as_ref()).is_some_and(|(s, t)| s == me && which(u, t.as_deref())))
        .map(|(u, _)| u.clone())
        .collect();
    mine.iter().filter_map(|u| take(all, u)).collect()
}

/// Whether a recording of `udid` starts, runs or is being saved: its device stays up till it's whole.
pub(in crate::sim) fn under_way(udid: &str) -> bool {
    (lock(&RECORDING).as_ref()).is_some_and(|all| all.contains_key(udid))
        || (lock(&SAVING).as_ref()).is_some_and(|all| all.contains_key(udid))
}

/// Waits, up to 3 minutes, till every recording session `me` started that's being finished is saved.
pub(in crate::sim) fn saved(me: &str) {
    let until = Instant::now() + Duration::from_secs(180);
    let mut all = lock(&SAVING);
    while all.as_ref().is_some_and(|a| a.contains_key(me)) {
        let Some(left) = until.checked_duration_since(Instant::now()) else {
            return;
        };
        all = SAVED
            .wait_timeout(all, left)
            .unwrap_or_else(|e| e.into_inner())
            .0;
    }
}

/// When the active recording started (ms since epoch), ignoring in-flight startup placeholders.
pub(in crate::sim) fn recording(udid: &str) -> Option<u64> {
    let all = lock(&RECORDING);
    let active = all.as_ref()?.get(udid)?;
    if active.file.as_os_str().is_empty() {
        return None;
    }
    Some(active.started.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64)
}

pub(super) fn start_slot(udid: &str) -> Result<(), String> {
    let mut all = lock(&RECORDING);
    let all = all.get_or_insert_default();
    if all.contains_key(udid) {
        return Err("This device is already recording.".into());
    }
    all.insert(
        udid.into(),
        Active::of(PathBuf::new(), PathBuf::new(), "", &Value::Null),
    );
    Ok(())
}

pub(super) fn clear_slot(udid: &str) {
    lock(&RECORDING).get_or_insert_default().remove(udid);
}

/// Waits up to 20 s if a recording on `udid` is still in its startup handshake.
pub(super) fn wait_starting(udid: &str) {
    let starting = || {
        lock(&RECORDING)
            .as_ref()?
            .get(udid)
            .map(|r| r.file.as_os_str().is_empty())
    };
    for _ in 0..200 {
        if starting() != Some(true) {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// A new file to write `udid`'s capture in while it's made: in Brigadier's own folder, on the
/// Desktop's volume, so `place` moves it whole in one step.
pub(super) fn part(data: &Path, udid: &str, ext: &str) -> PathBuf {
    let dir = parts(data);
    let _ = fs::create_dir_all(&dir);
    let at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    dir.join(format!("{udid}-{at}.{ext}"))
}

/// Starts an `.mp4` from the helper's own live frames: at once, with no process to start. None
/// where it can't (an old helper, or no hardware encoder), for simctl's or adb's.
fn live(data: &Path, d: &simctl::Device, req: &Value, target: Value) -> Option<Value> {
    let file = part(data, &d.udid, "mp4");
    let mut call = target.clone();
    (call["op"], call["value"]) = ("record".into(), true.into());
    call["path"] = file.to_string_lossy().into();
    helper::call(data, &|| true, call, Duration::from_secs(10)).ok()?;
    let a = Active::of(note(data, &d.udid), folder(data, req), &d.name, req);
    let (serial, helper) = (d.serial.clone(), Some((data.into(), target)));
    Some(begin(
        &d.udid,
        Active {
            file,
            serial,
            helper,
            ..a
        },
    ))
}

/// Starts a full-quality `.mp4` recording, by the helper else `xcrun simctl io recordVideo`, for
/// `into` (an agent's, in its session) or the owner's folder.
pub(super) fn ios(data: &Path, d: &simctl::Device, req: &Value) -> Result<Value, String> {
    if let Some(done) = live(data, d, req, json!({"udid": d.udid})) {
        return Ok(done);
    }
    let file = part(data, &d.udid, "mp4");
    let mut cmd = Command::new("/usr/bin/xcrun");
    cmd.args([
        "simctl",
        "io",
        &d.udid,
        "recordVideo",
        "--codec=h264",
        "--force",
    ])
    .arg(&file);
    let child = spawn_ready(cmd, "Recording started", Duration::from_secs(20), false)?;
    let a = Active::of(note(data, &d.udid), folder(data, req), &d.name, req);
    Ok(begin(
        &d.udid,
        Active {
            child: Some(child),
            file,
            ..a
        },
    ))
}

/// Starts a full-resolution `.mp4` by the helper, else Android `screenrecord`, else `emu
/// screenrecord` `.webm`.
pub(super) fn droid(
    data: &Path,
    serial: &str,
    d: &simctl::Device,
    req: &Value,
) -> Result<Value, String> {
    if let Some(done) = droid::target(data, d)
        .ok()
        .and_then(|t| live(data, d, req, t))
    {
        return Ok(done);
    }
    let mut file = part(data, &d.udid, "mp4");
    let a = Active::of(note(data, &d.udid), folder(data, req), &d.name, req);
    let serial_of = Some(serial.to_string());
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let remote = format!("{ON_DEVICE}/{name}");
    let quoted = android::quote(&remote);
    let mut cmd = Command::new(android::adb_exe()?);
    cmd.args(["-s", serial, "shell"]).arg(format!(
        "mkdir -p {ON_DEVICE} && exec screenrecord --verbose --time-limit 0 {quoted} 2>&1"
    ));
    match spawn_ready(cmd, "Content area", Duration::from_secs(10), true) {
        Ok(child) => {
            let (child, remote) = (Some(child), Some(remote));
            Ok(begin(
                &d.udid,
                Active {
                    child,
                    file,
                    serial: serial_of,
                    remote,
                    ..a
                },
            ))
        }
        Err(_) => {
            file.set_extension("webm");
            let quoted_host = format!("\"{}\"", file.to_string_lossy());
            let out = android::adb(
                &[
                    "-s",
                    serial,
                    "emu",
                    "screenrecord",
                    "start",
                    "--time-limit",
                    "14400",
                    "--fps",
                    "60",
                    "--bit-rate",
                    "20000000",
                    &quoted_host,
                ],
                30,
            )?;
            if let Some(ko) = out.lines().find(|l| l.starts_with("KO")) {
                return Err(format!("The emulator didn't record: {ko}"));
            }
            Ok(begin(
                &d.udid,
                Active {
                    file,
                    serial: serial_of,
                    ..a
                },
            ))
        }
    }
}

/// `a`, recording on `udid` now, in the record and noted.
fn begin(udid: &str, a: Active) -> Value {
    lock(&RECORDING)
        .get_or_insert_default()
        .insert(udid.into(), a);
    keep_note(udid);
    super::super::live::tell_state(udid);
    json!({})
}

/// Stops and finalizes `d`'s active recording, returning its saved path and length in seconds.
pub(super) fn finish(d: &simctl::Device) -> Result<Value, String> {
    wait_starting(&d.udid);
    let t = take(lock(&RECORDING).get_or_insert_default(), &d.udid);
    save(
        t.ok_or("Nothing is recording on this device.")?,
        d.serial.as_deref(),
    )
}

/// Stops and saves taken recording `t` (`serial`: its device's, if Android), with its path and
/// length in seconds.
pub(in crate::sim) fn save(mut t: Taken, serial: Option<&str>) -> Result<Value, String> {
    let active = &mut t.0;
    if active.file.as_os_str().is_empty() {
        return Err("Nothing is recording on this device.".into());
    }
    let seconds = active.started.elapsed().map(|s| s.as_secs()).unwrap_or(0);
    let dev_serial = active.serial.clone().or(serial.map(String::from));
    if let Some((data, mut stop)) = active.helper.take() {
        (stop["op"], stop["value"]) = ("record".into(), false.into());
        helper::call(&data, &|| true, stop, Duration::from_secs(40))?;
    } else if let (Some(s), Some(remote)) = (&dev_serial, active.remote.as_deref()) {
        let pulled = pull_android(s, remote, &active.file);
        if let Some(mut child) = active.child.take() {
            wait_child(&mut child, Duration::from_secs(5));
        }
        pulled?;
    } else if let Some(mut child) = active.child.take() {
        // Direct SIGINT so simctl writes the mp4 moov atom and exits cleanly.
        let _ = Command::new("/bin/kill")
            .args(["-INT", &child.id().to_string()])
            .status();
        wait_child(&mut child, Duration::from_secs(15));
    } else if let Some(s) = &dev_serial {
        let _ = android::adb(&["-s", s, "emu", "screenrecord", "stop"], 60);
    }
    let path = keep(
        &active.file,
        active.into.as_deref(),
        &active.name,
        &active.dir,
    )?;
    Ok(json!({"path": path, "seconds": seconds}))
}

/// Moves finished recording `file` to `into`, else `dir`; an empty one goes.
fn keep(file: &Path, into: Option<&Path>, name: &str, dir: &Path) -> Result<PathBuf, String> {
    if fs::metadata(file).map_or(0, |m| m.len()) == 0 {
        let _ = fs::remove_file(file);
        return Err("The recording was empty or lost.".into());
    }
    match into {
        // A webm (the emulator's fallback) keeps its kind.
        Some(to) => {
            let to = to.with_extension(file.extension().unwrap_or_default());
            moved(file, &to).map_err(|e| format!("Couldn't save recording: {e}"))?;
            Ok(to)
        }
        None => place(file, "Screen Recording", name, dir),
    }
}

/// Finalizes any active recording before a device shuts down (by UDID or Android adb serial).
pub(crate) fn stop_for_shutdown(udid_or_serial: &str) {
    let key = {
        let all = lock(&RECORDING);
        all.as_ref().and_then(|map| {
            if map.contains_key(udid_or_serial) {
                Some(udid_or_serial.to_string())
            } else {
                map.iter().find_map(|(k, v)| {
                    (v.serial.as_deref() == Some(udid_or_serial)).then(|| k.clone())
                })
            }
        })
    };
    let Some(udid) = key else { return };
    wait_starting(&udid);
    let t = take(lock(&RECORDING).get_or_insert_default(), &udid);
    if let Some(t) = t {
        let _ = save(t, None);
    }
}

/// Where `udid`'s recording is noted while it runs, so a daemon after a crash finishes it whole.
fn note(data: &Path, udid: &str) -> PathBuf {
    data.join("sim-records/recording").join(udid)
}

/// Where captures are made (`part`).
fn parts(data: &Path) -> PathBuf {
    data.join("sim-records/parts")
}

fn keep_note(udid: &str) {
    let all = lock(&RECORDING);
    let Some(a) = all.as_ref().and_then(|all| all.get(udid)) else {
        return;
    };
    let pid = a.child.as_ref().map(|c| c.id() as i32);
    let start = pid.and_then(procs::info).map(|p| p.start_us);
    let v = json!({"pid": pid, "start": start, "file": a.file, "name": a.name, "into": a.into,
        "serial": a.serial, "remote": a.remote, "dir": a.dir, "helper": a.helper.is_some()});
    let _ = fs::create_dir_all(a.note.parent().unwrap_or(&a.note));
    let _ = fs::write(&a.note, v.to_string());
}

/// At the daemon's start: each recording one before it left running is ended as its stop ends
/// one, so its file is whole, and an empty one goes; then every capture a crash left half made.
pub(in crate::sim) fn finish_left(data: &Path) {
    for e in fs::read_dir(note(data, "")).into_iter().flatten().flatten() {
        // Read and taken holding the lock: one this daemon started meanwhile is left alone.
        let all = lock(&RECORDING);
        if (all.as_ref()).is_some_and(|a| a.contains_key(&*e.file_name().to_string_lossy())) {
            continue;
        }
        let v: Value = (fs::read(e.path()).ok())
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let _ = fs::remove_file(e.path());
        drop(all);
        let file = PathBuf::from(v["file"].as_str().unwrap_or_default());
        let (serial, remote) = (v["serial"].as_str(), v["remote"].as_str());
        let live = (v["pid"].as_i64().zip(v["start"].as_u64()))
            .and_then(|(pid, start)| procs::same(pid as i32, start));
        match (serial, remote, live) {
            // The helper finished it as the daemon left (its pipe closed).
            _ if v["helper"] == true => {}
            (Some(s), Some(r), _) => drop(pull_android(s, r, &file)),
            (Some(s), None, _) => drop(android::adb(&["-s", s, "emu", "screenrecord", "stop"], 60)),
            (None, _, Some(p)) => {
                // SIGINT, as `save`, so simctl writes the mp4's index.
                let _ = Command::new("/bin/kill")
                    .args(["-INT", &p.pid.to_string()])
                    .status();
                let until = Instant::now() + Duration::from_secs(15);
                while procs::same(p.pid, p.start_us).is_some() && Instant::now() < until {
                    std::thread::sleep(Duration::from_millis(100));
                }
            }
            _ => {}
        }
        let into = v["into"].as_str().map(Path::new);
        let dir = v["dir"].as_str().filter(|d| !d.is_empty());
        let dir = dir.map_or_else(|| cache(data), PathBuf::from);
        let _ = keep(&file, into, v["name"].as_str().unwrap_or_default(), &dir);
    }
    // Only parts older than this daemon: it serves captures while this runs, and theirs are newer.
    let Some(me) = procs::info(std::process::id() as i32) else {
        return;
    };
    let born = UNIX_EPOCH + Duration::from_micros(procs::wall_us(me.start_us));
    for e in fs::read_dir(parts(data)).into_iter().flatten().flatten() {
        if e.metadata()
            .and_then(|m| m.modified())
            .is_ok_and(|t| t < born)
        {
            let _ = fs::remove_file(e.path());
        }
    }
}
