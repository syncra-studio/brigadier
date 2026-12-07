//! `set route`: a GPX or KML file's points replayed into the emulator's GPS at one a second, till
//! the last, `set route stop`, another route or place, or the device going.

use crate::sim::{android, lock};
use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::Duration;

/// By device, the replay running now; a newer one or a stop takes its place, and the old one ends.
static RUNS: Mutex<Option<HashMap<String, u64>>> = Mutex::new(None);
static NEXT: AtomicU64 = AtomicU64::new(1);

/// Ends the device's replay, if one runs; whether one did.
pub(super) fn stop(udid: &str) -> bool {
    lock(&RUNS).get_or_insert_default().remove(udid).is_some()
}

/// Starts replaying `points` (lat, lon); the first is sent before it answers.
pub(super) fn start(udid: &str, serial: &str, points: Vec<(f64, f64)>) -> Result<(), String> {
    let Some(&(lat, lon)) = points.first() else {
        return Err("Not sent: the file has no points.".into());
    };
    stop(udid);
    android::location(serial, &lat.to_string(), &lon.to_string())?;
    let me = NEXT.fetch_add(1, Ordering::Relaxed);
    lock(&RUNS).get_or_insert_default().insert(udid.into(), me);
    let (udid, serial) = (udid.to_string(), serial.to_string());
    let mine = move || lock(&RUNS).as_ref().and_then(|r| r.get(&udid).copied()) == Some(me);
    thread::spawn(move || {
        for (lat, lon) in points.into_iter().skip(1) {
            thread::sleep(Duration::from_secs(1));
            if !mine() || android::location(&serial, &lat.to_string(), &lon.to_string()).is_err() {
                break;
            }
        }
        let mut runs = lock(&RUNS);
        let runs = runs.get_or_insert_default();
        runs.retain(|_, run| *run != me);
    });
    Ok(())
}

/// A GPX file's track, route or way points, or a KML file's coordinates, in order.
pub(super) fn points(text: &str) -> Vec<(f64, f64)> {
    let mut out = vec![];
    // GPX: <trkpt lat=".." lon="..">, <rtept …>, <wpt …>.
    for tag in ["<trkpt", "<rtept", "<wpt"] {
        for el in text.split(tag).skip(1) {
            let head = el.split('>').next().unwrap_or("");
            if let (Some(lat), Some(lon)) = (attr(head, "lat"), attr(head, "lon")) {
                out.push((lat, lon));
            }
        }
        if !out.is_empty() {
            return out;
        }
    }
    // KML: <coordinates>lon,lat[,alt] …</coordinates>, and gx:Track's <gx:coord>lon lat alt</gx:coord>.
    for chunk in text.split("<coordinates>").skip(1) {
        let body = chunk.split("</coordinates>").next().unwrap_or("");
        for p in body.split_whitespace() {
            let n: Vec<f64> = p.split(',').filter_map(|v| v.parse().ok()).collect();
            if let [lon, lat, ..] = n[..] {
                out.push((lat, lon));
            }
        }
    }
    for chunk in text.split("<gx:coord>").skip(1) {
        let body = chunk.split("</gx:coord>").next().unwrap_or("");
        let n: Vec<f64> = body
            .split_whitespace()
            .filter_map(|v| v.parse().ok())
            .collect();
        if let [lon, lat, ..] = n[..] {
            out.push((lat, lon));
        }
    }
    out.retain(|(lat, lon)| (-90.0..=90.0).contains(lat) && (-180.0..=180.0).contains(lon));
    out
}

fn attr(head: &str, name: &str) -> Option<f64> {
    let at = head.find(&format!(" {name}="))? + name.len() + 2;
    let rest = &head[at..];
    let q = rest.chars().next()?;
    rest[1..].split(q).next()?.trim().parse().ok()
}
