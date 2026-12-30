//! Android emulators: apps, logs and input through adb, each call with its own timeout; boot and
//! shutdown in emulator.rs, the screen's elements in layout.rs. Nothing here speaks gRPC. The
//! user's own AVDs are used as they are.

use super::simctl::Device;
use brigadier_frames::system;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

mod apps;
mod kept;
pub(super) mod view;

pub(super) use apps::{install, launch, uninstall};

pub(super) fn exe(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.into()
    }
}

/// Where Android Studio and Brigadier's Install put the SDK.
pub(super) fn standard() -> Option<PathBuf> {
    system::android_standard()
}

/// The SDK in use: `ANDROID_HOME`, else `ANDROID_SDK_ROOT`, else the standard folder.
pub(super) fn sdk() -> Option<PathBuf> {
    ["ANDROID_HOME", "ANDROID_SDK_ROOT"]
        .iter()
        .filter_map(std::env::var_os)
        .map(PathBuf::from)
        .chain(standard())
        .find(|p| p.join("platform-tools").join(exe("adb")).is_file())
}

/// Where the emulator looks for AVDs, in its documented order.
pub(super) fn avd_home() -> Option<PathBuf> {
    let var = |k: &str| std::env::var_os(k).map(PathBuf::from);
    var("ANDROID_AVD_HOME")
        .or_else(|| var("ANDROID_EMULATOR_HOME").map(|p| p.join("avd")))
        .or_else(|| var("ANDROID_USER_HOME").map(|p| p.join("avd")))
        .or_else(|| Some(std::env::home_dir()?.join(".android").join("avd")))
}

pub(super) fn adb_exe() -> Result<PathBuf, String> {
    sdk()
        .map(|s| s.join("platform-tools").join(exe("adb")))
        .ok_or("Not sent: Android emulators need the Android SDK, which isn't installed. Offer it: `brigadier offer sim android --why \"…\"`.".into())
}

/// `adb <args>`'s output, or its words on a failure.
pub(super) fn adb(args: &[&str], secs: u64) -> Result<String, String> {
    let o = system::run(Command::new(adb_exe()?).args(args), secs).map_err(|e| {
        match e.starts_with("timed out") {
            true => format!("`adb {}` {e}.", args.first().unwrap_or(&"")),
            false => format!("Couldn't run adb: {e}"),
        }
    })?;
    let out = String::from_utf8_lossy(&o.stdout).into_owned();
    match o.status.success() {
        true => Ok(out),
        false => {
            let err = String::from_utf8_lossy(&o.stderr);
            let line = (err.lines().chain(out.lines()))
                .find(|l| !l.trim().is_empty())
                .unwrap_or("it failed");
            Err(format!(
                "adb {}: {}",
                args.first().unwrap_or(&""),
                line.trim()
            ))
        }
    }
}

/// A word as the device's shell reads it: itself.
pub(super) fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// `adb -s <serial> shell <args>`, each argument reaching the device as itself.
pub(super) fn shell(serial: &str, args: &[&str], secs: u64) -> Result<String, String> {
    let line: Vec<String> = args.iter().map(|a| quote(a)).collect();
    adb(&["-s", serial, "shell", &line.join(" ")], secs)
}

/// The running emulators: serial and AVD name.
pub(super) fn running() -> Vec<(String, String)> {
    running_checked().unwrap_or_default()
}

/// The running emulators, or None when adb couldn't say.
fn running_checked() -> Option<Vec<(String, String)>> {
    let list = adb(&["devices"], 15).ok()?;
    Some(
        (list.lines())
            .filter_map(|l| l.strip_suffix("\tdevice"))
            .filter(|s| s.starts_with("emulator-"))
            .filter_map(|s| Some((s.to_string(), avd_name(s)?)))
            .collect(),
    )
}

/// Whether Android on `serial` has finished starting: adb lists an emulator long before.
pub(super) fn boot_done(serial: &str) -> bool {
    shell(serial, &["getprop", "sys.boot_completed"], 10).is_ok_and(|b| b.trim() == "1")
}

