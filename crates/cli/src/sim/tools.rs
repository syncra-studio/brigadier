//! The developer tools a device's views have, as Xcode's and Android Studio's do: a file dropped on a
//! view (dropped.rs), an app's permissions (control/permission.rs) and the element under the pointer
//! for Point mode's inspector. Each reaches control.rs's `sim_control` as its own control.

use super::simctl::Device;
use super::{android, helper, layout, verbs};
use serde_json::{Value, json};
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[path = "control/permission.rs"]
mod permission;
pub(super) use permission::permission;

/// The device a hover's `hit` last named, so Point's reads, one after another as the pointer moves, don't each list
/// every simulator and emulator first (200–400 ms, verbs/known.rs): kept for a few seconds.
static LAST: Mutex<Option<(Device, Instant)>> = Mutex::new(None);

/// `hit` and `shot` ahead of control.rs's device list, through the device it last named; None for every other control.
pub(super) fn quick(data: &Path, req: &Value) -> Option<Value> {
    let what = req["control"]
        .as_str()
        .filter(|c| ["hit", "shot"].contains(c))?;
    let id = req["device"].as_str().unwrap_or("");
    let kept = (LAST.lock().ok()?.clone())
        .filter(|(d, at)| d.udid == id && at.elapsed() < Duration::from_secs(5));
    let d = match kept {
        Some((d, _)) => d,
        None => {
            let found = verbs::devices()
                .ok()?
                .into_iter()
                .find(|d| d.udid == id && d.booted)?;
            *LAST.lock().ok()? = Some((found.clone(), Instant::now()));
            found
        }
    };
    control(data, &d, what, req)
}

/// The app in front, for the Device menu's Permissions and Trim memory: never the one Brigadier launched last, which the
/// user may have left.
pub(super) fn front_app(data: &Path, d: &Device) -> Result<String, String> {
    let Some(serial) = d.serial.as_deref().filter(|_| d.android()) else {
        return super::dropped::front(data, d)
            .or_else(|_| ios_asker(data, d).ok_or(()))
            .map_err(|_| {
                "Not sent: no app is in front (the home screen or a system alert is): open the app first.".to_string()
            });
    };
    // `mCurrentFocus=Window{… u0 com.example/.Main}`, and the home screen's own package to leave out.
    let focus = android::shell(serial, &["dumpsys", "window"], 15)?;
    let app = (focus
        .lines()
        .find(|l| l.contains("mCurrentFocus"))
        .unwrap_or(""))
    .split_whitespace()
    .find_map(|w| {
        w.split_once('/')
            .map(|(p, _)| p.trim_start_matches('{').to_string())
    })
    .filter(|p| p.contains('.'));
    let home = android::shell(
        serial,
        &[
            "cmd",
            "package",
            "resolve-activity",
            "--brief",
            "-a",
            "android.intent.action.MAIN",
            "-c",
            "android.intent.category.HOME",
        ],
        15,
    )
    .unwrap_or_default();
    let app = app.map(|p| asker(serial, &p).unwrap_or(p));
    match app {
        Some(p) if !home.lines().any(|l| l.trim().starts_with(&format!("{p}/"))) => Ok(p),
        _ => Err("Not sent: no app is in front (the home screen is): open the app first.".into()),
    }
}

/// The app under a system alert on an iPhone, as an app's own permission prompt is (SpringBoard shows it, so it reads as in
/// front): the one app running (the simulator's own `launchctl list`), or of several the one whose name the alert quotes.
fn ios_asker(data: &Path, d: &Device) -> Option<String> {
    let read = json!({"op": "elements", "udid": d.udid});
    let r = helper::call(data, &|| true, read, std::time::Duration::from_secs(15)).ok()?;
    // A permission prompt: elements read as an alert, or, as iOS 27.2's own prompt reads (it is the front
    // itself, flagged as no alert), buttons whose identifiers name a privacy service, `kTCCService…`.
    let all = r["elements"].as_array().cloned().unwrap_or_default();
    let tcc = |e: &Value| {
        e["id"]
            .as_str()
            .is_some_and(|i| i.starts_with("kTCCService"))
    };
    let flagged = all.iter().any(|e| e["alert"] == true);
    if !flagged && !all.iter().any(tcc) {
        return None;
    }
    let alert: Vec<String> = (all.iter())
        .filter(|e| !flagged || e["alert"] == true)
        .map(|e| {
            format!(
                "{} {}",
                e["label"].as_str().unwrap_or(""),
                e["value"].as_str().unwrap_or("")
            )
        })
        .collect();
    // `PID Status Label`, an app's label `UIKitApplication:<bundle>[…]`; a pid of `-` isn't running.
    let jobs = super::simctl::run(&["spawn", &d.udid, "launchctl", "list"], 15).ok()?;
    let mut apps: Vec<String> = (jobs.lines())
        .filter_map(|l| {
            let f: Vec<&str> = l.split_whitespace().collect();
            let app = f
                .get(2)?
                .strip_prefix("UIKitApplication:")?
                .split('[')
                .next()?;
            (f[0] != "-").then(|| app.to_string())
        })
        .collect();
    apps.sort();
    apps.dedup();
    if let [one] = &apps[..] {
        return Some(one.clone());
    }
    apps.into_iter().find(|b| {
        let info = super::simctl::run(&["appinfo", &d.udid, b], 15).unwrap_or_default();
        let name = (info.lines())
            .find_map(|l| l.trim().strip_prefix("CFBundleDisplayName = "))
            .map(|n| n.trim_end_matches(';').trim_matches('"').to_string())
            .filter(|n| !n.is_empty());
        // As the prompt quotes it, “Night Ask”: a short name like Calendar isn't found inside other words.
        name.is_some_and(|n| alert.iter().any(|t| t.contains(&format!("“{n}”"))))
    })
}

