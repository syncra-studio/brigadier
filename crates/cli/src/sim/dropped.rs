//! A file dropped on a device's view, from Finder, as Xcode's and Android Studio's take one: an app
//! (an iOS simulator build's .app, an Android .apk) installs and starts; a photo or video goes to the
//! device's library; any other file to the front app's Documents (iOS) or Download (Android). A name
//! the device has already gets " 2", never an overwrite.

use super::simctl::{self, Device};
use super::{android, helper, tail};
use serde_json::{Value, json};
use std::path::Path;
use std::process::Command;
use std::time::Duration;
use std::{fs, thread};

const MEDIA: [&str; 13] = [
    "jpg", "jpeg", "png", "gif", "heic", "heif", "webp", "tiff", "mp4", "mov", "m4v", "3gp", "webm",
];
/// Measured on iOS 27.2: an app without the UIScene life cycle is stopped as it launches.
const SCENE: &str = " iOS 27.2 stops an app that doesn't adopt the UIScene life cycle (a UIApplicationSceneManifest) as it launches.";

/// `{text}` once it's done, else the tool's own words.
pub(super) fn dropped(data: &Path, d: &Device, path: &str) -> Result<Value, String> {
    let p = Path::new(path);
    let name = p
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("Nothing was dropped.")?;
    if !p.exists() {
        return Err(format!("Not added: {name} isn't there any more."));
    }
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let app = ext == "app" && p.is_dir();
    let text = match (d.android(), app, ext == "apk") {
        (true, true, _) => Err(format!(
            "Not installed: {name} is an iOS app, and {} is Android, which takes an .apk.",
            d.name
        )),
        (false, _, true) => Err(format!(
            "Not installed: {name} is an Android app, and {} is an iPhone, which takes a simulator build's .app.",
            d.name
        )),
        (false, true, _) => ios_app(data, d, p, name),
        (true, _, true) => android_app(data, d, path, name),
        _ if p.is_dir() => Err(format!(
            "Not added: {name} is a folder: drop its files, an .app or an .apk."
        )),
        (false, ..) => ios_file(data, d, p, name, MEDIA.contains(&ext.as_str())),
        (true, ..) => android_file(d, path, name, MEDIA.contains(&ext.as_str())),
    }?;
    Ok(json!({"text": text}))
}

fn ios_app(data: &Path, d: &Device, p: &Path, name: &str) -> Result<String, String> {
    let u = d.udid.as_str();
    let bundle = simctl::bundle_of(p).ok_or(format!(
        "Not installed: {name} has no bundle id in its Info.plist: is it a built .app?"
    ))?;
    simctl::run(&["install", u, &p.to_string_lossy()], 300)?;
    simctl::run(&["get_app_container", u, &bundle, "app"], 30)
        .map_err(|e| format!("simctl installed {name}, but the device has no {bundle}: {e}"))?;
    let pid = simctl::launch(u, &bundle, &[])
        .map_err(|e| format!("Installed {bundle}, but it didn't start: {e}.{SCENE}"))?;
    // Still running a moment later: an app the system stops at launch is gone by then.
    thread::sleep(Duration::from_millis(1500));
    let alive = Command::new("kill")
        .args(["-0", &pid])
        .status()
        .is_ok_and(|s| s.success());
    if !alive {
        return Err(format!(
            "Installed {bundle}, but it quit as it started (pid {pid}).{SCENE}"
        ));
    }
    tail::launched(data, d, &bundle);
    Ok(format!("Installed and started {bundle}."))
}

fn android_app(data: &Path, d: &Device, apk: &str, name: &str) -> Result<String, String> {
    let s = d.serial.as_deref().ok_or("The emulator isn't running.")?;
    match android::install(s, apk)? {
        Some((p, _)) => {
            android::launch(s, &p)
                .map_err(|e| format!("Installed {p}, but it didn't start: {e}"))?;
            tail::launched(data, d, &p);
            Ok(format!("Installed and started {p}."))
        }
        None => Ok(format!(
            "Installed {name}, not started: reading its package needs the Android SDK's build-tools (aapt2)."
        )),
    }
}

