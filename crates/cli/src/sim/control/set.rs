//! `brigadier sim set <what> <value…>` and the menus' `sim_control {control: "set", what, value}`:
//! one dispatcher for every device condition, as Android Studio's Extended Controls set them. Each
//! answers what the device reads after it, never only that the call went.

use super::reads::{battery, call, gps, inbox, posture, prints, signal, telephony, trimmed};
use super::route;
use crate::sim::simctl::Device;
use crate::sim::{android, droid, helper, lock};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

/// Each platform's names (help.txt lists them).
pub(super) const ANDROID: [&str; 14] = [
    "location",
    "route",
    "biometric",
    "text-size",
    "battery",
    "signal",
    "data",
    "wifi",
    "airplane",
    "call",
    "sms",
    "sensor",
    "posture",
    "trim-memory",
];
/// By device, the number its last call came from: a hangup names it.
static CALLED: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);
pub(super) const IOS: [&str; 7] = [
    "location",
    "route",
    "biometric",
    "text-size",
    "memory",
    "contrast",
    "reduce-motion",
];

pub(in crate::sim) fn set(
    data: &Path,
    here: &dyn Fn() -> bool,
    d: &Device,
    args: &[&str],
) -> Result<String, String> {
    let (what, value) = args
        .split_first()
        .ok_or("Not sent: set <what> <value…>: brigadier sim --help.")?;
    let what = *what;
    let (mine, other) = match d.android() {
        true => (&ANDROID[..], "Android"),
        false => (&IOS[..], "iOS"),
    };
    if !ANDROID.contains(&what) && !IOS.contains(&what) {
        return Err(format!(
            "Not sent: there's no condition {what} to set: brigadier sim --help."
        ));
    }
    // `biometric enrolled` is iOS's alone, as is any name this platform lacks.
    let enrolled = value.first() == Some(&"enrolled");
    if !mine.contains(&what) || (d.android() && what == "biometric" && enrolled) {
        let name = if enrolled { "biometric enrolled" } else { what };
        return Err(format!("Not sent: {name} isn't on {other}."));
    }
    match &d.serial {
        Some(s) if d.android() => droid(data, here, d, s, what, value),
        _ => super::ios::set(data, here, d, what, value),
    }
}

