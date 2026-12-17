//! The menus' Conditions toggles as the device has them now, so a tick says what the device says,
//! not what this view last sent: read each time the menu opens and after each change.

use crate::sim::android;
use crate::sim::simctl::{self, Device};
use serde_json::{Value, json};
use std::thread;

/// `{toggle: bool}` for each the device has, `appearance: light|dark`, and an emulator's
/// `battery: {level, charging}`;
/// a read that fails is left out, so its row's tick stays clear.
pub(super) fn state(d: &Device) -> Value {
    let mut out = json!({});
    match (&d.serial, d.android()) {
        (Some(s), true) => {
            let sh = |args: &[&str]| android::shell(s, args, 10).ok();
            thread::scope(|t| {
                let data = t.spawn(|| {
                    sh(&["settings", "get", "global", "mobile_data"]).map(|v| v.trim() == "1")
                });
                let wifi = t.spawn(|| {
                    sh(&["cmd", "wifi", "status"]).map(|v| v.contains("Wifi is enabled"))
                });
                let air = t.spawn(|| {
                    sh(&["cmd", "connectivity", "airplane-mode"]).map(|v| v.trim() == "enabled")
                });
                let battery = t.spawn(|| sh(&["dumpsys", "battery"]).and_then(|v| battery(&v)));
                let sound = t.spawn(|| super::reads::sound(s));
                let night = t.spawn(|| {
                    let v = sh(&["cmd", "uimode", "night"])?;
                    let m = v.trim().strip_prefix("Night mode: ")?;
                    Some(match m {
                        "yes" => "dark",
                        "no" => "light",
                        _ => return None,
                    })
                });
                for (k, h) in [
                    ("data", data),
                    ("wifi", wifi),
                    ("airplane", air),
                    ("sound", sound),
                ] {
                    if let Ok(Some(on)) = h.join() {
                        out[k] = on.into();
                    }
                }
                if let Ok(Some(b)) = battery.join() {
                    out["battery"] = b;
                }
                if let Ok(Some(a)) = night.join() {
                    out["appearance"] = a.into();
                }
            });
        }
        _ => {
            let u = d.udid.as_str();
            let run = |args: &[&str]| simctl::run(args, 10).ok().map(|v| v.trim().to_string());
            let name = "com.apple.BiometricKit.enrollmentChanged";
            let key = ["com.apple.Accessibility", "ReduceMotionEnabled"];
            thread::scope(|t| {
                let enrolled = t.spawn(|| {
                    run(&["spawn", u, "notifyutil", "-g", name]).map(|v| v.ends_with(" 1"))
                });
                let contrast =
                    t.spawn(|| run(&["ui", u, "increase_contrast"]).map(|v| v == "enabled"));
                let look = t.spawn(|| {
                    run(&["ui", u, "appearance"]).filter(|v| v == "light" || v == "dark")
                });
                // Never set reads as off, as Settings shows it; any other failure leaves the row out.
                let motion = t.spawn(|| {
                    match simctl::run(&["spawn", u, "defaults", "read", key[0], key[1]], 10) {
                        Ok(v) => Some(v.trim() == "1"),
                        Err(e)
                            if e.contains("Could not find key") || e.contains("does not exist") =>
                        {
                            Some(false)
                        }
                        Err(_) => None,
                    }
                });
                for (k, h) in [
                    ("biometric", enrolled),
                    ("contrast", contrast),
                    ("reduce-motion", motion),
                ] {
                    if let Ok(Some(on)) = h.join() {
                        out[k] = on.into();
                    }
                }
                if let Ok(Some(a)) = look.join() {
                    out["appearance"] = a.into();
                }
            });
        }
    }
    out
}

/// `{level, charging}` from `dumpsys battery`: charging as its status says (2), or on a charger.
fn battery(out: &str) -> Option<Value> {
    let get = |k: &str| {
        out.lines()
            .find_map(|l| l.trim().strip_prefix(&format!("{k}: ")).map(str::to_string))
    };
    let level: u64 = get("level")?.parse().ok()?;
    let powered = ["AC powered", "USB powered"]
        .iter()
        .any(|k| get(k).as_deref() == Some("true"));
    Some(json!({"level": level, "charging": get("status").as_deref() == Some("2") || powered}))
}
