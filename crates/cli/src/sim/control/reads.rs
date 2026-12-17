//! What an Android emulator reads back after `sim set` (set.rs): each condition from the device's
//! own dumps and providers, never from the call having returned.

use crate::sim::android;
use serde_json::{Value, json};
use std::thread;
use std::time::{Duration, Instant};

/// What the emulator's GPS reports after a place was sent to it: apps asking for the location get it.
pub(super) fn gps(grpc: &dyn Fn(&str, Value) -> Result<Value, String>, what: &str) -> String {
    thread::sleep(Duration::from_millis(300));
    match grpc("gps", json!({})) {
        Ok(g) => format!(
            "Done: {what}; the emulator's GPS reports {:.5},{:.5}.",
            g["lat"].as_f64().unwrap_or(0.0),
            g["lon"].as_f64().unwrap_or(0.0)
        ),
        Err(_) => format!("Sent: {what}; the emulator's GPS didn't read back."),
    }
}

/// The enrolled fingerprints, and the accepted and rejected tries so far (`dumpsys fingerprint`).
pub(super) fn prints(s: &str) -> Option<(u64, u64, u64)> {
    let out = android::shell(s, &["dumpsys", "fingerprint"], 10).ok()?;
    let n = |k: &str| {
        (out.split(&format!("\"{k}\":")).skip(1))
            .filter_map(|v| v.split([',', '}']).next()?.trim().parse::<u64>().ok())
            .sum()
    };
    Some((n("count"), n("accept"), n("reject")))
}

/// "50%, charging" from `dumpsys battery`.
pub(super) fn battery(s: &str) -> Result<String, String> {
    let out = android::shell(s, &["dumpsys", "battery"], 10)?;
    let get = |k: &str| {
        out.lines()
            .find_map(|l| l.trim().strip_prefix(&format!("{k}: ")).map(str::to_string))
    };
    let level = get("level").ok_or("dumpsys battery has no level.")?;
    let status = match get("status").as_deref() {
        Some("2") => "charging",
        Some("3") => "discharging",
        Some("4") => "not charging",
        Some("5") => "full",
        _ => "status unknown",
    };
    Ok(format!("{level}%, {status}"))
}

/// The status bar's bars, 0 to 4, as SystemUI's mobile signal shows them: on emulator 37 the
/// telephony registry's strengths read invalid.
pub(super) fn signal(s: &str) -> Option<String> {
    let out = android::shell(
        s,
        &["dumpsys", "activity", "service", "com.android.systemui"],
        15,
    )
    .ok()?;
    let at = out.find("MobileSignalController")?;
    let line = out[at..]
        .lines()
        .find(|l| l.trim().starts_with("Current State:"))?;
    let level = line.split("level=").nth(1)?.chars().next()?;
    level.is_ascii_digit().then(|| level.to_string())
}

/// idle, ringing or offhook, from the telephony registry.
pub(super) fn call(s: &str) -> Option<String> {
    let n = telephony(s, "mCallState")?;
    Some(
        match n.as_str() {
            "0" => "idle",
            "1" => "ringing",
            "2" => "offhook",
            _ => return None,
        }
        .into(),
    )
}

/// A value from the telephony registry, as `mCallState=0`.
pub(super) fn telephony(s: &str, key: &str) -> Option<String> {
    let out = android::shell(s, &["dumpsys", "telephony.registry"], 10).ok()?;
    out.lines()
        .find_map(|l| l.trim().strip_prefix(&format!("{key}=")))
        .map(|v| v.trim().to_string())
}

/// The newest message in the inbox: its row id, sender and text.
pub(super) fn inbox(s: &str) -> Option<(u64, String, String)> {
    let q = [
        "content",
        "query",
        "--uri",
        "content://sms/inbox",
        "--projection",
        "_id:address:body",
        "--sort",
        "_id DESC",
    ];
    let out = android::shell(s, &q, 10).ok()?;
    // "Row: 0 _id=12, address=5551234, body=hello, world": the body last, commas and all.
    let at = out.find("Row: 0 ")?;
    let row = out[at..].trim_start_matches("Row: 0 ");
    let id = row
        .strip_prefix("_id=")?
        .split(',')
        .next()?
        .trim()
        .parse()
        .ok()?;
    let (head, body) = row.split_once(", body=")?;
    let from = head.split("address=").nth(1)?.trim();
    // A body's own newlines go on to the next line, up to the next row; its spaces are its own,
    // and only the row's line ending goes.
    let body = body.split("\nRow: ").next()?;
    let body = body.strip_suffix('\n').unwrap_or(body);
    let body = body.strip_suffix('\r').unwrap_or(body);
    Some((id, from.to_string(), body.to_string()))
}

/// The device's committed state's name (`dumpsys device_state`): CLOSED, HALF_OPENED, OPENED.
pub(super) fn posture(s: &str) -> Option<String> {
    let out = android::shell(s, &["dumpsys", "device_state"], 10).ok()?;
    let line = out
        .lines()
        .find(|l| l.trim().starts_with("mCommittedState="))?;
    Some(line.split("name='").nth(1)?.split('\'').next()?.to_string())
}

/// The trim level Android recorded for the package's own process (the one named as the package),
/// not another of its processes.
pub(super) fn trimmed(s: &str, package: &str) -> Option<u32> {
    let out = android::shell(s, &["dumpsys", "activity", "processes", package], 10).ok()?;
    // Each record from its "ProcessRecord{hash pid:name/uid}" to the next.
    out.split("ProcessRecord{").skip(1).find_map(|rec| {
        let head = rec.split('}').next()?;
        let name = head.split(':').nth(1)?.split('/').next()?;
        if name != package {
            return None;
        }
        rec.split("trimMemoryLevel=")
            .nth(1)?
            .split_whitespace()
            .next()?
            .parse()
            .ok()
    })
}

/// Whether the media stream plays aloud: Android's mute, as its volume panel's, is the Sound switch.
pub(super) fn sound(s: &str) -> Option<bool> {
    let out = android::shell(s, &["cmd", "audio", "is-stream-mute", "3"], 10).ok()?;
    Some(out.trim() == "false")
}

pub(super) fn read(ok: bool, now: &str) -> String {
    match ok {
        true => format!("Done: {now}."),
        false => format!("Sent: asked for it, but {now}."),
    }
}

pub(super) fn onoff(v: Option<bool>) -> &'static str {
    match v {
        Some(true) => "on",
        Some(false) => "off",
        None => "unread",
    }
}

/// The first read that's `done`, else the last at `secs`.
pub(super) fn settle<T>(read: impl Fn() -> T, done: impl Fn(&T) -> bool, secs: u64) -> T {
    let until = Instant::now() + Duration::from_secs(secs);
    loop {
        let now = read();
        if done(&now) || Instant::now() > until {
            return now;
        }
        thread::sleep(Duration::from_millis(250));
    }
}
