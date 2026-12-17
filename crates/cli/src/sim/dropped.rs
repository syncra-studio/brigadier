//! A file dropped on a device's view, from Finder, as Xcode's and Android Studio's take one: an app
//! (an iOS simulator build's .app, an Android .apk) installs and starts; a photo or video goes to the
//! device's library; any other file to the front app's Documents (iOS) or Download (Android). A name
//! the device has already gets " 2", never an overwrite. A dropped link opens on the device.

use super::simctl::{self, Device};
use super::{android, helper, tail};
use serde_json::{Value, json};
use std::path::Path;
use std::process::Command;
use std::time::Duration;
use std::{fs, io, thread};

const MEDIA: [&str; 13] = [
    "jpg", "jpeg", "png", "gif", "heic", "heif", "webp", "tiff", "mp4", "mov", "m4v", "3gp", "webm",
];
/// Measured on iOS 27.2: an app without the UIScene life cycle is stopped as it launches.
const SCENE: &str = " iOS 27.2 stops an app that doesn't adopt the UIScene life cycle (a UIApplicationSceneManifest) as it launches.";

/// `{text}` once it's done, else the tool's own words.
pub(super) fn dropped(data: &Path, d: &Device, path: &str) -> Result<Value, String> {
    // A link dragged from a browser or Mail opens on the device, as on Simulator's window.
    let scheme = path.split_once(':').map_or("", |(s, _)| s);
    if scheme.len() > 1
        && scheme
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c))
    {
        super::live::owner_pressed(&d.udid);
        let text = match d.serial.as_deref() {
            Some(s) if d.android() => android::open(s, path).map(|()| format!("Opened {path}.")),
            _ if d.android() => Err("The emulator isn't running.".into()),
            _ => simctl::approve_url(&d.udid, path, None)
                .and_then(|()| simctl::run(&["openurl", &d.udid, path], 30))
                .map(|_| format!("Opened {path}.")),
        }?;
        return Ok(json!({"text": text}));
    }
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
        (true, _, true) => android_app(data, d, path),
        _ if p.is_dir() => Err(format!(
            "Not added: {name} is a folder: drop its files, an .app or an .apk."
        )),
        (false, ..) => ios_file(data, d, p, name, MEDIA.contains(&ext.as_str())),
        (true, ..) => android_file(d, path, name, MEDIA.contains(&ext.as_str())),
    }?;
    Ok(json!({"text": text}))
}

/// The owner's drop of an app changes what's in front: an agent holding the device pauses first, as the
/// view's app picker pauses it (live.rs), so it doesn't drive on into the new app.
fn ios_app(data: &Path, d: &Device, p: &Path, name: &str) -> Result<String, String> {
    let u = d.udid.as_str();
    super::live::owner_pressed(u);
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

fn android_app(data: &Path, d: &Device, apk: &str) -> Result<String, String> {
    let s = d.serial.as_deref().ok_or("The emulator isn't running.")?;
    // An agent holding the device pauses first, as in ios_app.
    super::live::owner_pressed(&d.udid);
    let (p, _) = android::install(s, apk)?;
    android::launch(s, &p).map_err(|e| format!("Installed {p}, but it didn't start: {e}"))?;
    // am start can take the launch and the app exit before it's read: still running a moment later, as on iOS,
    // in any of its processes (an activity can run in "<package>:ui").
    thread::sleep(Duration::from_millis(1500));
    let ps = android::shell(s, &["ps", "-A", "-o", "NAME"], 10).unwrap_or_default();
    let mine = format!("{p}:");
    if !ps
        .lines()
        .map(str::trim)
        .any(|n| n == p || n.starts_with(&mine))
    {
        return Err(format!(
            "Installed {p}, but it isn't running: it quit as it started, or never did."
        ));
    }
    tail::launched(data, d, &p);
    Ok(format!("Installed and started {p}."))
}

/// `name`, then "<name> 2.<ext>", "… 3": the names a dropped file may take, tried in turn, each
/// written only if nothing holds it.
fn names(name: &str) -> impl Iterator<Item = String> + '_ {
    let (stem, ext) = match name.rfind('.') {
        Some(at) if at > 0 => name.split_at(at),
        _ => (name, ""),
    };
    std::iter::once(name.to_string()).chain((2..100).map(move |n| format!("{stem} {n}{ext}")))
}