/// The console requires a credential from the emulator's launch HOME. The guest knows its AVD too.
pub(super) fn avd_name(serial: &str) -> Option<String> {
    let name = |output: String| {
        let name = output.lines().next()?.trim();
        (!name.is_empty() && !name.starts_with("KO:")).then(|| name.to_string())
    };
    adb(&["-s", serial, "emu", "avd", "name"], 10)
        .ok()
        .and_then(name)
        .filter(|name| name != "OK")
        .or_else(|| {
            shell(serial, &["getprop", "ro.boot.qemu.avd_name"], 10)
                .ok()
                .and_then(name)
        })
}

pub(super) fn ini(text: &str, key: &str) -> Option<String> {
    (text.lines())
        .find_map(|l| l.strip_prefix(key)?.trim_start().strip_prefix('='))
        .map(|v| v.trim().to_string())
}

/// An AVD's own folder: where its registration `<name>.ini` in `home` (`avd`, its text) points,
/// else `<name>.avd` beside it.
pub(super) fn avd_dir(home: &Path, name: &str, avd: &str) -> PathBuf {
    ini(avd, "path").map_or(home.join(format!("{name}.avd")), PathBuf::from)
}

/// The live emulator holding AVD folder `at`, read as Android Studio does: the lock file it writes
/// while it runs, a folder holding `pid` on Windows. Seen from its start, before adb lists it.
pub(super) fn lock_pid(at: &Path) -> Option<i32> {
    ["hardware-qemu.ini.lock", "userdata-qemu.img.lock"]
        .iter()
        .find_map(|f| {
            let p = at.join(f);
            let p = if p.is_dir() { p.join("pid") } else { p };
            let text = fs::read_to_string(&p).ok()?;
            let pid = (text.split(|c: char| !c.is_ascii_digit())).find(|n| !n.is_empty())?;
            let pid = pid.parse().ok()?;
            // Started before it wrote the lock: one a crash left names a pid since reused.
            let wrote = fs::metadata(&p).ok()?.modified().ok()?;
            let wrote = wrote
                .duration_since(std::time::UNIX_EPOCH)
                .ok()?
                .as_micros() as u64;
            let p = brigadier_frames::procs::info(pid)?;
            (!p.zombie && brigadier_frames::procs::wall_us(p.start_us) <= wrote).then_some(pid)
        })
}

/// AVD `avd`'s own folder.
pub(super) fn avd_folder(avd: &str) -> Option<PathBuf> {
    let home = avd_home()?;
    let text = fs::read_to_string(home.join(format!("{avd}.ini"))).ok()?;
    Some(avd_dir(&home, avd, &text))
}

/// The AVDs, each with its serial while it runs.
pub(super) fn devices() -> Vec<Device> {
    devices_checked().0
}

/// The AVDs, and whether both their folder and adb's running list were read.
pub(super) fn devices_checked() -> (Vec<Device>, bool) {
    let Some(home) = avd_home() else {
        return (vec![], false);
    };
    let Ok(dir) = fs::read_dir(&home) else {
        return (vec![], false);
    };
    let up = running_checked();
    let ok = up.is_some();
    let up = up.unwrap_or_default();
    let mut all: Vec<Device> = (dir.filter_map(Result::ok))
        .filter_map(|e| {
            let p = e.path();
            let name = p.file_stem()?.to_str()?.to_string();
            (p.extension()? == "ini").then_some(())?;
            let avd = fs::read_to_string(&p).ok()?;
            let at = avd_dir(&home, &name, &avd);
            let config = fs::read_to_string(at.join("config.ini")).unwrap_or_default();
            let level = (ini(&config, "image.sysdir.1"))
                .and_then(|s| {
                    s.split('/')
                        .find_map(|p| p.strip_prefix("android-").map(String::from))
                })
                .or_else(|| {
                    ini(&avd, "target")?
                        .strip_prefix("android-")
                        .map(String::from)
                });
            let serial = up.iter().find(|(_, n)| *n == name).map(|(s, _)| s.clone());
            let booted = serial.as_deref().is_some_and(boot_done);
            Some(Device {
                name: ini(&config, "avd.ini.displayname").unwrap_or(name.replace('_', " ")),
                udid: name,
                model: String::new(),
                os: format!("Android {}", level.unwrap_or("?".into())),
                booted,
                booting: !booted && (serial.is_some() || lock_pid(&at).is_some()),
                serial,
                used: None,
            })
        })
        .collect();
    all.sort_by(|a, b| a.name.cmp(&b.name));
    (all, ok)
}

