//! A device card's Edit, Device and View menus and its pill (simulator.md "Controls", D51): one op per
//! control, on iOS through simctl or the helper's private calls, on Android through adb and the
//! emulator's gRPC. A control a platform hasn't answers so (D53). The owner's screenshots and
//! recordings go to their chat's folder or a cache (record/folder.rs).

use super::create::Booting;
pub use super::create::{create, delete};
mod ios;
mod reads;
mod record;
mod route;
mod set;
mod state;
use super::{android, droid, emulator, helper, lock, simctl, verbs};
pub(super) use record::{
    end_by, finish_left, recording, save, saved, stop_for_shutdown, under_way,
};
pub(super) use route::{
    ended as routes_ended, place, running as routing, started_by as route_by, stop as stop_route,
};
use serde_json::{Value, json};
pub(super) use set::set;
use std::collections::HashMap;
use std::path::Path;
use std::process::Command;
use std::sync::Mutex;
use std::time::Duration;

/// Android's three animation scales before Slow animations, put back when it's turned off.
static SCALES: Mutex<Option<HashMap<String, Vec<String>>>> = Mutex::new(None);
const SCALE_KEYS: [&str; 3] = [
    "window_animation_scale",
    "transition_animation_scale",
    "animator_duration_scale",
];

/// `{"op": "sim_control", "device", "session"?, "control", "value"?, "path"?, "text"?}`; `control:
/// "set"` with `what` and its `value` words. A panel's `session` that only looks (holder::looking)
/// may read the device, never change or capture it, as its greyed bar says. The user's: what they
/// change is theirs.
pub fn control(data: &Path, req: &Value) -> Value {
    let done = run(data, req);
    let what = req["control"].as_str().unwrap_or("");
    if done["ok"] == true && what != "shutdown" && !READS.contains(&what) {
        super::warm::theirs(data, req["device"].as_str().unwrap_or(""));
    }
    done
}

const READS: [&str; 5] = ["conditions", "toggles", "clipboard", "hit", "shot"];

/// `control`, for an agent's verbs.
pub(super) fn run(data: &Path, req: &Value) -> Value {
    if !READS.contains(&req["control"].as_str().unwrap_or(""))
        && super::holder::looking(
            req["session"].as_str(),
            req["device"].as_str().unwrap_or(""),
        )
        .is_some()
    {
        return json!({"ok": false, "looking": true, "error": super::holder::LOOKING});
    }
    if let Some(done) = super::tools::quick(data, req) {
        return done;
    }
    let id = req["device"].as_str().unwrap_or("");
    let what = req["control"].as_str().unwrap_or("");
    // A capture starts at once, on the device as last listed.
    let known = verbs::cached(id).filter(|_| matches!(what, "screenshot" | "record"));
    let found = match known {
        Some(d) => Ok(Some(d)),
        None => verbs::devices().map(|all| all.into_iter().find(|d| d.udid == id)),
    };
    let d = match found {
        Ok(Some(d)) => d,
        Ok(None) => return json!({"ok": false, "error": format!("No device {id}.")}),
        Err(e) => return json!({"ok": false, "error": e}),
    };
    let start = what == "record" && req["value"] == true;
    if !d.booted {
        if what == "shutdown" {
            stop_for_shutdown(&d.udid);
            // One still starting is up enough to stop.
            let done = match d.booting {
                true if d.android() => emulator::end_starting(&d.udid),
                true => simctl::shutdown(&d.udid),
                false => return json!({"ok": true}),
            };
            if let Err(e) = done {
                return json!({"ok": false, "error": e});
            }
            super::records::unbooted(data, &d.udid);
            super::holder::clear_device(&d.udid);
            return json!({"ok": true});
        }
        // If a device went off while recording, still finalize and clean up its recording slot.
        if what == "record" && !start {
            return match record::finish(&d) {
                Ok(mut v) => {
                    v["ok"] = true.into();
                    v
                }
                Err(e) => json!({"ok": false, "error": e}),
            };
        }
        return json!({"ok": false, "error": format!("{} isn't running.", d.name)});
    }
    if let Some(done) = super::tools::control(data, &d, what, req) {
        return done;
    }
    if start && let Err(e) = record::start_slot(&d.udid) {
        return json!({"ok": false, "error": e});
    }
    if what == "record" && !start {
        record::wait_starting(&d.udid);
    }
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
            if let Ok(mut take) = droid::target(data, &d) {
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
        record::clear_slot(&d.udid);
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
            c.args(["simctl", "pbcopy", udid]);
            let text = req["text"].as_str().unwrap_or("");
            let stop = std::sync::atomic::AtomicBool::new(false);
            match brigadier_core::adapters::setup::run_fed(&mut c, 30, &stop, Some(text)) {
                Ok(o) if o.status.success() => Ok(json!({})),
                _ => Err("The clipboard couldn't be set: try again.".into()),
            }
        }
        "screenshot" => record::screenshot(data, d, req, Ok(json!({"udid": udid})), |part| {
            simctl::run(&["io", udid, "screenshot", "--mask=black", part], 30).map(drop)
        }),
        "record" if req["value"] == true => record::ios(data, d, req),
        "record" => record::finish(d),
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
        let mut call = droid::target(data, d)?;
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
        "screenshot" => record::screenshot(data, d, req, droid::target(data, d), |part| {
            android::screenshot(serial, part)
        }),
        "record" if req["value"] == true => record::droid(data, serial, d, req),
        "record" => record::finish(d),
        "shutdown" => emulator::shutdown(serial).map(|_| json!({})),
        other => Err(format!("{other} isn't on Android.")),
    }
}

/// A simulator this boot started has Face ID or Touch ID enrolled, so passkeys work: once it has
/// settled, as BiometricKit clears what's sent while it starts.
pub(super) fn enroll(data: &Path, d: &simctl::Device) {
    if !d.booted
        && let Err(e) = ios::enroll(data, &d.udid)
    {
        eprintln!("brigadier: {} has no Face ID enrolled: {e}", d.name);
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
    let _booting = (!d.booted).then(|| Booting::start(device));
    // Started here: Brigadier's to shut down. One already up is the owner's and stays up.
    let mine = !d.booted && !d.booting;
    if mine {
        super::records::booted(data, &d.udid);
        super::warm::theirs(data, &d.udid);
    }
    if !session.is_empty() {
        super::records::used(data, session, &d.udid);
    }
    // The helper can stream once bootstatus finishes. Agent commands settle before they run.
    let done = match d.android() {
        true if !d.booted => emulator::boot(data, &|| true, &d.udid).map(drop),
        true => Ok(()),
        false => simctl::up(data, &|| true, &d.udid, mine).inspect(|_| {
            simctl::sync_clipboard(data, &d.udid);
            let (data, d) = (data.to_path_buf(), d.clone());
            std::thread::spawn(move || {
                let _ = simctl::settle(&|| true, &d.udid);
                enroll(&data, &d);
            });
        }),
    };
    if mine {
        super::records::stamp(data, &d.udid);
    }
    match done {
        Ok(()) => json!({"ok": true}),
        Err(e) => {
            // One still coming up past the time limit stays Brigadier's to shut down.
            if mine && !e.timed_out {
                super::records::unbooted(data, &d.udid);
            }
            json!({"ok": false, "error": e.reason, "timedOut": e.timed_out})
        }
    }
}
