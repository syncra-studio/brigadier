//! Each `brigadier sim` verb on an Android emulator, after verbs.rs has found the device, held it
//! and asked: the same words and the same Done/Sent rule as on iOS, through android.rs.

use super::screen::{self, Screen};
use super::simctl::Device;
use super::verbs::Words;
use super::{act, android, emulator, helper, records};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub(super) fn verb(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    w: &Words,
) -> Result<String, String> {
    // Each step of a run too: the emulator may have gone, and another taken its serial.
    verify(d)?;
    let s = d.serial.as_deref().unwrap_or("");
    let arg = |i: usize, what: &str| {
        w.rest
            .get(i)
            .copied()
            .ok_or(format!("Not sent: give {what}: brigadier sim --help."))
    };
    match w.verb {
        "shutdown" => {
            emulator::shutdown(s)?;
            super::holder::put_down(me, &d.udid);
            screen::forget(me, Some(&d.udid));
            Ok(format!("Done: {} is shut down.", d.name))
        }
        "install" => {
            let apk = arg(0, "the built .apk's path")?;
            let (p, new) = android::install(s, apk)?;
            records::installed(data, me, &d.udid, &p, new);
            Ok(format!("Done: installed {p} on {}; brigadier sim launch {p} next.", d.name))
        }
        "launch" => {
            let p = arg(0, "the app's package")?;
            let armed = screen::arm(data, here, d).slow();
            let pid = android::launch(s, p)?;
            super::tail::launched(data, d, p);
            // Not running yet the moment `am start` returns, on a slow boot.
            let pid = if pid.is_empty() { "not read yet".into() } else { pid };
            let front = |sc: &Screen| !sc.items.is_empty() && sc.app == p;
            let sc = screen::settled(data, here, me, d, Duration::from_secs(10), armed, Some(&front))?;
            let shown = if w.batch { String::new() } else { screen::shown(&d.name, &sc) };
            Ok(match sc.settled && front(&sc) {
                _ if sc.owner => format!("Sent: launched {p} (pid {pid}), {}.\n{shown}", screen::OWNER),
                true => format!("Done: launched {p} (pid {pid}).\n{shown}"),
                false => format!(
                    "Sent: launched {p} (pid {pid}), but its screen isn't up yet: snapshot again.\n{shown}"
                ),
            })
        }
        "open" => {
            let url = arg(0, "a URL")?;
            let before = screen::before(data, here, me, d, w.batch).ok();
            let armed = screen::arm(data, here, d).slow();
            android::open(s, url)?;
            act::after(data, here, me, d, before, w, &format!("opened {url}"), None, armed)
        }
        "snapshot" => screen::snapshot(&d.name, &screen::read(data, here, me, d)?, w.get("--interactive").is_some(), w.get("--query")),
        "tap" | "swipe" | "pinch" | "twist" | "type" | "key" | "button" | "alert" => act::act(data, here, me, d, w),
        "set" => super::control::set(data, here, d, &w.rest),
        "screenshot" => {
            let file = act::screenshot_file(data, me)?;
            android::screenshot(s, &file)?;
            Ok(format!("Saved {file}"))
        }
        "logs" => {
            let last = w.get("--last").unwrap_or("2m");
            let n: u64 = last
                .trim_end_matches(['s', 'm', 'h'])
                .parse()
                .map_err(|_| "--last takes a time such as 30s, 2m or 1h.")?;
            let secs = n * match last.chars().last() {
                Some('m') => 60,
                Some('h') => 3600,
                _ => 1,
            };
            let lines = android::logs(s, secs, w.get("--app"), w.get("--errors").is_some(), w.get("--grep"))?;
            let tail = &lines[lines.len().saturating_sub(150)..];
            Ok(match tail.is_empty() {
                true => format!("No log lines in the last {last} for that."),
                false => tail.join("\n"),
            })
        }
        "location" => {
            let at = arg(0, "lat,lon")?;
            let Some((lat, lon)) = super::control::place(at) else {
                return Err("Not sent: an emulator's location is set as lat,lon (each a number on Earth); it can't be cleared.".into());
            };
            super::control::stop_route(&d.udid);
            android::location(s, &lat.to_string(), &lon.to_string())?;
            Ok(format!("Sent: the location {at} to the emulator's GPS."))
        }
        "push" => Err("Not sent: Android emulators have no simulated push; send a real one through your push service.".into()),
        "appearance" => {
            let mode = arg(0, "light or dark")?;
            if !["light", "dark"].contains(&mode) {
                return Err("Not sent: appearance light or dark.".into());
            }
            match android::appearance(s, mode)? {
                true => Ok(format!("Done: the appearance is {mode}.")),
                false => Ok(format!("Sent: asked for {mode}, and it doesn't read so yet.")),
            }
        }
        v => Err(format!("No verb `{v}`.")),
    }
}