fn renamed(name: &str, to: &str) -> String {
    match to == name {
        true => String::new(),
        false => format!(" as {to}, as {name} was there"),
    }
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
    let mut from = fs::File::open(p).map_err(|e| format!("Couldn't read {name}: {e}"))?;
    // create_new: the first free name is claimed as it's made, so nothing there is ever replaced.
    let (to, mut file) = names(name)
        .find_map(|n| {
            match fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(docs.join(&n))
            {
                Ok(f) => Some(Ok((n, f))),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => None,
                Err(e) => Some(Err(format!(
                    "Couldn't write {name} in {bundle}'s Documents: {e}"
                ))),
            }
        })
        .ok_or(format!(
            "Not added: {bundle}'s Documents has every name {name} could take."
        ))??;
    if let Err(e) = io::copy(&mut from, &mut file) {
        let _ = fs::remove_file(docs.join(&to));
        return Err(format!("Couldn't copy {name}: {e}"));
    }
    Ok(format!(
        "Added {name} to {bundle}'s Documents{}.",
        renamed(name, &to)
    ))
}

/// The front app's bundle id: its process, as the accessibility translator names it, and the .app it runs from.
pub(super) fn front(data: &Path, d: &Device) -> Result<String, String> {
    let none = "No app is in front to take it (the home screen or a system alert is): open the app whose Documents should hold the file, then drop it again.";
    let pid = || {
        let front = json!({"op": "front", "udid": d.udid});
        let r = helper::call(data, &|| true, front, Duration::from_secs(10))?;
        Ok::<_, String>(r["pid"].as_i64().filter(|p| *p > 0))
    };
    // None, not even the home screen's: its accessibility is silent, which a read puts right.
    let pid = match pid()? {
        Some(p) => p,
        None => (super::screen::pointing(data, d, 0).ok())
            .and_then(|_| pid().ok()?)
            .ok_or(none)?,
    };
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
    // Pushed under a hidden name first, then moved with mv -n through the names in turn: a name the device
    // holds, listed or not, is never replaced.
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |t| t.as_nanos());
    let temp = format!("{dir}/.brigadier-drop-{stamp}");
    android::adb(&["-s", s, "push", path, &temp], 120)?;
    let t = android::quote(&temp);
    let tries: Vec<String> = names(name)
        .map(|n| {
            let at = android::quote(&format!("{dir}/{n}"));
            format!(
                "[ -e {at} ] || mv -n {t} {at}; [ -e {t} ] || {{ echo {}; exit 0; }}",
                android::quote(&n)
            )
        })
        .collect();
    let script = format!("{}; rm -f {t}; exit 1", tries.join("; "));
    let to = android::adb(&["-s", s, "shell", &script], 60)
        // Only echo's own line end: a name's leading or trailing spaces are its own.
        .map(|o| {
            let line = o.strip_suffix('\n').unwrap_or(&o);
            line.strip_suffix('\r').unwrap_or(line).to_string()
        })
        .map_err(|_| {
            format!("Not added: {dir} has every name {name} could take, or it couldn't be written.")
        })?;
    let at = format!("{dir}/{to}");
    // Every byte but a path's own percent-encoded, so a space, # or ? stays part of the name the scan reads.
    let path: String = (at.bytes())
        .map(
            |b| match b.is_ascii_alphanumeric() || b"/-._~".contains(&b) {
                true => (b as char).to_string(),
                false => format!("%{b:02X}"),
            },
        )
        .collect();
    let uri = format!("file://{path}");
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
    Ok(format!(
        "Added {name} to {}{}.",
        if media { "DCIM" } else { "Download" },
        renamed(name, &to)
    ))
}
