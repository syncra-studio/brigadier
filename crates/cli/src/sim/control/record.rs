//! Device screenshots' Desktop naming and screen recordings (iOS `simctl recordVideo` and Android
//! `screenrecord`, with `emu screenrecord` fallback for older Android images). Each is made out of
//! sight (`part`) and shows in its folder only once, whole (`place`), as Apple's Simulator does.

use super::super::{android, lock, simctl};
use brigadier_frames::procs;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, ErrorKind};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, mpsc};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const ON_DEVICE: &str = "/sdcard/.brigadier-rec";

struct Active {
    child: Option<Child>,
    /// Where it's written while it runs (`part`).
    file: PathBuf,
    /// The device's name, for the Desktop name, or the agent's own file it's moved to.
    name: String,
    into: Option<PathBuf>,
    started: SystemTime,
    /// Android adb serial (both on-device and `emu screenrecord` fallback).
    serial: Option<String>,
    /// Android on-device recording path, if using guest `screenrecord`.
    remote: Option<String>,
}

static RECORDING: Mutex<Option<HashMap<String, Active>>> = Mutex::new(None);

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
        Active {
            child: None,
            file: PathBuf::new(),
            name: String::new(),
            into: None,
            started: SystemTime::now(),
            serial: None,
            remote: None,
        },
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

fn desk() -> PathBuf {
    let dir = std::env::home_dir().unwrap_or_default().join("Desktop");
    let _ = fs::create_dir_all(&dir);
    dir
}

/// A new file to write `udid`'s capture in while it's made: in Brigadier's own folder, on the
/// Desktop's volume, so `place` moves it whole in one step.
pub(super) fn part(udid: &str, ext: &str) -> PathBuf {
    let dir = brigadier_core::data_dir().join("sim-records/parts");
    let _ = fs::create_dir_all(&dir);
    let at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    dir.join(format!("{udid}-{at}.{ext}"))
}

/// Moves finished `part` to the Desktop, named as Device Hub names its captures: "<kind> <device>
/// <dd-MM-yyyy> at <HH.mm.ss>[ <n>].<ext>". A link takes only a free name and shows the whole file
/// at once.
pub(super) fn place(part: &Path, kind: &str, name: &str) -> Result<PathBuf, String> {
    let ext = part.extension().unwrap_or_default().to_string_lossy();
    let stamp = stamp();
    let clean = name.replace(|c: char| !c.is_alphanumeric() && !" .()".contains(c), "-");
    let dir = desk();
    for n in 1u32.. {
        let to = match n {
            1 => dir.join(format!("{kind} {clean} {stamp}.{ext}")),
            n => dir.join(format!("{kind} {clean} {stamp} {n}.{ext}")),
        };
        match fs::hard_link(part, &to) {
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Ok(()) => {}
            // Another volume: copied in hidden, then renamed in.
            Err(_) if !to.exists() => {
                let hidden = dir.join(format!(".{}", to.file_name().unwrap_or_default().display()));
                let moved = fs::copy(part, &hidden).and_then(|_| fs::rename(&hidden, &to));
                if let Err(e) = moved {
                    let _ = fs::remove_file(&hidden);
                    return Err(format!("Couldn't save it to the Desktop: {e}"));
                }
            }
            Err(_) => continue,
        }
        let _ = fs::remove_file(part);
        return Ok(to);
    }
    unreachable!()
}

fn stamp() -> String {
    Command::new("date")
        .arg("+%d-%m-%Y at %H.%M.%S")
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_else(|| {
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |d| d.as_secs())
                .to_string()
        })
}

