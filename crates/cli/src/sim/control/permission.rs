//! An app's permission, granted, revoked or reset so it asks again: `brigadier sim permission` and the
//! Device menu's Permissions. iOS through `simctl privacy`, which has no read, so it says Sent. Android
//! through `pm grant` and `pm revoke`, a reset also clearing that permission's user-set and user-fixed
//! flags for that package and user, read back from `dumpsys package`. Never `pm reset-permissions`: it
//! resets every app's grants, measured on API 37.

use crate::sim::android;
use crate::sim::simctl::{self, Device};

/// The services `simctl help privacy` lists (Xcode 27.2); a name outside them that simctl refuses is said so.
const IOS_SERVICES: [&str; 13] = [
    "all",
    "calendar",
    "contacts-limited",
    "contacts",
    "location",
    "location-always",
    "photos-add",
    "photos",
    "media-library",
    "microphone",
    "motion",
    "reminders",
    "siri",
];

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
        // simctl privacy takes any bundle id, installed or not, and answers a name it lacks with a POSIX error.
        if simctl::run(&["get_app_container", &d.udid, app, "app"], 30).is_err() {
            return Err(format!("Not sent: {app} isn't installed on {}.", d.name));
        }
        simctl::run(&["privacy", &d.udid, action, name, app], 30).map_err(|e| {
            match IOS_SERVICES.contains(&name) {
                true => e,
                false => format!(
                    "Not sent: the simulator has no {name} permission to set. `simctl privacy` takes {}.",
                    IOS_SERVICES.join(", ")
                ),
            }
        })?;
        let after = match action {
            "grant" => "granted",
            "revoke" => "revoked; a running app sees it once it starts again",
            _ => "reset, so the app asks again the next time it needs it",
        };
        return Ok(format!(
            "Sent: {name} for {app} is {after}. The simulator can't read a permission back: the app's own prompt or status shows it."
        ));
    };
    // The foreground user's, first: the install check, each change and the read-back all name it.
    let user = android::shell(serial, &["am", "get-current-user"], 15)
        .map(|u| u.trim().to_string())
        .ok()
        .filter(|u| !u.is_empty() && u.chars().all(|c| c.is_ascii_digit()))
        .ok_or(format!(
            "Not sent: {}'s current user couldn't be read.",
            d.name
        ))?;
    let path =
        android::shell(serial, &["pm", "path", "--user", &user, app], 30).unwrap_or_default();
    if !path.contains("package:") {
        return Err(format!(
            "Not sent: {app} isn't installed for {}'s user {user}.",
            d.name
        ));
    }
    let mut names = android_names(name);
    // A group (Location: fine and coarse) is only what the app asks for of it: Android throws or skips a
    // permission the package doesn't request, so each is sent, and read back, only when it's among them.
    // By the package's requested permissions, not its runtime rows: Android can keep no row for a
    // permission nothing has set yet, as on a fresh install.
    if names.len() > 1 {
        let asked = requested(&android::shell(serial, &["dumpsys", "package", app], 30)?);
        names.retain(|p| asked.contains(p));
        if names.is_empty() {
            return Err(format!(
                "Not sent: {app} asks for none of {name}'s permissions ({}).",
                android_names(name).join(", ")
            ));
        }
    }
    for p in &names {
        let pm = |args: &[&str]| {
            let mut all = vec!["pm", args[0], "--user", user.as_str(), app, p.as_str()];
            all.extend_from_slice(&args[1..]);
            // pm fails on stderr with a Java trace; folded into its output, with its exit status after,
            // the exception's own line says why.
            let line: Vec<String> = all.iter().map(|a| android::quote(a)).collect();
            let out = android::adb(
                &[
                    "-s",
                    serial,
                    "shell",
                    &format!("{} 2>&1; echo \"exit=$?\"", line.join(" ")),
                ],
                30,
            )?;
            let (said, code) = out.trim_end().rsplit_once("exit=").unwrap_or((&out, ""));
            match out.contains("Exception") || code.trim() != "0" {
                true => Err(format!(
                    "pm {}: {}",
                    args[0],
                    (said.lines())
                        .find_map(|l| l.split_once("Exception: ").map(|(_, why)| why))
                        .or_else(|| said.lines().find(|l| !l.trim().is_empty()))
                        .unwrap_or(&format!("it exited {}", code.trim()))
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
    let section = held(serial, app, &user)?;
    let mut proven = true;
    let reads: Vec<String> = names
        .iter()
        .map(|p| {
            // No row is a permission with nothing set: not granted, no flags.
            let line = (section.lines().map(str::trim))
                .find(|l| l.starts_with(&format!("{p}: granted=")))
                .unwrap_or("");
            let granted = line.contains("granted=true");
            let flags = line.split_once("flags=").map_or("", |(_, f)| f);
            let fixed = flags.contains("USER_SET") || flags.contains("USER_FIXED");
            proven &= match action {
                "grant" => granted,
                "revoke" => !granted,
                _ => !granted && !fixed,
            };
            let short = p.rsplit('.').next().unwrap_or(p);
            match line.is_empty() {
                true => format!("{short}: no runtime row, so not granted and no flags"),
                false => format!("{short} granted={granted} flags={}", flags.trim()),
            }
        })
        .collect();
    let reads = reads.join("; ");
    if !proven {
        // A policy-fixed or system grant can stay as it was: say what the device reads, not that it changed.
        return Ok(format!(
            "Sent: {action} for {name} on {app}, but the device doesn't read it as done: {reads}."
        ));
    }
    let past = match action {
        "grant" => "granted",
        "revoke" => "revoked",
        _ => "reset: it asks again",
    };
    Ok(format!(
        "Done: {name} for {app} {past}. The device reads {reads}."
    ))
}

/// The permissions a `dumpsys package` names under "requested permissions:", each line deeper than that
/// heading, a name before any `: restricted=true`.
fn requested(dump: &str) -> Vec<String> {
    let mut lines = dump.lines().skip_while(|l| l.trim() != "requested permissions:");
    let Some(head) = lines.next() else {
        return vec![];
    };
    let deep = |l: &str| l.len() - l.trim_start().len();
    lines
        .take_while(|l| deep(l) > deep(head) && !l.trim().is_empty())
        .map(|l| l.trim().split(':').next().unwrap_or("").to_string())
        .collect()
}

/// What the device holds for `app` now: `dumpsys package`'s runtime permissions for that user's block only,
/// which ends where the next "User N:" begins.
fn held(serial: &str, app: &str, user: &str) -> Result<String, String> {
    let dump = android::shell(serial, &["dumpsys", "package", app], 30)?;
    let section = dump.split(&format!("User {user}:")).nth(1).unwrap_or("");
    Ok(section
        .split('\n')
        .take_while(|l| {
            !l.trim_start()
                .strip_prefix("User ")
                .is_some_and(|r| r.starts_with(|c: char| c.is_ascii_digit()))
        })
        .collect::<Vec<_>>()
        .join("\n"))
}

#[cfg(test)]
mod tests {
    #[test]
    fn requested_reads_only_its_own_section() {
        let dump = "    requested permissions:\n      android.permission.ACCESS_COARSE_LOCATION\n      android.permission.READ_SMS: restricted=true\n    install permissions:\n      android.permission.INTERNET: granted=true\n";
        assert_eq!(
            super::requested(dump),
            [
                "android.permission.ACCESS_COARSE_LOCATION",
                "android.permission.READ_SMS"
            ]
        );
    }
}