fn droid(
    data: &Path,
    here: &dyn Fn() -> bool,
    d: &Device,
    s: &str,
    what: &str,
    value: &[&str],
) -> Result<String, String> {
    let usage = |u: &str| format!("Not sent: set {what} {u}.");
    let first = value.first().copied().unwrap_or("");
    let sh = |args: &[&str]| android::shell(s, args, 30);
    let grpc = |op: &str, mut req: Value| {
        let t = droid::target(d)?;
        req["op"] = op.into();
        req["grpc"] = t["grpc"].clone();
        req["token"] = t["token"].clone();
        helper::call(data, here, req, Duration::from_secs(15)).map_err(|e| {
            match e.starts_with("Not sent") {
                true => e,
                false => format!("Not sent: {e}"),
            }
        })
    };
    let on = || match first {
        "on" => Ok(true),
        "off" => Ok(false),
        _ => Err(usage("on|off")),
    };
    match what {
        "location" => {
            if first == "clear" {
                return Err("Not sent: an emulator's GPS can't be cleared: set another place (a route stops with set route stop).".into());
            }
            let (lat, lon) = route::place(first).ok_or(usage("<lat,lon>"))?;
            route::stop(&d.udid);
            android::location(s, &lat.to_string(), &lon.to_string())?;
            Ok(gps(&grpc, &format!("the location {first}")))
        }
        "route" => {
            if first == "stop" {
                return Ok(match route::stop(&d.udid) {
                    true => gps(&grpc, "the route stopped").replace("reports", "stays at"),
                    false => "Done: no route was running.".into(),
                });
            }
            let text =
                std::fs::read_to_string(first).map_err(|e| format!("Not sent: {first}: {e}."))?;
            let points = route::points(&text, first)?;
            let n = points.len();
            route::start(&d.udid, s, points).map_err(|e| {
                if e.contains("no points") {
                    format!("Not sent: {first} has no GPX or KML points.")
                } else {
                    e
                }
            })?;
            Ok(gps(
                &grpc,
                &format!(
                    "replaying {n} points from {first}, one a second (about {} min)",
                    n.div_ceil(60)
                ),
            ))
        }
        "biometric" => {
            let id = match first {
                "match" => 1,
                "nomatch" => 7,
                _ => return Err(usage("match|nomatch")),
            };
            let was = prints(s);
            grpc("fingerprint", json!({"touch": id}))?;
            let now = settle(|| prints(s), |now| *now != was, 2);
            Ok(match (was, now) {
                (Some((0, ..)), _) | (None, None) if first == "match" => format!(
                    "Sent: touched the sensor with finger {id}, but no fingerprint is enrolled: enrol one in Settings › Security first; the emulator's touch is finger 1."
                ),
                (Some((_, a, _)), Some((_, a2, _))) if a2 > a => {
                    format!("Done: the device accepted finger {id}.")
                }
                (Some((_, _, r)), Some((_, _, r2))) if r2 > r => {
                    format!("Done: the device rejected finger {id}.")
                }
                _ => format!(
                    "Sent: touched the sensor with finger {id}; nothing was asking for a fingerprint, so the device counted no try."
                ),
            })
        }
        "text-size" => {
            let scale: f64 = first
                .parse()
                .ok()
                .filter(|v| (0.5..=3.0).contains(v))
                .ok_or(usage("<scale> (1 is normal, 0.85 to 2 as Android offers)"))?;
            sh(&[
                "settings",
                "put",
                "system",
                "font_scale",
                &scale.to_string(),
            ])?;
            let now = sh(&["settings", "get", "system", "font_scale"])?;
            Ok(read(
                now.trim().parse::<f64>().ok() == Some(scale),
                &format!("the text size is {}", now.trim()),
            ))
        }
        "battery" => {
            // Either or both (the charger alone keeps the level); plugged in reads charging or full.
            let words = usage("[0-100] [charging|unplugged]");
            let (level, rest) = match first.parse::<i64>() {
                Ok(l) if (0..=100).contains(&l) => (Some(l), &value[1..]),
                Ok(_) => return Err(words),
                Err(_) => (None, value),
            };
            let charging = match rest {
                ["charging"] => Some(true),
                ["unplugged"] => Some(false),
                [] if level.is_some() => None,
                _ => return Err(words),
            };
            grpc("battery", json!({"level": level, "charging": charging}))?;
            let w = level.map(|l| format!("{l}%"));
            let is = |b: &str| {
                let plugged = b.ends_with(", charging") || b.ends_with(", full");
                w.as_ref().is_none_or(|l| b.starts_with(l)) && charging.is_none_or(|c| c == plugged)
            };
            let now = settle(|| battery(s).ok(), |b| b.as_deref().is_some_and(is), 3);
            let ok = now.as_deref().is_some_and(is);
            let now = now.map_or("didn't read back".into(), |b| format!("reads {b}"));
            Ok(read(ok, &format!("the battery {now}")))
        }
        "signal" => {
            let n: u8 = first
                .parse()
                .ok()
                .filter(|n| *n <= 4)
                .ok_or(usage("<0-4>"))?;
            console(s, &["gsm", "signal-profile", first])?;
            // The modem passes it on at its next update, every 15 s.
            let now = settle(|| signal(s), |now| *now == Some(n.to_string()), 30);
            let ok = now.as_deref() == Some(&n.to_string());
            Ok(match ok {
                true => format!("Done: the status bar shows {n} of 4 bars."),
                false => format!(
                    "Sent: signal profile {n}, but after 30 s the status bar shows {} of 4 bars: the emulator's modem moves its signal in steps, so read it again later.",
                    now.as_deref().unwrap_or("no")
                ),
            })
        }
        "data" | "wifi" => {
            let on = on()?;
            let svc = if what == "data" { "data" } else { "wifi" };
            sh(&["svc", svc, if on { "enable" } else { "disable" }])?;
            // Data as the modem's connection reads (2 connected, 0 not); with airplane mode or no
            // service the switch can be on and the data not connected, which the answer says.
            let state = |s: &str| match what {
                "data" => telephony(s, "mDataConnectionState").map(|v| v == "2"),
                _ => android::shell(s, &["cmd", "wifi", "status"], 10)
                    .ok()
                    .map(|v| v.contains("Wifi is enabled")),
            };
            let now = settle(|| state(s), |now| *now == Some(on), 10);
            let now_words = match (what, now) {
                ("data", Some(true)) => "mobile data is connected".to_string(),
                ("data", Some(false)) => {
                    let plane = sh(&["cmd", "connectivity", "airplane-mode"])
                        .is_ok_and(|v| v.trim() == "enabled");
                    match plane {
                        true => "mobile data isn't connected: airplane mode is on".into(),
                        false => "mobile data isn't connected".into(),
                    }
                }
                ("data", None) => "mobile data's connection didn't read".into(),
                _ => format!("Wi-Fi reads {}", onoff(now)),
            };
            Ok(read(now == Some(on), &now_words))
        }
        "airplane" => {
            let on = on()?;
            sh(&[
                "cmd",
                "connectivity",
                "airplane-mode",
                if on { "enable" } else { "disable" },
            ])?;
            let now = settle(
                || {
                    sh(&["cmd", "connectivity", "airplane-mode"])
                        .ok()
                        .map(|v| v.trim() == "enabled")
                },
                |now| *now == Some(on),
                5,
            );
            Ok(read(
                now == Some(on),
                &format!("airplane mode reads {}", onoff(now)),
            ))
        }
        "call" => {
            let hangup = first == "hangup";
            if !hangup
                && (first.is_empty() || !first.chars().all(|c| c.is_ascii_digit() || c == '+'))
            {
                return Err(usage("<number>|hangup"));
            }
            if hangup && call(s).as_deref() == Some("idle") {
                return Ok("Sent: hangup, but there was no call to end.".into());
            }
            // A hangup names the call's number: the modem's list's, else the one this device was
            // last called from here (the modem's list leaves out calls made through gRPC).
            let number = match hangup {
                true => console(s, &["gsm", "list"])
                    .ok()
                    .and_then(|l| listed(&l))
                    .or_else(|| lock(&CALLED).as_ref().and_then(|c| c.get(&d.udid).cloned()))
                    .ok_or("Not sent: hangup, but the call's number isn't known here: end it in the phone app.")?,
                false => first.to_string(),
            };
            let got = grpc(
                "phone",
                json!({"action": if hangup { "hangup" } else { "call" }, "number": number}),
            )?;
            let r = got["response"].as_str().unwrap_or("");
            if r == "InvalidAction" && hangup {
                return Ok(match call(s).as_deref() {
                    Some("idle") => "Sent: hangup, but there was no call to end.".into(),
                    now => format!(
                        "Sent: hangup of {number}, but the modem has no call from it and the phone is still {}: end it in the phone app.",
                        now.unwrap_or("unread")
                    ),
                });
            }
            if r != "OK" {
                return Err(format!("Not sent: the emulator's modem answered {r}."));
            }
            if !hangup {
                lock(&CALLED)
                    .get_or_insert_default()
                    .insert(d.udid.clone(), number);
            }
            let want = if hangup { "idle" } else { "ringing" };
            let now = settle(|| call(s), |now| now.as_deref() == Some(want), 5);
            Ok(read(
                now.as_deref() == Some(want),
                &format!("the phone is {}", now.as_deref().unwrap_or("unread")),
            ))
        }
        "sms" => {
            let text = value.get(1..).map(|t| t.join(" ")).unwrap_or_default();
            if first.is_empty() || text.is_empty() {
                return Err(usage("<from> \"<text>\""));
            }
            let last = inbox(s).map_or(0, |m| m.0);
            let got = grpc("sms", json!({"from": first, "text": text}))?;
            let r = got["response"].as_str().unwrap_or("");
            if r != "OK" {
                return Err(format!("Not sent: the emulator's modem answered {r}."));
            }
            // A new row, from that sender (as digits: the modem may add a +), with that text.
            let digits = |a: &str| a.chars().filter(char::is_ascii_digit).collect::<String>();
            let row = settle(
                || {
                    inbox(s).filter(|(id, from, body)| {
                        *id > last && digits(from).ends_with(&digits(first)) && *body == text
                    })
                },
                Option::is_some,
                5,
            );
            Ok(match row {
                Some((_, from, body)) => {
                    format!("Done: the message is in the inbox: from {from}, \"{body}\".")
                }
                None => "Sent: the message, but the inbox doesn't show it yet.".into(),
            })
        }
        "sensor" => {
            // Every field a number, none left out (the helper checks how many the sensor takes).
            let v: Option<Vec<f64>> = (value.get(1).unwrap_or(&"").split(','))
                .map(|v| v.trim().parse().ok().filter(|v: &f64| v.is_finite()))
                .collect();
            let (false, Some(v)) = (first.is_empty() || value.len() > 2, v) else {
                return Err(usage(
                    "<name> <x,y,z> (a number each, as many as the sensor takes)",
                ));
            };
            let got = grpc("sensor", json!({"sensor": first, "value": v}))?;
            let now: Vec<f64> = (got["value"].as_array().into_iter().flatten())
                .filter_map(Value::as_f64)
                .collect();
            let ok = now.len() >= v.len() && v.iter().zip(&now).all(|(a, b)| (a - b).abs() < 0.01);
            let shown: Vec<String> = now.iter().map(|x| format!("{x:.2}")).collect();
            Ok(read(
                ok,
                &format!("the {first} sensor reads {}", shown.join(",")),
            ))
        }
        "posture" => {
            if !["closed", "half", "open"].contains(&first) {
                return Err(usage("closed|half|open"));
            }
            let size = grpc("posture", json!({"posture": first}))?;
            let want = match first {
                "closed" => "CLOSED",
                "half" => "HALF_OPENED",
                _ => "OPENED",
            };
            let now = settle(|| posture(s), |now| now.as_deref() == Some(want), 3);
            Ok(read(
                now.as_deref() == Some(want),
                &format!(
                    "the device's state is {}; its screen is {:.0}×{:.0}",
                    now.as_deref().unwrap_or("unread"),
                    size["w"].as_f64().unwrap_or(0.0),
                    size["h"].as_f64().unwrap_or(0.0)
                ),
            ))
        }
        "trim-memory" => {
            let level = value
                .get(1)
                .map(|l| l.to_uppercase().replace('-', "_"))
                .unwrap_or_default();
            if first.is_empty()
                || ![
                    "RUNNING_LOW",
                    "RUNNING_CRITICAL",
                    "HIDDEN",
                    "RUNNING_MODERATE",
                    "BACKGROUND",
                    "MODERATE",
                    "COMPLETE",
                ]
                .contains(&level.as_str())
            {
                return Err(usage("<package> running-low|running-critical|hidden"));
            }
            let out = sh(&["am", "send-trim-memory", first, &level]).map_err(|e| {
                match (e.contains("Exception"), trimmed(s, first)) {
                    // Android takes no lower level than the process has now.
                    (true, Some(n)) => format!(
                        "Not sent: Android refused: {first}'s trim level is {n} already, and Android sets none lower than the one it has."
                    ),
                    (true, None) => format!("Not sent: Android refused: {e}"),
                    _ => format!("Not sent: {first} has no running process to tell."),
                }
            })?;
            if let Some(e) = out
                .lines()
                .find(|l| l.contains("Error") || l.contains("Unknown"))
            {
                return Err(format!("Not sent: {}", e.trim()));
            }
            // The level's number, as ComponentCallbacks2 has it.
            let want = match level.as_str() {
                "RUNNING_MODERATE" => 5,
                "RUNNING_LOW" => 10,
                "RUNNING_CRITICAL" => 15,
                "HIDDEN" => 20,
                "BACKGROUND" => 40,
                "MODERATE" => 60,
                _ => 80,
            };
            Ok(match trimmed(s, first) {
                Some(n) if n == want => format!(
                    "Done: {first} was told memory is {level}; Android records its trim level as {n}."
                ),
                Some(n) => format!(
                    "Sent: {level} ({want}) to {first}, but Android records its trim level as {n}."
                ),
                None => format!("Sent: {level} to {first}; its trim level didn't read back."),
            })
        }
        _ => Err(format!("Not sent: set {what} isn't on Android.")),
    }
}

