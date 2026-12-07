//! What an Android emulator reads back after `sim set` (set.rs): each condition from the device's
//! own dumps and providers, never from the call having returned.

use crate::sim::android;
use serde_json::{Value, json};
use std::thread;
use std::time::Duration;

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

/// The newest message in the inbox, as its sender and text.
pub(super) fn inbox(s: &str) -> Option<String> {
    let q = [
        "content",
        "query",
        "--uri",
        "content://sms/inbox",
        "--projection",
        "address:body",
        "--sort",
        "date DESC",
    ];
    let out = android::shell(s, &q, 10).ok()?;
    out.lines()
        .find(|l| l.starts_with("Row: 0"))
        .map(|l| l.trim_start_matches("Row: 0 ").to_string())
}

/// The device's committed state's name (`dumpsys device_state`): CLOSED, HALF_OPENED, OPENED.
pub(super) fn posture(s: &str) -> Option<String> {
    let out = android::shell(s, &["dumpsys", "device_state"], 10).ok()?;
    let line = out
        .lines()
        .find(|l| l.trim().starts_with("mCommittedState="))?;
    Some(line.split("name='").nth(1)?.split('\'').next()?.to_string())
}

/// The trim level Android recorded for the package's process.
pub(super) fn trimmed(s: &str, package: &str) -> Option<String> {
    let out = android::shell(s, &["dumpsys", "activity", "processes", package], 10).ok()?;
    out.split("trimMemoryLevel=")
        .nth(1)?
        .split_whitespace()
        .next()
        .map(String::from)
}
