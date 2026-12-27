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
            .ok_or_else(|| super::wrong(&format!("Not sent: give {what}."), w.verb))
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
            let p = records::install(data, me, d, apk)?.ok_or("The installed package couldn't be verified.")?;
            Ok(format!("Done: installed {p} on {}; brigadier sim launch {p} next.", d.name))
        }
        "launch" => {
            let id = records::launch_id(data, here, me, d, arg(0, "the package or .apk path")?)?;
            let p = id.as_ref();
            let armed = screen::arm(data, here, d).slow();
            if let std::borrow::Cow::Owned(id) = &id {
                records::installed_launch_ready(here, d, id)?;
            }
            let pid = android::launch(s, p)?;
            super::tail::launched(data, d, p);
            // Not running yet the moment `am start` returns, on a slow boot.
            let pid = if pid.is_empty() { "not read yet".into() } else { pid };
            let front = |sc: &Screen| !sc.items.is_empty() && sc.app == p;
            let sc = screen::settled(data, here, me, d, Duration::from_secs(10), armed, Some(&front));
            if let Some(sent) = sc.blind(&format!("launched {p} (pid {pid})")) {
                return Ok(sent);
            }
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
            let before = screen::before_any(data, here, me, d, w.batch);
            let armed = screen::arm(data, here, d).slow();
            android::open(s, url)?;
            act::after(data, here, me, d, before, w, &format!("opened {url}"), None, armed)
        }
        "snapshot" => screen::snapshot(&d.name, &screen::read(data, here, me, d)?, w.get("--interactive").is_some(), w.get("--query"), w.get("--ids").is_some()),
        "tap" | "double-tap" | "swipe" | "pinch" | "twist" | "type" | "key" | "alert" => {
            act::act(data, here, me, d, w)
        }
        "set" => super::control::set(data, here, d, &w.rest),
        "screenshot" => {
            let file = act::screenshot_file(data, me)?;
            android::screenshot(s, &file)?;
            Ok(act::saved(&file))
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
            if super::control::place(at).is_none() {
                return Err("Not sent: an emulator's location is set as lat,lon (each a number on Earth); it can't be cleared.".into());
            }
            // As `set location`, read back from the GPS.
            super::control::set(data, here, d, &["location", at])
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
    let avd = avd_of(serial).or_else(|| android::avd_name(serial));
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
    if let Ok(t) = target(data, d) {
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
pub(super) fn target(data: &Path, d: &super::simctl::Device) -> Result<Value, String> {
    if !d.android() {
        return Ok(json!({"udid": d.udid}));
    }
    let serial = d.serial.as_deref().ok_or("The emulator isn't running.")?;
    let (port, token) = grpc(data, serial).ok_or(NO_GRPC)?;
    Ok(json!({"grpc": format!("127.0.0.1:{port}"), "token": token}))
}

const NO_GRPC: &str = "This emulator has no gRPC Brigadier can reach: it was started without `-grpc`, or its token is lost. Shut it down and boot it from Brigadier.";

/// The live view's: `target`, else an emulator's adb serial, streamed and pressed over adb (the
/// helper's adb.rs). `grpc` is null, so it goes to the Android helper as gRPC's would.
pub(super) fn view(data: &Path, d: &super::simctl::Device) -> Result<Value, String> {
    target(data, d).or_else(|e| if d.android() { adb_view(d) } else { Err(e) })
}

pub(super) fn adb_view(d: &Device) -> Result<Value, String> {
    let serial = d.serial.as_deref().ok_or("The emulator isn't running.")?;
    Ok(json!({"grpc": null, "adb": android::adb_exe()?, "serial": serial}))
}

/// Which emulator runs at `serial` now: its pid.
pub(super) fn which(data: &Path, serial: &str) -> Option<u32> {
    found(serial)
        .map(|(pid, _)| pid)
        .or_else(|| kept(data, serial).map(|r| r.0))
}

/// A running emulator's gRPC port and token (empty where it serves without one). From its
/// discovery ini, Brigadier's record, or the command line when it asks for no authentication.
pub(super) fn grpc(data: &Path, serial: &str) -> Option<(u16, String)> {
    let Some((pid, text)) = found(serial) else {
        return kept(data, serial).map(|(_, port, token)| (port, token));
    };
    let kept = kept(data, serial);
    if let Some((port, token)) = text.as_deref().and_then(discovered_grpc) {
        if !kept.is_some_and(|(p, n, t)| (p, n, t.as_str()) == (pid, port, token.as_str())) {
            keep(data, serial, pid, port, &token);
        }
        return Some((port, token));
    }
    if let Some((_, port, token)) = kept.filter(|r| r.0 == pid) {
        return Some((port, token));
    }
    let ini = |k| android::ini(text.as_deref()?, k);
    let args = brigadier_frames::procs::args(pid.try_into().ok()?)
        .map(|(args, _)| args)
        .or_else(|| {
            Some(
                ini("cmdline")?
                    .split_whitespace()
                    .map(String::from)
                    .collect(),
            )
        })?;
    if args
        .iter()
        .any(|a| a.starts_with("-grpc-use-") || a.starts_with("-grpc-tls"))
    {
        return None;
    }
    let port = ini("grpc.port")
        .and_then(|p| p.parse().ok())
        .or_else(|| args.windows(2).find(|a| a[0] == "-grpc")?[1].parse().ok())?;
    if port == 0 {
        return None;
    }
    keep(data, serial, pid, port, "");
    Some((port, String::new()))
}

fn discovered_grpc(text: &str) -> Option<(u16, String)> {
    let port = android::ini(text, "grpc.port")?.parse().ok()?;
    let token = android::ini(text, "grpc.token")?;
    (port != 0 && !token.is_empty()).then_some((port, token))
}

/// Each serial's current emulator, identified by its PID and process start time.
fn record(data: &Path, serial: &str) -> Option<PathBuf> {
    let console: u16 = serial.strip_prefix("emulator-")?.parse().ok()?;
    Some(data.join(format!("sim-records/grpc/{console}")))
}

fn keep(data: &Path, serial: &str, pid: u32, port: u16, token: &str) {
    let Some(file) = record(data, serial) else {
        return;
    };
    let Some(process) = brigadier_frames::procs::info(pid as i32) else {
        return;
    };
    let line = format!("{pid} {} {port} {token}", process.start_us);
    let _ = fs::create_dir_all(file.parent().unwrap_or(&file));
    let _ = brigadier_core::write_atomic(&file, line.as_bytes());
}

fn kept(data: &Path, serial: &str) -> Option<(u32, u16, String)> {
    let text = fs::read_to_string(record(data, serial)?).ok()?;
    let mut fields = text.splitn(4, ' ');
    let pid: u32 = fields.next()?.parse().ok()?;
    brigadier_frames::procs::same(pid.try_into().ok()?, fields.next()?.parse().ok()?)?;
    Some((
        pid,
        fields.next()?.parse().ok()?,
        fields.next()?.to_string(),
    ))
}

/// The AVD a running emulator says it is, from its discovery ini: `avd.id`, as `avd.name` is the
/// display name where the AVD has one ("Pixel 10" for Brigadier_Pixel_10).
fn avd_of(serial: &str) -> Option<String> {
    let text = found(serial)?.1?;
    android::ini(&text, "avd.id").or_else(|| android::ini(&text, "avd.name"))
}

/// The emulator at `serial`: its pid and its discovery ini's text, if there still is one. The ini
/// is under the HOME it started with, which another Brigadier or a tool may have set elsewhere: the
/// emulator's console says where.
fn found(serial: &str) -> Option<(u32, Option<String>)> {
    let (pid, text) = if let Some((pid, text)) = running(serial) {
        (pid, Some(text))
    } else {
        let said = android::adb(&["-s", serial, "emu", "avd", "discoverypath"], 10).ok()?;
        let path = PathBuf::from(said.lines().next()?.trim());
        (pid_of(&path)?, fs::read_to_string(path).ok())
    };
    Some((pid, text))
}

fn pid_of(ini: &Path) -> Option<u32> {
    ini.file_stem()?
        .to_str()?
        .strip_prefix("pid_")?
        .parse()
        .ok()
}

/// The discovery ini in this HOME of the emulator at `serial`, and its pid.
fn running(serial: &str) -> Option<(u32, String)> {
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
            let pid = pid_of(&e.path())?;
            (ini(&text, "port.serial")? == console
                && brigadier_frames::procs::info(pid.try_into().ok()?).is_some_and(|p| !p.zombie))
            .then_some((pid, text))
        })
}