fn read(ok: bool, now: &str) -> String {
    match ok {
        true => format!("Done: {now}."),
        false => format!("Sent: asked for it, but {now}."),
    }
}

fn onoff(v: Option<bool>) -> &'static str {
    match v {
        Some(true) => "on",
        Some(false) => "off",
        None => "unread",
    }
}

/// The first read that's `done`, else the last at `secs`.
fn settle<T>(read: impl Fn() -> T, done: impl Fn(&T) -> bool, secs: u64) -> T {
    let until = Instant::now() + Duration::from_secs(secs);
    loop {
        let now = read();
        if done(&now) || Instant::now() > until {
            return now;
        }
        thread::sleep(Duration::from_millis(250));
    }
}

/// The number of the modem's first call (`gsm list`: "inbound from 5551234 : ringing").
fn listed(list: &str) -> Option<String> {
    list.lines().find_map(|l| {
        let n = l
            .split_whitespace()
            .find(|w| w.chars().all(|c| c.is_ascii_digit() || c == '+'))?;
        (l.contains("from") || l.contains("to")).then(|| n.to_string())
    })
}

fn console(s: &str, args: &[&str]) -> Result<String, String> {
    let mut all = vec!["-s", s, "emu"];
    all.extend_from_slice(args);
    let out = android::adb(&all, 15)?;
    match out.lines().find(|l| l.starts_with("KO")) {
        Some(ko) => Err(format!("Not sent: the emulator's console said {ko}.")),
        None => Ok(out),
    }
}
