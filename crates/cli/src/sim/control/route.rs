//! `set route`: a GPX or KML file's points replayed into the device's location at one a second,
//! till the last, `set route stop`, another route or place (`sim location` too), or the device
//! going: an emulator's replay keeps to the emulator it began on, known by its gRPC token, not to
//! its serial.

use crate::sim::{android, droid, lock};
use quick_xml::Reader;
use quick_xml::events::Event;
use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::Duration;

/// By device, the replay running now; a newer one or a stop takes its place, and the old one ends.
static RUNS: Mutex<Option<HashMap<String, u64>>> = Mutex::new(None);
static NEXT: AtomicU64 = AtomicU64::new(1);

/// Ends the device's replay, if one runs; whether one did. A sample being written finishes first
/// (it holds RUNS), so none lands after this returns.
pub(in crate::sim) fn stop(udid: &str) -> bool {
    lock(&RUNS).get_or_insert_default().remove(udid).is_some()
}

/// Starts replaying `points` (lat, lon) into the emulator; the first is sent before it answers.
pub(super) fn start(udid: &str, serial: &str, points: Vec<(f64, f64)>) -> Result<(), String> {
    if points.is_empty() {
        return Err("Not sent: the file has no points.".into());
    }
    stop(udid);
    let token = droid::token(serial).ok_or("Not sent: the emulator's gRPC port isn't open yet.")?;
    let serial = serial.to_string();
    let same = {
        let serial = serial.clone();
        move || droid::token(&serial).as_deref() == Some(token.as_str())
    };
    replay(udid, points, same, move |lat, lon| {
        android::location(&serial, &lat.to_string(), &lon.to_string())
    })
}

/// Replays `points` through `send`, one a second, each fix as the file has it; the first is sent
/// before it answers. It ends at the last, a stop or newer replay, `alive` turning false, or a
/// send failing.
pub(super) fn replay(
    udid: &str,
    points: Vec<(f64, f64)>,
    alive: impl Fn() -> bool + Send + 'static,
    send: impl Fn(f64, f64) -> Result<(), String> + Send + 'static,
) -> Result<(), String> {
    let Some(&(lat, lon)) = points.first() else {
        return Err("Not sent: the file has no points.".into());
    };
    stop(udid);
    send(lat, lon)?;
    let me = NEXT.fetch_add(1, Ordering::Relaxed);
    lock(&RUNS).get_or_insert_default().insert(udid.into(), me);
    let udid = udid.to_string();
    thread::spawn(move || {
        for (lat, lon) in points.into_iter().skip(1) {
            thread::sleep(Duration::from_secs(1));
            // Checked and written under RUNS: a stop or a place set meanwhile waits for it.
            let runs = lock(&RUNS);
            let mine = runs.as_ref().and_then(|r| r.get(&udid).copied()) == Some(me);
            if !mine || !alive() || send(lat, lon).is_err() {
                break;
            }
        }
        let mut runs = lock(&RUNS);
        let runs = runs.get_or_insert_default();
        runs.retain(|_, run| *run != me);
    });
    Ok(())
}

/// A GPX file's track, route or way points (the first of these it has), or a KML file's coordinates
/// and gx:Track's coords, in order; elements by their local name, whatever their prefix. A file
/// that isn't well-formed XML is refused whole, not replayed up to its fault.
pub(super) fn points(text: &str, file: &str) -> Result<Vec<(f64, f64)>, String> {
    let mut r = Reader::from_str(text);
    let mut gpx: [Vec<(f64, f64)>; 3] = Default::default();
    let mut kml = vec![];
    // In <coordinates> ("lon,lat[,alt] …") or <gx:coord> ("lon lat alt").
    let mut inside: Option<bool> = None;
    // Elements open now: a file that ends inside one was cut short.
    let mut open = 0usize;
    loop {
        let event = r.read_event();
        match &event {
            Ok(Event::Start(_)) => open += 1,
            Ok(Event::End(_)) => open = open.saturating_sub(1),
            _ => {}
        }
        match event {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                let name = e.local_name();
                let at = ["trkpt", "rtept", "wpt"]
                    .iter()
                    .position(|t| name.as_ref() == *t);
                if let Some(i) = at {
                    let get = |k: &str| {
                        (e.attributes().flatten())
                            .find(|a| a.key.local_name().as_ref() == k)
                            .and_then(|a| a.value.trim().parse().ok())
                    };
                    if let (Some(lat), Some(lon)) = (get("lat"), get("lon")) {
                        gpx[i].push((lat, lon));
                    }
                }
                inside = match name.as_ref() {
                    "coordinates" => Some(true),
                    "coord" => Some(false),
                    _ => None,
                };
            }
            Ok(Event::Text(t)) if inside.is_some() => {
                let body: &str = &t;
                let all: Vec<Vec<f64>> = match inside == Some(true) {
                    true => (body.split_whitespace())
                        .map(|p| p.split(',').filter_map(|v| v.parse().ok()).collect())
                        .collect(),
                    false => vec![
                        body.split_whitespace()
                            .filter_map(|v| v.parse().ok())
                            .collect(),
                    ],
                };
                kml.extend(all.iter().filter_map(|n| match n[..] {
                    [lon, lat, ..] => Some((lat, lon)),
                    _ => None,
                }));
            }
            Ok(Event::End(_)) => inside = None,
            Ok(Event::Eof) if open > 0 => {
                return Err(format!(
                    "Not sent: {file} ends before its last element closes."
                ));
            }
            Ok(Event::Eof) => break,
            Err(e) => {
                return Err(format!(
                    "Not sent: {file} isn't well-formed GPX or KML: {e}."
                ));
            }
            _ => {}
        }
    }
    let mut out = (gpx.into_iter().find(|g| !g.is_empty())).unwrap_or(kml);
    out.retain(|(lat, lon)| (-90.0..=90.0).contains(lat) && (-180.0..=180.0).contains(lon));
    Ok(out)
}
