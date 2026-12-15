//! A device's recordings: the recorder under way on each, and their files on the Desktop, named as
//! its screenshots are. iOS through simctl, Android through its own screenrecord.

use crate::sim::{android, lock, simctl};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, mpsc};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Each device's recording under way: its recorder (none where the emulator itself records), its file
/// and when it started, so every view shows its running time and the stop says its length (D131).
/// The file is empty while the recorder starts.
pub(super) type Recording = (Option<Child>, PathBuf, SystemTime);
pub(super) static RECORDING: Mutex<Option<HashMap<String, Recording>>> = Mutex::new(None);

/// When the recording under way on the device started, in ms since 1970, whichever view started it.
pub(in crate::sim) fn recording(udid: &str) -> Option<u64> {
    let all = lock(&RECORDING);
    let (_, _, at) = (all.as_ref()?.get(udid)).filter(|r| !r.1.as_os_str().is_empty())?;
    Some(at.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64)
}

/// How long it has recorded, read as Stop is asked for: finishing the file can take seconds more.
fn length(at: SystemTime) -> u64 {
    at.elapsed().map(|d| d.as_secs()).unwrap_or(0)
}

/// Starts a recorder and waits till it says `began`: what comes before that isn't in its file. Each
/// ends as its stdin closes, so one finishes its file even where the daemon goes first.
fn recorder(mut command: Command, began: &str) -> Result<Child, String> {
    let mut child = (command.stdin(Stdio::piped()).stdout(Stdio::null()))
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Couldn't start recording: {e}"))?;
    let (say, said) = mpsc::channel();
    let words = child.stderr.take();
    // Read to its end, so the recorder never blocks on a full pipe.
    std::thread::spawn(move || {
        for line in
            (words.into_iter()).flat_map(|w| BufReader::new(w).lines().map_while(Result::ok))
        {
            let _ = say.send(line);
        }
    });
    let mut last = "it didn't start in 30 s".to_string();
    while let Ok(line) = said.recv_timeout(Duration::from_secs(30)) {
        if line.contains(began) {
            return Ok(child);
        }
        if !line.trim().is_empty() {
            last = line;
        }
    }
    drop(child.stdin.take());
    std::thread::spawn(move || child.wait());
    Err(format!("Couldn't start recording: {}", last.trim()))
}

/// Ends the device's recording: its file and its length, once the file is whole.
pub(super) fn finish(d: &simctl::Device) -> Result<Value, String> {
    let (child, file, at) = (lock(&RECORDING).get_or_insert_default().remove(&d.udid))
        .ok_or("Nothing is recording on this device.")?;
    let seconds = length(at);
    let mut saved = Ok(());
    if let (Some(serial), true) = (&d.serial, d.android() && d.booted) {
        saved = match child {
            Some(_) => save(serial),
            None => android::adb(&["-s", serial, "emu", "screenrecord", "stop"], 60).map(drop),
        };
    }
    if let Some(mut child) = child {
        drop(child.stdin.take());
        let _ = child.wait();
    }
    if let Some(whole) = std::fs::metadata(&file).ok().filter(|m| m.len() > 0) {
        // One whose device went off first ended as its file was last written.
        let wrote = whole
            .modified()
            .ok()
            .and_then(|t| t.duration_since(at).ok());
        let seconds = wrote.map_or(seconds, |w| seconds.min(w.as_secs()));
        return Ok(json!({"ok": true, "path": file, "seconds": seconds}));
    }
    // simctl makes the file before its first picture.
    let _ = std::fs::remove_file(&file);
    let why = saved.err();
    let why = why.unwrap_or("the device stopped before it was saved.".into());
    Err(format!("The recording of {} was lost: {why}", d.name))
}

/// Where Android's own recorder writes, under the name the file gets on the Desktop.
const ON_DEVICE: &str = "/data/local/tmp/brigadier-recording";

/// Ends what Brigadier records on the Android device and brings it to the Desktop. Asked of the device,
/// not of `RECORDING`, so a shutdown from another process (quit) or a later daemon finds it too.
pub(in crate::sim) fn save(serial: &str) -> Result<(), String> {
    let sh = |line: &str| android::adb(&["-s", serial, "shell", line], 60);
    let list = format!("ls {ON_DEVICE} 2>/dev/null; true");
    if sh(&list)?.trim().is_empty() {
        return Ok(());
    }
    // It adds a picture only as the screen changes; a second recorder coming and going makes it add
    // the last, so a still ending is kept. Only the recorder itself is interrupted, and once: its
    // shell passes one on, and a second one ruins the file.
    let running = format!("pgrep -f '^screenrecord .*{ON_DEVICE}/'");
    sh(&format!(
        "screenrecord --time-limit 1 {ON_DEVICE}.end; kill -INT $({running}); \
         while {running} >/dev/null; do sleep 0.1; done; rm -f {ON_DEVICE}.end"
    ))?;
    for name in sh(&list)?.lines().map(str::trim).filter(|n| !n.is_empty()) {
        let from = format!("{ON_DEVICE}/{name}");
        let to = desk().join(name);
        android::adb(&["-s", serial, "pull", &from, &to.to_string_lossy()], 600)?;
        sh(&format!("rm -f {}", android::quote(&from)))?;
    }
    Ok(())
}

