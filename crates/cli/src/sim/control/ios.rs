//! `sim set` on an iOS Simulator (set.rs has the names): simctl where it has the condition, the
//! helper's private calls for biometrics and a memory warning. Each answers what simctl or the
//! device's own defaults read after it; where nothing reads back, it says so.

use super::route;
use crate::sim::helper;
use crate::sim::simctl::{self, Device};
use serde_json::{Value, json};
use std::path::Path;
use std::process::Command;
use std::time::Duration;

/// Dynamic Type's sizes as simctl names them, with UIKit's body text size at each (17 is Large, the
/// default), so `text-size <scale>` takes the nearest, as Android's font scale.
const SIZES: [(&str, f64); 12] = [
    ("extra-small", 14.0),
    ("small", 15.0),
    ("medium", 16.0),
    ("large", 17.0),
    ("extra-large", 19.0),
    ("extra-extra-large", 21.0),
    ("extra-extra-extra-large", 23.0),
    ("accessibility-medium", 28.0),
    ("accessibility-large", 33.0),
    ("accessibility-extra-large", 40.0),
    ("accessibility-extra-extra-large", 47.0),
    ("accessibility-extra-extra-extra-large", 53.0),
];
/// simctl's own location scenarios (`simctl location <udid> list`).
const SCENARIOS: [&str; 4] = ["City Run", "City Bicycle Ride", "Freeway Drive", "Apple"];

pub(super) fn set(
    data: &Path,
    here: &dyn Fn() -> bool,
    d: &Device,
    what: &str,
    value: &[&str],
) -> Result<String, String> {
    let u = d.udid.as_str();
    let usage = |w: &str| format!("Not sent: set {what} {w}.");
    let first = value.first().copied().unwrap_or("");
    let sim = |args: &[&str]| simctl::run(args, 30).map_err(|e| format!("Not sent: {e}"));
    let private = |req: Value| {
        helper::call(data, here, req, Duration::from_secs(10))
            .map(drop)
            .map_err(|e| format!("Not sent: {e}"))
    };
    let on = || match first {
        "on" => Ok(true),
        "off" => Ok(false),
        _ => Err(usage("on|off")),
    };
    match what {
        "biometric" => {
            let face = face_id(u);
            let kind = if face { "Face ID" } else { "Touch ID" };
            // agent-device's app-settings.ts and AppleSimulatorUtils post these; neither simctl nor Apple names them.
            if first == "enrolled" {
                let on = match value.get(1).copied() {
                    Some("on") => true,
                    Some("off") => false,
                    _ => return Err(usage("enrolled on|off")),
                };
                let name = "com.apple.BiometricKit.enrollmentChanged";
                private(json!({"op": "notify", "udid": u, "name": name, "state": on as u8}))?;
                let now = notified(u, name);
                return Ok(match now.as_deref() {
                    Some(n) if (n == "1") == on => format!(
                        "Done: {kind} is {}enrolled (the device's enrollment state reads {n}).",
                        if on { "" } else { "not " }
                    ),
                    n => format!(
                        "Sent: {kind} enrollment {}, but its state reads {}.",
                        if on { "on" } else { "off" },
                        n.unwrap_or("nothing")
                    ),
                });
            }
            let result = match first {
                "match" | "nomatch" => first,
                _ => return Err(usage("match|nomatch|enrolled on|off")),
            };
            let sensor = if face { "pearl" } else { "fingerTouch" };
            let name = format!("com.apple.BiometricKit_Sim.{sensor}.{result}");
            private(json!({"op": "notify", "udid": u, "name": name}))?;
            let what = match result {
                "match" => "a matching",
                _ => "a non-matching",
            };
            let part = if face { "face" } else { "finger" };
            Ok(format!(
                "Sent: showed {kind} {what} {part}: an app asking for it now gets the result; the simulator doesn't read it back (set biometric enrolled on first)."
            ))
        }
        "location" => {
            if first == "clear" {
                sim(&["location", u, "clear"])?;
                return Ok("Sent: cleared the simulated location (and any route); simctl doesn't read the location back.".into());
            }
            let (lat, lon) = first.split_once(',').ok_or(usage("<lat,lon>|clear"))?;
            let n = |v: &str| v.trim().parse::<f64>().ok();
            let (Some(lat), Some(lon)) = (n(lat), n(lon)) else {
                return Err(usage("<lat,lon>|clear"));
            };
            sim(&["location", u, "set", &format!("{lat},{lon}")])?;
            Ok(format!(
                "Sent: the location is {lat},{lon} for apps that ask; simctl doesn't read it back."
            ))
        }
        "route" => {
            if first == "stop" {
                sim(&["location", u, "clear"])?;
                return Ok("Sent: stopped the route and cleared the simulated location; simctl doesn't read it back.".into());
            }
            // The CLI makes a route's first word a path (main.rs sim_paths): a scenario is its last part.
            let named = Path::new(first).file_name().and_then(|n| n.to_str());
            let mut joined = vec![named.unwrap_or(first)];
            joined.extend(value.get(1..).unwrap_or_default());
            let words = |s: &str| s.to_lowercase().replace('-', " ");
            let asked = words(&joined.join(" "));
            if let Some(s) = SCENARIOS.iter().find(|s| words(s) == asked) {
                sim(&["location", u, "run", s])?;
                return Ok(format!(
                    "Sent: running the {s} scenario; simctl doesn't read the location back."
                ));
            }
            let text = std::fs::read_to_string(first).map_err(|_| {
                usage(&format!(
                    "<{}>|<file.gpx|file.kml>|stop",
                    SCENARIOS.join("|")
                ))
            })?;
            let points = route::points(&text, first)?;
            if points.len() < 2 {
                return Err(format!(
                    "Not sent: {first} has fewer than two GPX or KML points."
                ));
            }
            // simctl interpolates between waypoints at one speed: the file's average pace at one point a
            // second, as Android's replay goes.
            let metres: f64 = points.windows(2).map(|p| distance(p[0], p[1])).sum();
            let speed = (metres / (points.len() - 1) as f64).max(0.1);
            let mut args = vec![
                "location".to_string(),
                u.into(),
                "start".into(),
                format!("--speed={speed:.2}"),
            ];
            args.extend(points.iter().map(|(lat, lon)| format!("{lat},{lon}")));
            let args: Vec<&str> = args.iter().map(String::as_str).collect();
            sim(&args)?;
            Ok(format!(
                "Sent: replaying {} points from {first} at {speed:.1} m/s, about one a second (about {} min); simctl doesn't read the location back.",
                points.len(),
                points.len().div_ceil(60)
            ))
        }
        "memory" => {
            if first != "warning" {
                return Err(usage("warning"));
            }
            private(json!({"op": "memoryWarning", "udid": u}))?;
            Ok("Sent: a memory warning: every running app gets didReceiveMemoryWarning; nothing reads it back.".into())
        }
        "contrast" => {
            let on = on()?;
            sim(&[
                "ui",
                u,
                "increase_contrast",
                if on { "enabled" } else { "disabled" },
            ])?;
            let now = sim(&["ui", u, "increase_contrast"])?;
            Ok(read(
                (now.trim() == "enabled") == on,
                &format!("Increase Contrast reads {}", now.trim()),
            ))
        }
        "text-size" => {
            let name = match first.parse::<f64>() {
                Ok(scale) if scale > 0.0 => (SIZES.iter())
                    .min_by(|a, b| (a.1 - 17.0 * scale).abs().total_cmp(&(b.1 - 17.0 * scale).abs()))
                    .map(|s| s.0),
                _ => SIZES.iter().find(|s| s.0 == first).map(|s| s.0),
            }
            .ok_or(usage("<scale> (1 is normal) or a size: extra-small … accessibility-extra-extra-extra-large"))?;
            sim(&["ui", u, "content_size", name])?;
            let now = sim(&["ui", u, "content_size"])?;
            // simctl reads some back with a capital: "extra-Small".
            let now = now.trim().to_lowercase();
            Ok(read(now == name, &format!("the text size is {now}")))
        }
        "reduce-motion" => {
            let on = on()?;
            // Not in simctl ui; the Accessibility defaults reach running apps (firezone's boot-simulator.sh).
            let flag = if on { "true" } else { "false" };
            let key = ["com.apple.Accessibility", "ReduceMotionEnabled"];
            sim(&[
                "spawn", u, "defaults", "write", key[0], key[1], "-bool", flag,
            ])?;
            let now = sim(&["spawn", u, "defaults", "read", key[0], key[1]])?;
            Ok(read(
                (now.trim() == "1") == on,
                &format!(
                    "Reduce Motion reads {}",
                    if now.trim() == "1" { "on" } else { "off" }
                ),
            ))
        }
        _ => Err(format!("Not sent: {what} isn't on iOS.")),
    }
}

