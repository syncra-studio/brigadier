//! Brigadier's own optional integrations surfaced in Extensions:
//! Mockups, Voice, Computer Use (macOS/Windows), and Simulators (iOS & Android).

use brigadier_core::mods::{self, State, mockups_on, simulators_on};
use serde_json::{Value, json};
use std::path::Path;
use std::{fs, io};

fn refuse(why: &str) -> io::Error {
    io::Error::other(why.to_string())
}

pub(super) fn is_builtin(id: &str) -> bool {
    matches!(
        id,
        "mockups" | "voice" | "computer-use" | "simulators" | "connections"
    )
}

/// All first-party integrations offered on this platform, with live status.
pub(super) fn catalog(data: &Path) -> Vec<Value> {
    let mut entries = vec![mockups_entry(data), voice_entry(data)];
    #[cfg(not(target_os = "linux"))]
    entries.push(computer_use_entry(data));
    entries.push(simulators_entry(data));
    entries.push(connections_entry(data));
    entries
}

/// Mockups: nothing to download, so always there, on unless turned off.
fn mockups_entry(data: &Path) -> Value {
    let on = mockups_on(data);
    json!({
        "id": "mockups",
        "name": "Mockups",
        "version": env!("CARGO_PKG_VERSION"),
        "line": "Agents draw live designs to try before building.",
        "about": "Ask for mockups and get a set of live designs in the chat, drawn from your app's own components where it has them. Try them, see them side by side, comment on one, and have one built.",
        "maker": "Brigadier",
        "installed": true,
        "on": on,
        "status": if on { "ready" } else { "off" },
        "done": Value::Null,
        "size": Value::Null,
        "error": Value::Null,
        "disk_bytes": 0,
        "path": Value::Null,
        "verb": "mockup",
    })
}

fn voice_entry(data: &Path) -> Value {
    let m = crate::voice::manifest_value();
    let st = crate::voice::status(data);
    let installed = st["installed"] == true;
    let on = st["on"] == true;
    let disk = installed.then(|| mods::disk_bytes(&crate::voice::dir(data)));
    json!({
        "id": m.id,
        "name": m.name,
        "version": m.version,
        "line": m.line,
        "about": m.about,
        "maker": m.maker,
        "installed": installed,
        "on": on,
        "status": st["state"],
        "done": st["done"],
        "size": st["size"],
        "error": st["error"],
        "disk_bytes": disk.unwrap_or(0),
        "path": installed.then(|| crate::voice::dir(data)),
        "verb": Value::Null,
    })
}

#[cfg(not(target_os = "linux"))]
fn computer_use_entry(data: &Path) -> Value {
    let on = crate::computer::on(data);
    let helper_dir = data.join("computer");
    let marker = mods::mod_dir(data, "computer-use");
    let installed = on || helper_dir.exists() || marker.exists();
    let st = if on {
        crate::computer::run(data, &["computer".into(), "status".into()]).ok()
    } else {
        None
    };
    let status = st
        .as_ref()
        .and_then(|v| v["helper"].as_str())
        .unwrap_or(if on { "ready" } else { "off" });
    let disk = mods::disk_bytes(&helper_dir);
    let path = helper_dir
        .exists()
        .then_some(helper_dir)
        .or_else(|| marker.exists().then_some(marker));
    json!({
        "id": "computer-use",
        "name": "Computer Use",
        "version": env!("CARGO_PKG_VERSION"),
        "line": "Drive desktop apps with permissions and a live cursor.",
        "about": "Lets agents see and drive native desktop apps through a separate, permission-gated helper process, with one-at-a-time locking, pause controls and an optional agent cursor.",
        "maker": "Brigadier",
        "installed": installed,
        "on": on,
        "status": status,
        "done": st.as_ref().and_then(|v| v["done"].as_u64()),
        "size": st.as_ref().and_then(|v| v["size"].as_u64()),
        "error": st.as_ref().and_then(|v| v["error"].as_str()),
        "disk_bytes": disk,
        "path": path,
        "verb": "computer",
    })
}

fn simulators_entry(data: &Path) -> Value {
    let dirs = ["simulator", "android", "jdk", "openh264"];
    let has_files = dirs.iter().any(|d| data.join(d).exists());
    let marker = mods::mod_dir(data, "simulators");
    let installed = has_files || marker.exists();
    let on = simulators_on(data);
    let (helper, _) = crate::sim::helper_state(data).unwrap_or_default();
    let status = match helper["kind"].as_str() {
        Some("going") => "downloading",
        Some("failed") if installed => "failed",
        Some("absent") if on => "missing",
        _ if on => "ready",
        _ => "off",
    };
    let disk: u64 = dirs.iter().map(|d| mods::disk_bytes(&data.join(d))).sum();
    // iOS Simulators run on a Mac alone.
    let what = if cfg!(target_os = "macos") {
        "iOS Simulators and Android emulators"
    } else {
        "Android emulators"
    };
    let path = data
        .join("simulator")
        .exists()
        .then(|| data.join("simulator"))
        .or_else(|| marker.exists().then_some(marker));
    json!({
        "id": "simulators",
        "name": "Simulators",
        "version": env!("CARGO_PKG_VERSION"),
        "line": format!("Drive {what} live."),
        "about": format!("Streams {what} inside Brigadier and lets agents tap, type, inspect accessibility trees and install builds."),
        "maker": "Brigadier",
        "installed": installed,
        "on": on,
        "status": status,
        "done": helper["done"],
        "size": helper["size"],
        "error": helper["reason"],
        "disk_bytes": disk,
        "path": path,
        "verb": "sim",
    })
}