fn desk() -> PathBuf {
    std::env::home_dir().unwrap_or_default().join("Desktop")
}

/// A new file on the Desktop: "<kind> <device> <date time>[ <n>].<ext>", named as Device Hub's.
/// shortcut: home's Desktop folder, and the local time from `date` (seconds since 1970 where there's
/// none, as on Windows); read the known-folder path if someone's Desktop lands elsewhere (OneDrive).
pub(super) fn desktop(kind: &str, name: &str, ext: &str) -> PathBuf {
    let stamp = (Command::new("date")
        .arg("+%Y-%m-%d at %H.%M.%S")
        .output()
        .ok())
    .filter(|o| o.status.success())
    .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
    .unwrap_or_else(|| {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
        now.map_or(0, |d| d.as_secs()).to_string()
    });
    let clean = name.replace(|c: char| !c.is_alphanumeric() && !" .()".contains(c), "-");
    let dir = desk();
    // A second capture in the same second gets " 2", as macOS's own do.
    (1..)
        .map(|n| match n {
            1 => dir.join(format!("{kind} {clean} {stamp}.{ext}")),
            n => dir.join(format!("{kind} {clean} {stamp} {n}.{ext}")),
        })
        .find(|p| !p.exists())
        .unwrap_or_default()
}

pub(super) fn ios(d: &simctl::Device) -> Result<Value, String> {
    let udid = d.udid.as_str();
    let file = desktop("Screen Recording", &d.name, "mp4");
    // simctl finishes the file on an interrupt, as on ⌃C. The shell lets go of stderr, so it
    // closes as simctl ends.
    let mut run = Command::new("/bin/sh");
    run.args([
        "-c",
        "/usr/bin/xcrun simctl io \"$0\" recordVideo --codec=h264 --force \"$1\" & \
         exec 2>&-; read -r _; kill -INT $!; wait $!",
        udid,
    ])
    .arg(&file);
    let child = recorder(run, "Recording started")?;
    lock(&RECORDING)
        .get_or_insert_default()
        .insert(udid.into(), (Some(child), file, SystemTime::now()));
    Ok(json!({}))
}

/// The device's own recorder, as it opens everywhere: one .mp4 at the screen's full size and rate.
pub(super) fn droid(serial: &str, d: &simctl::Device) -> Result<Value, String> {
    let mut file = desktop("Screen Recording", &d.name, "mp4");
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let on = android::quote(&format!("{ON_DEVICE}/{name}"));
    // One a daemon that went left behind is brought over first.
    let _ = save(serial);
    let mut run = Command::new(android::adb_exe()?);
    run.args(["-s", serial, "shell"]).arg(format!(
        "mkdir -p {ON_DEVICE}; screenrecord --verbose --time-limit 0 {on} >&2 & \
         sleep 1; kill -0 $! || exit 1; read -r _; kill -INT $!; wait $!"
    ));
    let child = recorder(run, "Content area").ok();
    if child.is_none() {
        // An older Android's stops at 3 minutes and refuses no limit: the emulator's own then, one
        // .webm on the host, up to 4 hours (emulator 37's console help).
        file.set_extension("webm");
        // In quotes: the console splits its line at spaces, and the name has some.
        let path = format!("\"{}\"", file.to_string_lossy());
        let start = [
            "-s",
            serial,
            "emu",
            "screenrecord",
            "start",
            "--time-limit",
            "14400",
        ];
        let as_good = ["--fps", "60", "--bit-rate", "20M", path.as_str()];
        let out = android::adb(&[&start[..], &as_good].concat(), 30)?;
        // The console answers KO with a zero exit.
        if let Some(ko) = out.lines().find(|l| l.starts_with("KO")) {
            return Err(format!("The emulator didn't record: {ko}"));
        }
    }
    lock(&RECORDING)
        .get_or_insert_default()
        .insert(d.udid.clone(), (child, file, SystemTime::now()));
    Ok(json!({}))
}
