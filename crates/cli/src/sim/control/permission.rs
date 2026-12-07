//! An app's permission, granted, revoked or reset so it asks again: `brigadier sim permission` and the
//! Device menu's Permissions. iOS through `simctl privacy`, which has no read, so it says Sent. Android
//! through `pm grant` and `pm revoke`, a reset also clearing that permission's user-set and user-fixed
//! flags for that package and user, read back from `dumpsys package`. Never `pm reset-permissions`: it
//! resets every app's grants, measured on API 37.

use crate::sim::android;
use crate::sim::simctl::{self, Device};

/// Android's words for the names both platforms' menus offer; any other is `android.permission.<NAME>`
/// or a full name as given.
fn android_names(name: &str) -> Vec<String> {
    let all: &[&str] = match name {
        "camera" => &["CAMERA"],
        "microphone" => &["RECORD_AUDIO"],
        "location" => &["ACCESS_FINE_LOCATION", "ACCESS_COARSE_LOCATION"],
        "contacts" => &["READ_CONTACTS", "WRITE_CONTACTS"],
        "calendar" => &["READ_CALENDAR", "WRITE_CALENDAR"],
        "notifications" => &["POST_NOTIFICATIONS"],
        "photos" => &["READ_MEDIA_IMAGES", "READ_MEDIA_VIDEO"],
        n if n.contains('.') => return vec![n.into()],
        n => {
            return vec![format!(
                "android.permission.{}",
                n.to_uppercase().replace('-', "_")
            )];
        }
    };
    all.iter()
        .map(|p| format!("android.permission.{p}"))
        .collect()
}

/// `<app> <name> grant|revoke|reset`.
pub(in crate::sim) fn permission(d: &Device, rest: &[&str]) -> Result<String, String> {
    let [app, name, action] = rest[..] else {
        return Err("Not sent: give the app, the permission and grant, revoke or reset: brigadier sim permission com.example.app camera grant.".into());
    };
    if !["grant", "revoke", "reset"].contains(&action) {
        return Err(format!("Not sent: {action} isn't grant, revoke or reset."));
    }
    let Some(serial) = d.serial.as_deref().filter(|_| d.android()) else {
        simctl::run(&["privacy", &d.udid, action, name, app], 30)?;
        let after = match action {
            "grant" => "granted",
            "revoke" => "revoked; a running app sees it once it starts again",
            _ => "reset, so the app asks again the next time it needs it",
        };
        return Ok(format!(
            "Sent: {name} for {app} is {after}. The simulator can't read a permission back: the app's own prompt or status shows it."
        ));
    };
    if !android::has(serial, app) {
        return Err(format!("Not sent: {app} isn't installed on {}.", d.name));
    }
    let user = android::shell(serial, &["am", "get-current-user"], 15)
        .map(|u| u.trim().to_string())
        .unwrap_or_else(|_| "0".into());
    let names = android_names(name);
    for p in &names {
        let pm = |args: &[&str]| {
            let mut all = vec!["pm", args[0], "--user", user.as_str(), app, p.as_str()];
            all.extend_from_slice(&args[1..]);
            // pm fails on stderr with a Java trace; folded into its output, the exception's own line says why.
            let line: Vec<String> = all.iter().map(|a| android::quote(a)).collect();
            let out = android::adb(
                &[
                    "-s",
                    serial,
                    "shell",
                    &format!("{} 2>&1; true", line.join(" ")),
                ],
                30,
            )?;
            match out.contains("Exception") {
                true => Err(format!(
                    "pm {}: {}",
                    args[0],
                    (out.lines())
                        .find_map(|l| l.split_once("Exception: ").map(|(_, why)| why))
                        .or_else(|| out.lines().find(|l| !l.trim().is_empty()))
                        .unwrap_or("")
                        .trim()
                )),
                false => Ok(()),
            }
        };
        match action {
            "grant" => pm(&["grant"])?,
            "revoke" => pm(&["revoke"])?,
            _ => {
                pm(&["revoke"])?;
                pm(&["clear-permission-flags", "user-set", "user-fixed"])?;
            }
        }
    }
    // What the device holds now, by `dumpsys package`'s runtime permissions for that user.
    let dump = android::shell(serial, &["dumpsys", "package", app], 30)?;
    let section = (dump.split(&format!("User {user}:")).nth(1)).unwrap_or(&dump);
    let mut proven = true;
    let reads: Vec<String> = names
        .iter()
        .map(|p| {
            let line = (section.lines().map(str::trim))
                .find(|l| l.starts_with(&format!("{p}: granted=")))
                .unwrap_or("");
            let granted = line.contains("granted=true");
            let flags = line.split_once("flags=").map_or("", |(_, f)| f);
            let fixed = flags.contains("USER_SET") || flags.contains("USER_FIXED");
            proven &= !line.is_empty()
                && match action {
                    "grant" => granted,
                    "revoke" => !granted,
                    _ => !granted && !fixed,
                };
            let short = p.rsplit('.').next().unwrap_or(p);
            match line.is_empty() {
                true => format!("{short}: not among {app}'s runtime permissions"),
                false => format!("{short} granted={granted} flags={}", flags.trim()),
            }
        })
        .collect();
    let lead = if proven { "Done" } else { "Sent" };
    let past = match action {
        "grant" => "granted",
        "revoke" => "revoked",
        _ => "reset: it asks again",
    };
    Ok(format!(
        "{lead}: {name} for {app} {past}. The device reads {}.",
        reads.join("; ")
    ))
}