/// `name`, or "<name> 2.<ext>", "… 3", whichever `taken` doesn't hold.
fn free(name: &str, taken: &dyn Fn(&str) -> bool) -> String {
    let (stem, ext) = match name.rfind('.') {
        Some(at) if at > 0 => name.split_at(at),
        _ => (name, ""),
    };
    std::iter::once(name.to_string())
        .chain((2..).map(|n| format!("{stem} {n}{ext}")))
        .find(|n| !taken(n))
        .unwrap_or_default()
}

fn ios_file(data: &Path, d: &Device, p: &Path, name: &str, media: bool) -> Result<String, String> {
    let u = d.udid.as_str();
    if media {
        simctl::run(&["addmedia", u, &p.to_string_lossy()], 120)?;
        return Ok(format!("Added {name} to Photos."));
    }
    let bundle = front(data, d)?;
    // Read each time: the container moves on a reinstall or a privacy reset.
    let dir = simctl::run(&["get_app_container", u, &bundle, "data"], 30)?;
    let docs = Path::new(dir.trim()).join("Documents");
    fs::create_dir_all(&docs).map_err(|e| format!("Couldn't open {bundle}'s Documents: {e}"))?;
    let to = free(name, &|n| docs.join(n).exists());
    fs::copy(p, docs.join(&to)).map_err(|e| format!("Couldn't copy {name}: {e}"))?;
    let renamed = if to == name {
        String::new()
    } else {
        format!(" as {to}, as {name} was there")
    };
    Ok(format!("Added {name} to {bundle}'s Documents{renamed}."))
}

/// The front app's bundle id: its process, as the accessibility translator names it, and the .app it runs from.
fn front(data: &Path, d: &Device) -> Result<String, String> {
    let none = "No app is in front to take it (the home screen or a system alert is): open the app whose Documents should hold the file, then drop it again.";
    let r = helper::call(
        data,
        &|| true,
        json!({"op": "front", "udid": d.udid}),
        Duration::from_secs(10),
    )?;
    let pid = r["pid"].as_i64().filter(|p| *p > 0).ok_or(none)?;
    let o = Command::new("ps")
        .args(["-o", "comm=", "-p", &pid.to_string()])
        .output();
    let exe = o
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default();
    let app = Path::new(&exe)
        .ancestors()
        .find(|a| a.extension().is_some_and(|e| e == "app"))
        .ok_or(none)?;
    // SpringBoard is the home screen's, not an app's.
    match simctl::bundle_of(app) {
        Some(b) if b != "com.apple.springboard" => Ok(b),
        _ => Err(none.into()),
    }
}

fn android_file(d: &Device, path: &str, name: &str, media: bool) -> Result<String, String> {
    let s = d.serial.as_deref().ok_or("The emulator isn't running.")?;
    let dir = if media {
        "/sdcard/DCIM"
    } else {
        "/sdcard/Download"
    };
    let there = android::shell(s, &["ls", "-1", dir], 30).unwrap_or_default();
    let to = free(name, &|n| there.lines().any(|l| l.trim() == n));
    let at = format!("{dir}/{to}");
    android::adb(&["-s", s, "push", path, &at], 120)?;
    let uri = format!("file://{}", at.replace('%', "%25").replace(' ', "%20"));
    android::shell(
        s,
        &[
            "am",
            "broadcast",
            "-a",
            "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
            "-d",
            &uri,
        ],
        30,
    )?;
    let renamed = if to == name {
        String::new()
    } else {
        format!(" as {to}, as {name} was there")
    };
    Ok(format!(
        "Added {name} to {}{renamed}.",
        if media { "DCIM" } else { "Download" }
    ))
}
