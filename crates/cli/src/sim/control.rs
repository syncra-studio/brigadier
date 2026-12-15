//! A device card's Edit, Device and View menus and its pill (simulator.md "Controls", D51): one op per
//! control, on iOS through simctl or the helper's private calls, on Android through adb and the
//! emulator's gRPC. A control a platform hasn't answers so (D53). Screenshots and recordings go to
//! the Desktop, as Claude Code's do.

use super::create::Booting;
pub use super::create::{create, delete};
mod ios;
mod reads;
mod route;
mod set;
mod state;
use super::{android, droid, emulator, helper, lock, simctl, verbs};
pub(super) use route::{place, stop as stop_route};
use serde_json::{Value, json};
pub(super) use set::set;
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, mpsc};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Each device's recording under way: its recorder (none where the emulator itself records), its file
/// and when it started, so every view shows its running time and the stop says its length (D131).
/// The file is empty while the recorder starts.
type Recording = (Option<Child>, PathBuf, SystemTime);
static RECORDING: Mutex<Option<HashMap<String, Recording>>> = Mutex::new(None);
/// Android's three animation scales before Slow animations, put back when it's turned off.
/// Screenshots one at a time, so two at once can't both take the same free name on the Desktop.
static SHOTS: Mutex<()> = Mutex::new(());
static SCALES: Mutex<Option<HashMap<String, Vec<String>>>> = Mutex::new(None);
const SCALE_KEYS: [&str; 3] = [
    "window_animation_scale",
    "transition_animation_scale",
    "animator_duration_scale",
];

/// When the recording under way on the device started, in ms since 1970, whichever view started it.
pub(super) fn recording(udid: &str) -> Option<u64> {
    let all = lock(&RECORDING);
    let (_, _, at) = (all.as_ref()?.get(udid)).filter(|r| !r.1.as_os_str().is_empty())?;
    Some(at.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64)
}

/// How long it has recorded, read as Stop is asked for: finishing the file can take seconds more.
fn length(at: SystemTime) -> u64 {
    at.elapsed().map(|d| d.as_secs()).unwrap_or(0)
}