fn connections_entry(data: &Path) -> Value {
    let remote_dir = data.join("remote");
    let marker = mods::mod_dir(data, "connections");
    let on = remote_dir.join("on").exists();
    let installed = on || remote_dir.join("devices.json").exists() || marker.exists();
    let disk = mods::disk_bytes(&remote_dir);
    let path = remote_dir
        .exists()
        .then_some(remote_dir)
        .or_else(|| marker.exists().then_some(marker));
    json!({
        "id": "connections",
        "name": "Phone Connections",
        "version": env!("CARGO_PKG_VERSION"),
        "line": "Pair your phone to monitor and drive chats from anywhere.",
        "about": "Connect an iPhone on your Wi-Fi, Tailscale tailnet or Brigadier relay to review approvals, send prompts and receive push notifications while away from your desk.",
        "maker": "Brigadier",
        "installed": installed,
        "on": on,
        "status": if on { "ready" } else { "off" },
        "done": Value::Null,
        "size": Value::Null,
        "error": Value::Null,
        "disk_bytes": disk,
        "path": path,
        "verb": Value::Null,
    })
}

pub(super) fn install(data: &Path, id: &str) -> io::Result<String> {
    match id {
        "mockups" => {
            mods::save_state(&mods::mod_dir(data, "mockups"), &State::default())?;
            Ok("mockups".into())
        }
        "voice" => {
            crate::voice::install(data)?;
            Ok("voice".into())
        }
        #[cfg(not(target_os = "linux"))]
        "computer-use" => {
            mods::save_state(&mods::mod_dir(data, "computer-use"), &State::default())?;
            crate::computer::run(data, &["computer".into(), "on".into()])?;
            Ok("computer-use".into())
        }
        "simulators" => {
            mods::save_state(&mods::mod_dir(data, "simulators"), &State::default())?;
            let _ = crate::sim::run(data, &["sim".into(), "download".into()]);
            Ok("simulators".into())
        }
        "connections" => {
            mods::save_state(&mods::mod_dir(data, "connections"), &State::default())?;
            fs::create_dir_all(data.join("remote"))?;
            brigadier_core::write_atomic(&data.join("remote/on"), b"on")?;
            crate::queue::wake::now();
            Ok("connections".into())
        }
        _ => Err(refuse(super::GONE)),
    }
}

pub(super) fn set(data: &Path, id: &str, v: &Value) -> io::Result<()> {
    match id {
        "voice" => {
            if let Some(on) = v["on"].as_bool() {
                crate::voice::set_on(data, on)?;
            }
            Ok(())
        }
        #[cfg(not(target_os = "linux"))]
        "computer-use" => {
            if let Some(on) = v["on"].as_bool() {
                mods::save_state(
                    &mods::mod_dir(data, "computer-use"),
                    &State {
                        on,
                        scope: json!({"all": true}),
                    },
                )?;
                let verb = if on { "on" } else { "off" };
                crate::computer::run(data, &["computer".into(), verb.into()])?;
            }
            Ok(())
        }
        "simulators" | "mockups" => {
            if let Some(on) = v["on"].as_bool() {
                mods::save_state(
                    &mods::mod_dir(data, id),
                    &State {
                        on,
                        scope: json!({"all": true}),
                    },
                )?;
                if !on && id == "mockups" {
                    crate::relay::mockup::off(data);
                }
            }
            Ok(())
        }
        "connections" => {
            if let Some(on) = v["on"].as_bool() {
                mods::save_state(
                    &mods::mod_dir(data, "connections"),
                    &State {
                        on,
                        scope: json!({"all": true}),
                    },
                )?;
                if on {
                    fs::create_dir_all(data.join("remote"))?;
                    brigadier_core::write_atomic(&data.join("remote/on"), b"on")?;
                } else {
                    match fs::remove_file(data.join("remote/on")) {
                        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
                        _ => {}
                    }
                }
                crate::queue::wake::now();
            }
            Ok(())
        }
        _ => Err(refuse(super::GONE)),
    }
}

pub(super) fn remove(data: &Path, id: &str) -> io::Result<()> {
    match id {
        // Built into the app: removing it turns it off.
        "mockups" => {
            let off = State {
                on: false,
                scope: json!({"all": true}),
            };
            mods::save_state(&mods::mod_dir(data, "mockups"), &off)?;
            crate::relay::mockup::off(data);
            Ok(())
        }
        "voice" => {
            crate::voice::remove(data)?;
            Ok(())
        }
        #[cfg(not(target_os = "linux"))]
        "computer-use" => {
            let _ = crate::computer::run(data, &["computer".into(), "off".into()]);
            for p in [data.join("computer"), mods::mod_dir(data, "computer-use")] {
                match fs::remove_dir_all(&p) {
                    Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
                    _ => {}
                }
            }
            Ok(())
        }
        "simulators" => {
            let res = crate::sim::run(data, &["sim".into(), "remove".into()])?;
            if res["ok"] != true {
                return Err(refuse(
                    res["error"]
                        .as_str()
                        .unwrap_or("Couldn't remove Simulators."),
                ));
            }
            match fs::remove_dir_all(mods::mod_dir(data, "simulators")) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
                _ => {}
            }
            Ok(())
        }
        "connections" => {
            let _ = fs::remove_file(data.join("remote/on"));
            let _ = fs::remove_file(data.join("remote-awake"));
            crate::queue::wake::now();
            for p in [data.join("remote"), mods::mod_dir(data, "connections")] {
                match fs::remove_dir_all(&p) {
                    Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
                    _ => {}
                }
            }
            Ok(())
        }
        _ => Err(refuse(super::GONE)),
    }
}