/// The app whose own runtime permission prompt `focus` is, when it's the system's permission controller (whichever
/// package answers REQUEST_PERMISSIONS): that app, which the prompt is over, is the one in front for Permissions.
fn asker(serial: &str, focus: &str) -> Option<String> {
    let resolve = [
        "cmd",
        "package",
        "resolve-activity",
        "--brief",
        "-a",
        "android.content.pm.action.REQUEST_PERMISSIONS",
    ];
    let controller = android::shell(serial, &resolve, 15).ok()?;
    if !controller
        .lines()
        .any(|l| l.trim().starts_with(&format!("{focus}/")))
    {
        return None;
    }
    // The prompt's own activity record, top first, then its `launchedFromPackage=` line.
    let stack = android::shell(serial, &["dumpsys", "activity", "activities"], 15).ok()?;
    let mut lines = stack
        .lines()
        .skip_while(|l| !(l.contains("* Hist") && l.contains(&format!(" {focus}/"))));
    lines
        .find_map(|l| {
            l.split_once("launchedFromPackage=")
                .and_then(|(_, rest)| rest.split_whitespace().next().map(String::from))
        })
        .filter(|p| p.contains('.') && p != focus)
}

/// `drop {path}`, `permission {value: [app, name, grant|revoke|reset]}` (an empty app: the one in front), `hit {x, y}` (0–1 of the
/// screen as it's turned now) and `shot`; None for every other control.
pub(super) fn control(data: &Path, d: &Device, what: &str, req: &Value) -> Option<Value> {
    let done = match what {
        "drop" => super::dropped::dropped(data, d, req["path"].as_str().unwrap_or("")),
        "permission" => {
            let mut words: Vec<String> = (req["value"].as_array().into_iter().flatten())
                .filter_map(|w| w.as_str().map(String::from))
                .collect();
            let front = match words.first().is_some_and(|w| w.is_empty()) {
                true => front_app(data, d).map(|app| words[0] = app),
                false => Ok(()),
            };
            let words: Vec<&str> = words.iter().map(String::as_str).collect();
            front
                .and_then(|()| permission(d, &words))
                .map(|text| json!({"text": text}))
        }
        "hit" => hit(
            data,
            d,
            req["x"].as_f64().unwrap_or(0.0),
            req["y"].as_f64().unwrap_or(0.0),
        ),
        "shot" => shot(d),
        _ => return None,
    };
    Some(match done {
        Ok(mut v) => {
            v["ok"] = true.into();
            v
        }
        Err(e) => json!({"ok": false, "error": e}),
    })
}

/// `{hit, size, element: {role, label, id, frame}, stack}`, the frame in the screen's own units as `size` is;
/// `stack` is every element under the point, smallest first, `element` the first of it.
fn hit(data: &Path, d: &Device, x: f64, y: f64) -> Result<Value, String> {
    match &d.serial {
        Some(serial) if d.android() => layout::hit(data, serial, x, y),
        _ => {
            let call = json!({"op": "hit", "udid": d.udid, "x": x, "y": y});
            let r = helper::call(data, &|| true, call, Duration::from_secs(10))?;
            let mut v = json!({"hit": r["hit"] == true, "size": r["screen"]});
            let element = |e: &Value| {
                let words = |k: &str| e[k].as_str().unwrap_or("").to_string();
                let label = Some(words("label"))
                    .filter(|l| !l.is_empty())
                    .unwrap_or_else(|| words("value"));
                json!({"role": e["role"], "label": label, "id": words("id"), "frame": e["frame"]})
            };
            if r["hit"] == true {
                v["element"] = element(&r);
                v["stack"] = (r["stack"].as_array().into_iter().flatten())
                    .map(element)
                    .collect();
            }
            Ok(v)
        }
    }
}

/// `{png}`: the screen's picture now, in base64, for Point's crop where the view has no pixels of its own (a native screen).
fn shot(d: &Device) -> Result<Value, String> {
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |t| t.as_nanos());
    let file = std::env::temp_dir().join(format!("brigadier-point-{}-{at}.png", d.udid));
    let path = file.to_string_lossy();
    let made = match &d.serial {
        Some(serial) if d.android() => android::screenshot(serial, &path),
        _ => super::simctl::run(&["io", &d.udid, "screenshot", &path], 30).map(drop),
    };
    let read = made.and_then(|()| std::fs::read(&file).map_err(|e| e.to_string()));
    let _ = std::fs::remove_file(&file);
    let png = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, read?);
    Ok(json!({ "png": png }))
}