/// `{"op": "sim_control", "device", "control", "value"?, "path"?, "text"?}`; `control: "set"` with
/// `what` and its `value` words.
pub fn control(data: &Path, req: &Value) -> Value {
    if let Some(done) = super::tools::quick(data, req) {
        return done;
    }
    let id = req["device"].as_str().unwrap_or("");
    let found = verbs::devices().map(|all| all.into_iter().find(|d| d.udid == id));
    let d = match found {
        Ok(Some(d)) => d,
        Ok(None) => return json!({"ok": false, "error": format!("No device {id}.")}),
        Err(e) => return json!({"ok": false, "error": e}),
    };
    let what = req["control"].as_str().unwrap_or("");
    if !d.booted {
        if what == "shutdown" {
            return json!({"ok": true});
        }
        // It went off while recording: what was recorded is saved, or said to be lost.
        if what == "record" && req["value"] == false {
            return match finish(&d) {
                Ok(v) => v,
                Err(e) => json!({"ok": false, "error": e}),
            };
        }
        return json!({"ok": false, "error": format!("{} isn't running.", d.name)});
    }
    if let Some(done) = super::tools::control(data, &d, what, req) {
        return done;
    }
    let start = what == "record" && req["value"] == true;
    if start {
        // Taken under one lock, so two views starting at once start one recorder; it's replaced as it starts.
        let mut all = lock(&RECORDING);
        let all = all.get_or_insert_default();
        if all.contains_key(&d.udid) {
            return json!({"ok": false, "error": "This device is already recording."});
        }
        all.insert(d.udid.clone(), (None, PathBuf::new(), SystemTime::now()));
    }
    // A Stop pressed while the recorder still starts waits for it (up to 30 s), so it isn't lost.
    let starting = || (lock(&RECORDING).as_ref()?.get(&d.udid)).map(|r| r.1.as_os_str().is_empty());
    for _ in 0..300 {
        if what != "record" || start || starting() != Some(true) {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _one = (what == "screenshot").then(|| lock(&SHOTS));
    // Every device condition, the agents' `sim set` too: `what` and its words (set.rs).
    let mut words: Vec<String> = match &req["value"] {
        Value::Array(v) => v
            .iter()
            .filter_map(|w| w.as_str().map(String::from))
            .collect(),
        Value::String(w) => vec![w.clone()],
        _ => vec![],
    };
    // The menu's Trim memory (an empty app): the app in front as it's sent, as Permissions' is.
    if req["what"] == "trim-memory" && words.first().is_some_and(|w| w.is_empty()) {
        match super::tools::front_app(data, &d) {
            Ok(app) => words[0] = app,
            Err(e) => return json!({"ok": false, "error": e}),
        }
    }
    let mut args = vec![req["what"].as_str().unwrap_or("")];
    args.extend(words.iter().map(String::as_str));
    let done = match &d.serial {
        _ if what == "set" => set(data, &|| true, &d, &args).map(|text| json!({"text": text})),
        _ if what == "conditions" => Ok(json!({"names": conditions(&d)})),
        _ if what == "toggles" => Ok(json!({"state": state::state(&d)})),
        // The menu's Volume rows: adb's key event changes the level, as `sim key` does (the live
        // view's button through the emulator's gRPC only shows the volume panel), and reads it back
        // as `sim key` does. The owner's press: an agent holding the device pauses, as at the view.
        Some(serial) if d.android() && what == "button" => {
            super::live::owner_pressed(&d.udid);
            // An agent's two fingers running in the helper lift at their next step (input.rs).
            if let Ok(mut take) = droid::target(&d) {
                take["op"] = "take".into();
                let _ = helper::post(take);
            }
            let name = req["name"].as_str().unwrap_or("");
            let send = |v: Value| android::input(serial, &v);
            (super::act::read_back(data, &|| true, &d, name, &send))
                .unwrap_or_else(|| Err(format!("Not sent: no {name} row.")))
                .map(|text| json!({"text": text}))
        }
        Some(serial) if d.android() => droid(data, serial, &d, what, req),
        _ => ios(data, &d, what, req),
    };
    if start && done.is_err() {
        lock(&RECORDING).get_or_insert_default().remove(&d.udid);
    }
    if what == "shutdown" && done.is_ok() {
        super::records::unbooted(data, &d.udid);
        super::holder::clear_device(&d.udid);
    }
    match done {
        Ok(mut v) => {
            v["ok"] = true.into();
            v
        }
        Err(e) => json!({"ok": false, "error": e}),
    }
}

/// The menus' Conditions: the `set` names this device has, posture only where its AVD has a hinge.
fn conditions(d: &simctl::Device) -> Vec<&'static str> {
    if !d.android() {
        return set::IOS.to_vec();
    }
    let config = android::avd_home().and_then(|home| {
        let registered = std::fs::read_to_string(home.join(format!("{}.ini", d.udid)));
        let dir = android::avd_dir(&home, &d.udid, &registered.unwrap_or_default());
        std::fs::read_to_string(dir.join("config.ini")).ok()
    });
    let folds = config.and_then(|c| android::ini(&c, "hw.sensor.hinge")) == Some("yes".into());
    (set::ANDROID.into_iter())
        .filter(|n| *n != "posture" || folds)
        .collect()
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
fn finish(d: &simctl::Device) -> Result<Value, String> {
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
pub(super) fn save(serial: &str) -> Result<(), String> {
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
fn desktop(kind: &str, name: &str, ext: &str) -> PathBuf {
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

fn ios(data: &Path, d: &simctl::Device, what: &str, req: &Value) -> Result<Value, String> {
    let udid = d.udid.as_str();
    let ran = |args: &[&str]| simctl::run(args, 30).map(|_| json!({}));
    let private = |op: &str| {
        let call = json!({"op": op, "udid": udid, "value": req["value"]});
        helper::call(data, &|| true, call, Duration::from_secs(10)).map(|_| json!({}))
    };
    match what {
        "appearance" => {
            let mode = match req["value"].as_str() {
                Some("toggle") => match simctl::run(&["ui", udid, "appearance"], 30)?.trim() {
                    "dark" => "light",
                    _ => "dark",
                },
                Some(m @ ("light" | "dark")) => m,
                _ => return Err("Light, dark or toggle.".into()),
            };
            ran(&["ui", udid, "appearance", mode])
        }
        "hardwareKeyboard" | "softwareKeyboard" | "slowAnimations" => private(what),
        "addMedia" => ran(&["addmedia", udid, req["path"].as_str().unwrap_or("")]),
        "statusBar" => match req["value"].as_str() {
            Some("941") => ran(&["status_bar", udid, "override", "--time", "9:41"]),
            Some("full") => ran(&[
                "status_bar",
                udid,
                "override",
                "--time",
                "9:41",
                "--dataNetwork",
                "wifi",
                "--wifiMode",
                "active",
                "--wifiBars",
                "3",
                "--cellularMode",
                "active",
                "--cellularBars",
                "4",
                "--batteryState",
                "charged",
                "--batteryLevel",
                "100",
            ]),
            _ => ran(&["status_bar", udid, "clear"]),
        },
        "clipboard" => Ok(json!({"text": simctl::run(&["pbpaste", udid], 30)?})),
        "setClipboard" => {
            let mut c = Command::new("/usr/bin/xcrun");
            c.args(["simctl", "pbcopy", udid]).stdin(Stdio::piped());
            let mut child = c.spawn().map_err(|e| format!("Couldn't run simctl: {e}"))?;
            use std::io::Write;
            let text = req["text"].as_str().unwrap_or("");
            let _ = child.stdin.take().map(|mut s| s.write_all(text.as_bytes()));
            match child.wait() {
                Ok(s) if s.success() => Ok(json!({})),
                _ => Err("simctl pbcopy failed.".into()),
            }
        }
        "screenshot" => {
            let file = desktop("Screenshot", &d.name, "png");
            ran(&["io", udid, "screenshot", &file.to_string_lossy()])?;
            Ok(json!({"path": file}))
        }
        "record" if req["value"] == true => {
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
        "record" => finish(d),
        "shutdown" => simctl::shutdown(udid).map(|_| json!({})),
        other => Err(format!("{other} isn't on iOS.")),
    }
}

fn droid(
    data: &Path,
    serial: &str,
    d: &simctl::Device,
    what: &str,
    req: &Value,
) -> Result<Value, String> {
    let avd = d.udid.as_str();
    let sh = |args: &[&str]| android::shell(serial, args, 30).map(|_| json!({}));
    let demo = |args: &[&str]| {
        let mut all = vec!["am", "broadcast", "-a", "com.android.systemui.demo"];
        all.extend_from_slice(args);
        android::shell(serial, &all, 30).map(drop)
    };
    let grpc = |op: &str| {
        let mut call = droid::target(d)?;
        call["op"] = op.into();
        call["text"] = req["text"].clone();
        helper::call(data, &|| true, call, Duration::from_secs(10))
    };
    match what {
        "appearance" => {
            let mode = match req["value"].as_str() {
                Some("toggle") => match sh(&["cmd", "uimode", "night"]).is_ok()
                    && android::shell(serial, &["cmd", "uimode", "night"], 30)?.contains("yes")
                {
                    true => "light",
                    false => "dark",
                },
                Some(m) => m,
                None => "dark",
            };
            android::appearance(serial, mode).map(|_| json!({}))
        }
        "showKeyboard" => {
            let on = if req["value"] == true { "1" } else { "0" };
            sh(&[
                "settings",
                "put",
                "secure",
                "show_ime_with_hard_keyboard",
                on,
            ])
        }
        "slowAnimations" => {
            if req["value"] == true {
                let was: Vec<String> = (SCALE_KEYS.iter())
                    .map(|k| android::shell(serial, &["settings", "get", "global", k], 30))
                    .map(|r| r.map(|v| v.trim().to_string()).unwrap_or_default())
                    .collect();
                lock(&SCALES)
                    .get_or_insert_default()
                    .entry(avd.into())
                    .or_insert(was);
                for k in SCALE_KEYS {
                    sh(&["settings", "put", "global", k, "10"])?;
                }
            } else {
                let was = lock(&SCALES).get_or_insert_default().remove(avd);
                for (at, k) in SCALE_KEYS.iter().enumerate() {
                    // "null" is never set: the system's own 1 then.
                    let v = was
                        .as_ref()
                        .map(|w| w[at].as_str())
                        .filter(|v| !v.is_empty() && *v != "null");
                    sh(&["settings", "put", "global", k, v.unwrap_or("1")])?;
                }
            }
            Ok(json!({}))
        }
        "addMedia" => {
            let path = req["path"].as_str().unwrap_or("");
            let name = Path::new(path)
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or("No file given.")?;
            let ext = Path::new(path)
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            let media = [
                "jpg", "jpeg", "png", "gif", "heic", "webp", "mp4", "mov", "3gp", "webm", "mkv",
            ]
            .contains(&ext.as_str());
            let to = format!("/sdcard/{}/{name}", if media { "DCIM" } else { "Download" });
            android::adb(&["-s", serial, "push", path, &to], 120)?;
            sh(&[
                "am",
                "broadcast",
                "-a",
                "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
                "-d",
                &format!("file://{to}"),
            ])
        }
        "statusBar" => {
            sh(&["settings", "put", "global", "sysui_demo_allowed", "1"])?;
            match req["value"].as_str() {
                Some(v @ ("941" | "full")) => {
                    demo(&["-e", "command", "enter"])?;
                    demo(&["-e", "command", "clock", "-e", "hhmm", "0941"])?;
                    if v == "full" {
                        // Known gap (D80): Android 37's status bar ignores demo mode's network, so the
                        // signal stays live; the clock and battery take.
                        demo(&[
                            "-e", "command", "network", "-e", "wifi", "show", "-e", "level", "4",
                            "-e", "mobile", "show", "-e", "datatype", "none",
                        ])?;
                        demo(&[
                            "-e", "command", "battery", "-e", "level", "100", "-e", "plugged",
                            "false",
                        ])?;
                        demo(&["-e", "command", "notifications", "-e", "visible", "false"])?;
                    }
                }
                _ => demo(&["-e", "command", "exit"])?,
            }
            Ok(json!({}))
        }
        "clipboard" => grpc("clipboard").map(|v| json!({"text": v["text"]})),
        "setClipboard" => grpc("setClipboard").map(|_| json!({})),
        "screenshot" => {
            let file = desktop("Screenshot", &d.name, "png");
            android::screenshot(serial, &file.to_string_lossy())?;
            Ok(json!({"path": file}))
        }
        // The device's own recorder, as it opens everywhere: one .mp4 at the screen's full size and rate.
        "record" if req["value"] == true => {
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
                .insert(avd.into(), (child, file, SystemTime::now()));
            Ok(json!({}))
        }
        "record" => finish(d),
        "shutdown" => emulator::shutdown(serial).map(|_| json!({})),
        other => Err(format!("{other} isn't on Android.")),
    }
}

/// Boots `device` (optionally attaching its soft lease to `session`), answered once it's up.
pub fn boot(data: &Path, session: &str, device: &str) -> Value {
    let busy = super::holder::one_at_a_time(device);
    let _one = lock(&busy);
    let found = verbs::devices().map(|all| all.into_iter().find(|d| d.udid == device));
    let d = match found {
        Ok(Some(d)) => d,
        Ok(None) => return json!({"ok": false, "error": format!("No device {device}.")}),
        Err(e) => return json!({"ok": false, "error": e}),
    };
    if !session.is_empty() {
        super::holder::try_lease(data, session, device);
    }
    let _booting = Booting::start(device);
    // Booted here or adopted already up: tracked till no live session uses it.
    super::records::adopt(data, session, &d.udid);
    // The helper can stream once bootstatus finishes. Agent commands settle before they run.
    let done = match d.android() {
        true if !d.booted => emulator::boot(data, &d.udid).map(drop),
        true => Ok(()),
        false => simctl::up(&d.udid),
    };
    match done {
        Ok(()) => json!({"ok": true}),
        Err(e) => json!({"ok": false, "error": e.reason, "timedOut": e.timed_out}),
    }
}