pub(super) fn open(serial: &str, url: &str) -> Result<(), String> {
    let a = [
        "am",
        "start",
        "-W",
        "-a",
        "android.intent.action.VIEW",
        "-d",
        url,
    ];
    let out = shell(serial, &a, 60)?;
    match out.lines().find(|l| l.starts_with("Error")) {
        Some(e) => Err(format!("am start: {}", e.trim())),
        None => Ok(()),
    }
}

pub(super) fn screenshot(serial: &str, file: &str) -> Result<(), String> {
    let o = system::run(
        Command::new(adb_exe()?).args(["-s", serial, "exec-out", "screencap", "-p"]),
        30,
    )?;
    match o.status.success() && o.stdout.starts_with(b"\x89PNG") {
        true => fs::write(file, &o.stdout)
            .map(|()| brigadier_core::images::fit(std::path::Path::new(file)))
            .map_err(|e| format!("Couldn't save {file}: {e}")),
        false => Err("screencap gave no picture.".into()),
    }
}

/// The device's log for the last `secs`, newest last: one app's, errors only, lines holding `grep`.
pub(super) fn logs(
    serial: &str,
    secs: u64,
    app: Option<&str>,
    errors: bool,
    grep: Option<&str>,
) -> Result<Vec<String>, String> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    let since = format!("{}.000", now.saturating_sub(secs));
    let mut a = vec![
        "-s",
        serial,
        "logcat",
        "-d",
        "-v",
        "threadtime",
        "-t",
        &since,
    ];
    let uid = match app {
        Some(p) => {
            let list = shell(serial, &["pm", "list", "packages", "-U", p], 30)?;
            let line = list
                .lines()
                .find(|l| l.starts_with(&format!("package:{p} ")));
            let uid = line.and_then(|l| l.rsplit("uid:").next());
            let uid = uid.ok_or(format!("No app {p} on this device."))?.trim();
            Some(format!("--uid={uid}"))
        }
        None => None,
    };
    if let Some(u) = &uid {
        a.push(u);
    }
    if errors {
        a.push("*:E");
    }
    let out = adb(&a, 60)?;
    let g = grep.map(str::to_lowercase);
    Ok(out
        .lines()
        .filter(|l| !l.starts_with("---------") && !l.trim().is_empty())
        .filter(|l| g.as_ref().is_none_or(|g| l.to_lowercase().contains(g)))
        .map(String::from)
        .collect())
}

pub(super) fn location(serial: &str, lat: &str, lon: &str) -> Result<(), String> {
    // They go to the emulator's console as they are, where a newline would be a second command.
    if lat.parse::<f64>().is_err() || lon.parse::<f64>().is_err() {
        return Err(format!("Not sent: {lat},{lon} isn't a place."));
    }
    let out = adb(&["-s", serial, "emu", "geo", "fix", lon, lat], 30)?;
    match out.contains("KO") {
        true => Err(format!("The emulator refused the location: {}", out.trim())),
        false => Ok(()),
    }
}

/// Sets night mode; whether it reads back so.
pub(super) fn appearance(serial: &str, mode: &str) -> Result<bool, String> {
    let night = if mode == "dark" { "yes" } else { "no" };
    shell(serial, &["cmd", "uimode", "night", night], 30)?;
    Ok(shell(serial, &["cmd", "uimode", "night"], 30)?.contains(&format!("Night mode: {night}")))
}