fn wait_child(child: &mut Child, limit: Duration) {
    let until = Instant::now() + limit;
    while Instant::now() < until {
        if matches!(child.try_wait(), Ok(Some(_)) | Err(_)) {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// Spawns `cmd`, waits up to `timeout` for a line containing `ready` on its piped stream,
/// and keeps draining that stream in the background so the child never blocks on a full pipe.
fn spawn_ready(
    mut cmd: Command,
    ready: &str,
    timeout: Duration,
    read_stdout: bool,
) -> Result<Child, String> {
    if read_stdout {
        cmd.stdout(Stdio::piped()).stderr(Stdio::null());
    } else {
        cmd.stdout(Stdio::null()).stderr(Stdio::piped());
    }
    cmd.stdin(Stdio::null());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Couldn't start recording: {e}"))?;
    let (tx, rx) = mpsc::channel::<String>();
    if read_stdout {
        let pipe = child
            .stdout
            .take()
            .ok_or("Couldn't read recorder output.")?;
        std::thread::spawn(move || {
            for line in BufReader::new(pipe).lines().map_while(Result::ok) {
                let _ = tx.send(line);
            }
        });
    } else {
        let pipe = child
            .stderr
            .take()
            .ok_or("Couldn't read recorder output.")?;
        std::thread::spawn(move || {
            for line in BufReader::new(pipe).lines().map_while(Result::ok) {
                let _ = tx.send(line);
            }
        });
    }
    let deadline = Instant::now() + timeout;
    // The recorder's last line says why it stopped ("A recording is already in progress").
    let mut last = String::new();
    while let Some(left) = deadline.checked_duration_since(Instant::now()) {
        match rx.recv_timeout(left) {
            Ok(line) => {
                if line.contains(ready) {
                    // Keep draining so the writer never blocks on a full pipe.
                    std::thread::spawn(move || while rx.recv().is_ok() {});
                    return Ok(child);
                }
                let trimmed = line.trim().trim_end_matches('.');
                if !trimmed.is_empty() {
                    last = trimmed.to_string();
                }
            }
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    Err(if last.is_empty() {
        "The recorder didn't start in time.".into()
    } else {
        format!("The recording didn't start: {last}.")
    })
}

/// Starts a full-quality `.mp4` recording directly via `xcrun simctl io recordVideo`, for `into`
/// (an agent's, in its session) or the Desktop.
pub(super) fn ios(d: &simctl::Device, into: Option<&str>) -> Result<Value, String> {
    let file = part(&d.udid, "mp4");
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
    lock(&RECORDING).get_or_insert_default().insert(
        d.udid.clone(),
        Active {
            child: Some(child),
            file,
            name: d.name.clone(),
            into: into.map(PathBuf::from),
            started: SystemTime::now(),
            serial: None,
            remote: None,
        },
    );
    keep_note(&d.udid);
    Ok(json!({}))
}

/// Starts a full-resolution `.mp4` via Android `screenrecord`; falls back to `emu screenrecord` `.webm`.
pub(super) fn droid(serial: &str, d: &simctl::Device, into: Option<&str>) -> Result<Value, String> {
    let mut file = part(&d.udid, "mp4");
    let into = into.map(PathBuf::from);
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let remote = format!("{ON_DEVICE}/{name}");
    let quoted = android::quote(&remote);
    let mut cmd = Command::new(android::adb_exe()?);
    cmd.args(["-s", serial, "shell"]).arg(format!(
        "mkdir -p {ON_DEVICE} && exec screenrecord --verbose --time-limit 0 {quoted} 2>&1"
    ));
    match spawn_ready(cmd, "Content area", Duration::from_secs(10), true) {
        Ok(child) => {
            lock(&RECORDING).get_or_insert_default().insert(
                d.udid.clone(),
                Active {
                    child: Some(child),
                    file,
                    name: d.name.clone(),
                    into,
                    started: SystemTime::now(),
                    serial: Some(serial.into()),
                    remote: Some(remote),
                },
            );
            keep_note(&d.udid);
            Ok(json!({}))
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
            lock(&RECORDING).get_or_insert_default().insert(
                d.udid.clone(),
                Active {
                    child: None,
                    file,
                    name: d.name.clone(),
                    into,
                    started: SystemTime::now(),
                    serial: Some(serial.into()),
                    remote: None,
                },
            );
            keep_note(&d.udid);
            Ok(json!({}))
        }
    }
}

fn pull_android(serial: &str, remote: &str, dest: &PathBuf) -> Result<(), String> {
    let q = android::quote(remote);
    // Interrupt only this file's screenrecord cleanly, bounding the wait to 10 s; it fails if it
    // still runs. Found by its pid: `pkill -f` would match this script's own shell, whose line
    // names the file. One line for the device's shell: `shell` would quote it as one word.
    let pid = format!(
        "p=; for x in $(pidof screenrecord); do grep -qF {q} /proc/$x/cmdline 2>/dev/null && p=$x; done"
    );
    let stop_cmd = format!(
        "{pid}; [ -z \"$p\" ] || {{ kill -INT $p; i=0; \
         while [ -d /proc/$p ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i+1)); done; [ ! -d /proc/$p ]; }}"
    );
    let remove = || android::adb(&["-s", serial, "shell", &format!("rm -f {q}")], 10);
    if let Err(e) = android::adb(&["-s", serial, "shell", &stop_cmd], 20) {
        let kill = format!("{pid}; [ -z \"$p\" ] || kill -KILL $p");
        let _ = android::adb(&["-s", serial, "shell", &kill], 10);
        let _ = remove();
        return Err(format!(
            "The recording didn't stop cleanly, so it wasn't saved: {e}"
        ));
    }
    let part = dest.with_extension("mp4.part");
    let pull = android::adb(
        &["-s", serial, "pull", remote, &part.to_string_lossy()],
        120,
    );
    let _ = remove();
    if let Err(e) = pull {
        let _ = fs::remove_file(&part);
        return Err(e);
    }
    if fs::metadata(&part).map_or(0, |m| m.len()) == 0 {
        let _ = fs::remove_file(&part);
        return Err("The recording was empty or lost.".into());
    }
    fs::rename(&part, dest).map_err(|e| {
        let _ = fs::remove_file(&part);
        format!("Couldn't save recording: {e}")
    })
}

/// Stops and finalizes `d`'s active recording, returning its saved path and length in seconds.
pub(super) fn finish(d: &simctl::Device) -> Result<Value, String> {
    wait_starting(&d.udid);
    let active = lock(&RECORDING)
        .get_or_insert_default()
        .remove(&d.udid)
        .ok_or("Nothing is recording on this device.")?;
    let _ = fs::remove_file(note(&d.udid));
    if active.file.as_os_str().is_empty() {
        return Err("Nothing is recording on this device.".into());
    }
    let seconds = active.started.elapsed().map(|s| s.as_secs()).unwrap_or(0);
    finalize(active, d.serial.as_deref(), seconds)
}

fn finalize(mut active: Active, serial: Option<&str>, seconds: u64) -> Result<Value, String> {
    let dev_serial = active.serial.as_deref().or(serial);
    if let (Some(s), Some(remote)) = (dev_serial, active.remote.as_deref()) {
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
    } else if let Some(s) = dev_serial {
        let _ = android::adb(&["-s", s, "emu", "screenrecord", "stop"], 60);
    }
    let path = keep(&active.file, active.into.as_deref(), &active.name)?;
    Ok(json!({"path": path, "seconds": seconds}))
}

/// Moves finished recording `file` to `into`, else the Desktop; an empty one goes.
fn keep(file: &Path, into: Option<&Path>, name: &str) -> Result<PathBuf, String> {
    if fs::metadata(file).map_or(0, |m| m.len()) == 0 {
        let _ = fs::remove_file(file);
        return Err("The recording was empty or lost.".into());
    }
    match into {
        // A webm (the emulator's fallback) keeps its kind.
        Some(to) => {
            let to = to.with_extension(file.extension().unwrap_or_default());
            fs::rename(file, &to).map_err(|e| format!("Couldn't save recording: {e}"))?;
            Ok(to)
        }
        None => place(file, "Screen Recording", name),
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
    let Some(active) = lock(&RECORDING).get_or_insert_default().remove(&udid) else {
        return;
    };
    let _ = fs::remove_file(note(&udid));
    if active.file.as_os_str().is_empty() {
        return;
    }
    let seconds = active.started.elapsed().map(|s| s.as_secs()).unwrap_or(0);
    let _ = finalize(active, None, seconds);
}

/// Where `udid`'s recording is noted while it runs, so a daemon after a crash finishes it whole.
fn note(udid: &str) -> PathBuf {
    brigadier_core::data_dir()
        .join("sim-records/recording")
        .join(udid)
}

fn keep_note(udid: &str) {
    let all = lock(&RECORDING);
    let Some(a) = all.as_ref().and_then(|all| all.get(udid)) else {
        return;
    };
    let pid = a.child.as_ref().map(|c| c.id() as i32);
    let start = pid.and_then(procs::info).map(|p| p.start_us);
    let v = json!({"pid": pid, "start": start, "file": a.file, "name": a.name, "into": a.into,
        "serial": a.serial, "remote": a.remote});
    let at = note(udid);
    let _ = fs::create_dir_all(at.parent().unwrap_or(&at));
    let _ = fs::write(at, v.to_string());
}

/// At the daemon's start: each recording one before it left running is ended as its stop ends
/// one, so its file is whole, and an empty one goes.
pub(in crate::sim) fn finish_left() {
    let dir = note("");
    for e in fs::read_dir(&dir).into_iter().flatten().flatten() {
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
            (Some(s), Some(r), _) => drop(pull_android(s, r, &file)),
            (Some(s), None, _) => drop(android::adb(&["-s", s, "emu", "screenrecord", "stop"], 60)),
            (None, _, Some(p)) => {
                // SIGINT, as `finalize`, so simctl writes the mp4's index.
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
        let _ = keep(&file, into, v["name"].as_str().unwrap_or_default());
    }
}