/// Before a call or a step reads or changes anything, and before each input: a listed serial may
/// since be another emulator's (verbs.rs keeps the list 10 s), or the emulator gone.
pub(super) fn verify(d: &Device) -> Result<(), String> {
    let serial = d.serial.as_deref().unwrap_or("");
    let avd = avd_of(serial).or_else(|| {
        let name = android::adb(&["-s", serial, "emu", "avd", "name"], 10).ok()?;
        Some(name.lines().next()?.trim().to_string())
    });
    if avd.as_deref() == Some(d.udid.as_str()) {
        return Ok(());
    }
    super::verbs::forget();
    Err(format!(
        "Not sent: {} is gone from {serial} (shut down, or another emulator has the serial now): brigadier sim list.",
        d.name
    ))
}

/// An agent's input: through the emulator's own gRPC, as the live view's, so it doesn't wait on adb's
/// shell; by adb when the gRPC isn't open (an emulator started without it) or the screen is turned
/// from the panel's frame, which the gRPC's touches are in, or the helper isn't there to send it.
pub(super) fn input(
    data: &Path,
    here: &dyn Fn() -> bool,
    d: &Device,
    serial: &str,
    mut req: Value,
    wait: Duration,
) -> Result<(), String> {
    verify(d)?;
    if let Ok(t) = target(d) {
        req["grpc"] = t["grpc"].clone();
        req["token"] = t["token"].clone();
        match helper::call(data, here, req.clone(), wait) {
            // Maybe done already: not sent twice.
            Err(e) if e.contains("may or may not") => return Err(e),
            // Not sent: the screen is turned, or the helper or the gRPC isn't there.
            Err(e) => eprintln!("sim: {} by adb: {e}", d.name),
            Ok(_) => return Ok(()),
        }
    }
    android::input(serial, &req)
}

/// The guest's own turn, 0 to 3 quarters to the left (`dumpsys window`'s mRotation): the emulator's
/// says how the device is held, and an app that won't go upside down keeps its last.
pub(super) fn rotation(d: &Device) -> Option<u8> {
    let out = android::shell(d.serial.as_deref()?, &["dumpsys", "window", "displays"], 10).ok()?;
    (out.split("mRotation=").skip(1))
        .find_map(|v| v.chars().next()?.to_digit(10))
        .map(|n| n as u8)
}

/// What the helper's ops take to reach `d`: its `udid`, or an emulator's `grpc` and `token`.
pub(super) fn target(d: &super::simctl::Device) -> Result<Value, String> {
    if !d.android() {
        return Ok(json!({"udid": d.udid}));
    }
    let serial = d.serial.as_deref().ok_or("The emulator isn't running.")?;
    let (port, token) = grpc(serial).ok_or("The emulator's gRPC port isn't open yet.")?;
    Ok(json!({"grpc": format!("127.0.0.1:{port}"), "token": token}))
}

/// The running emulator's gRPC token: another emulator on the serial has another.
pub(super) fn token(serial: &str) -> Option<String> {
    grpc(serial).map(|(_, t)| t)
}

/// A running emulator's gRPC port and token, from its discovery ini (`-grpc-use-token`).
fn grpc(serial: &str) -> Option<(u16, String)> {
    let text = running(serial)?;
    Some((
        android::ini(&text, "grpc.port")?.parse().ok()?,
        android::ini(&text, "grpc.token")?,
    ))
}

/// The AVD a running emulator says it is, from its discovery ini: `avd.id`, as `avd.name` is the
/// display name where the AVD has one ("Pixel 10" for Brigadier_Pixel_10).
fn avd_of(serial: &str) -> Option<String> {
    let text = running(serial)?;
    android::ini(&text, "avd.id").or_else(|| android::ini(&text, "avd.name"))
}

/// The discovery ini of the emulator at `serial`.
fn running(serial: &str) -> Option<String> {
    let console = serial.strip_prefix("emulator-")?;
    let dir = match std::env::consts::OS {
        "macos" => PathBuf::from(std::env::var_os("HOME")?).join("Library/Caches/TemporaryItems"),
        "linux" => std::env::var_os("XDG_RUNTIME_DIR").map_or(std::env::temp_dir(), PathBuf::from),
        // Android Studio reads Windows emulator discovery files under Local AppData's Temp.
        "windows" => std::env::var_os("LOCALAPPDATA")
            .map_or(std::env::temp_dir(), |d| PathBuf::from(d).join("Temp")),
        _ => std::env::temp_dir(),
    };
    let ini = android::ini;
    fs::read_dir(dir.join("avd/running"))
        .ok()?
        .filter_map(Result::ok)
        .find_map(|e| {
            let text = fs::read_to_string(e.path()).ok()?;
            (ini(&text, "port.serial")? == console).then_some(text)
        })
}