fn read(ok: bool, now: &str) -> String {
    match ok {
        true => format!("Done: {now}."),
        false => format!("Sent: asked for it, but {now}."),
    }
}

/// A darwin notification's state inside the device.
fn notified(u: &str, name: &str) -> Option<String> {
    let out = simctl::run(&["spawn", u, "notifyutil", "-g", name], 10).ok()?;
    out.split_whitespace().last().map(String::from)
}

/// Whether the device's type has Face ID (`pearl-id` in its capabilities.plist); else Touch ID.
fn face_id(u: &str) -> bool {
    let list = |what: &str| {
        let out = simctl::run(&["list", what, "--json"], 30).unwrap_or_default();
        serde_json::from_str::<Value>(&out).unwrap_or_default()
    };
    let devices = list("devices");
    let kind = (devices["devices"].as_object().into_iter().flatten())
        .flat_map(|(_, all)| all.as_array().into_iter().flatten())
        .find(|d| d["udid"] == u)
        .and_then(|d| d["deviceTypeIdentifier"].as_str().map(String::from));
    let types = list("devicetypes");
    let bundle = (types["devicetypes"].as_array().into_iter().flatten())
        .find(|t| kind.as_deref().is_some_and(|k| t["identifier"] == k))
        .and_then(|t| t["bundlePath"].as_str().map(String::from));
    let Some(bundle) = bundle else { return true };
    let caps = Path::new(&bundle).join("Contents/Resources/capabilities.plist");
    let out = Command::new("/usr/bin/plutil")
        .args(["-extract", "capabilities.pearl-id", "raw", "-o", "-"])
        .arg(caps)
        .output();
    out.is_ok_and(|o| String::from_utf8_lossy(&o.stdout).trim() != "false")
}

/// Metres between two points on the Earth, by the haversine.
fn distance((a, b): (f64, f64), (c, d): (f64, f64)) -> f64 {
    let (p1, p2) = (a.to_radians(), c.to_radians());
    let (dp, dl) = ((c - a).to_radians(), (d - b).to_radians());
    let h = (dp / 2.0).sin().powi(2) + p1.cos() * p2.cos() * (dl / 2.0).sin().powi(2);
    6_371_000.0 * 2.0 * h.sqrt().asin()
}