fn keycode(name: &str) -> Option<String> {
    let k = match name.to_lowercase().as_str() {
        "return" | "enter" => "ENTER",
        "escape" | "esc" => "ESCAPE",
        "delete" | "backspace" => "DEL",
        "tab" => "TAB",
        "space" => "SPACE",
        "up" => "DPAD_UP",
        "down" => "DPAD_DOWN",
        "left" => "DPAD_LEFT",
        "right" => "DPAD_RIGHT",
        "home" => "HOME",
        "back" => "BACK",
        "menu" => "MENU",
        "recents" | "apps" | "switcher" => "APP_SWITCH",
        "power" | "lock" => "POWER",
        "volume_up" | "volumeup" | "volume-up" => "VOLUME_UP",
        "volume_down" | "volumedown" | "volume-down" => "VOLUME_DOWN",
        "cmd" | "ctrl" | "control" => "CTRL_LEFT",
        "shift" => "SHIFT_LEFT",
        "alt" | "option" => "ALT_LEFT",
        k if k.len() == 1 && k.chars().all(|c| c.is_ascii_alphanumeric()) => {
            return Some(format!("KEYCODE_{}", k.to_uppercase()));
        }
        _ => return None,
    };
    Some(format!("KEYCODE_{k}"))
}

/// The helper's input requests (touch, keys, button), sent through `input` on the kept shell.
pub(super) fn input(serial: &str, req: &Value) -> Result<(), String> {
    let n = |v: &Value| format!("{}", v.as_f64().unwrap_or(0.0).round() as i64);
    let none = |what: &str| {
        super::wrong(
            &format!("Not sent: there's no {what} key on Android."),
            "key",
        )
    };
    match req["op"].as_str() {
        Some("touch") => {
            let p = req["points"].as_array().cloned().unwrap_or_default();
            let (Some(a), Some(b)) = (p.first(), p.last()) else {
                return Err("Not sent: no points.".into());
            };
            let (x1, y1, x2, y2) = (n(&a[0]), n(&a[1]), n(&b[0]), n(&b[1]));
            match p.len() {
                // A double-tap's taps too, though each `input` is slow enough that Android may
                // see two taps.
                1 => (0..req["taps"].as_u64().unwrap_or(1).max(1)).try_for_each(|_| {
                    kept::run(serial, &["input", "tap", &x1, &y1], 15).map(drop)
                })?,
                _ => {
                    let ms = n(&req["ms"]);
                    kept::run(serial, &["input", "swipe", &x1, &y1, &x2, &y2, &ms], 30).map(drop)?
                }
            };
        }
        Some("keys") if req["text"].is_string() => {
            let text = req["text"].as_str().unwrap_or("");
            if !text.chars().all(|c| c.is_ascii_graphic() || c == ' ') {
                return Err(
                    "Not sent: Android's ADB fallback types printable ASCII only; nothing was typed."
                        .into(),
                );
            }
            // `input text` reads %s as a space: a space goes as %s, and a typed "%s" as "%" and "s"
            // in two calls.
            let parts: Vec<&str> = text.split("%s").collect();
            for (i, part) in parts.iter().enumerate() {
                let (s, pct) = (
                    if i > 0 { "s" } else { "" },
                    if i + 1 < parts.len() { "%" } else { "" },
                );
                let part = format!("{s}{part}{pct}");
                if !part.is_empty() {
                    let line = part.replace(' ', "%s");
                    kept::run(
                        serial,
                        &["input", "text", &line],
                        15 + line.len() as u64 / 10,
                    )?;
                }
            }
        }
        Some("keys") => {
            let combo = req["combo"].as_str().unwrap_or("");
            let codes: Option<Vec<String>> = combo.split('+').map(keycode).collect();
            let codes = codes.ok_or_else(|| none(combo))?;
            let mut a = vec![
                "input",
                if codes.len() > 1 {
                    "keycombination"
                } else {
                    "keyevent"
                },
            ];
            a.extend(codes.iter().map(String::as_str));
            kept::run(serial, &a, 15)?;
        }
        _ => {
            let name = req["name"].as_str().unwrap_or("");
            let code = keycode(name).ok_or_else(|| none(name))?;
            kept::run(serial, &["input", "keyevent", &code], 15)?;
        }
    }
    Ok(())
}
