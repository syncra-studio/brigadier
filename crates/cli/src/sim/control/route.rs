//! `set route`: a GPX or KML file's points replayed into the device's location at one a second,
//! till the last, `set route stop`, another route or place (`sim location` too), or the device
//! going: an emulator's replay keeps to the emulator it began on, known by its gRPC token, not to
//! its serial.

use crate::sim::{android, droid, lock};
use quick_xml::Reader;
use quick_xml::events::Event;
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

/// By device, its slot: the replay running on it now (0: none); a newer one or a stop takes its
/// place, and the old one ends. A device's fixes are written holding its slot, so a stop waits for
/// the one in flight, and no other device waits on it.
static RUNS: Mutex<Option<HashMap<String, Arc<Mutex<u64>>>>> = Mutex::new(None);
static NEXT: AtomicU64 = AtomicU64::new(1);

fn slot(udid: &str) -> Arc<Mutex<u64>> {
    lock(&RUNS)
        .get_or_insert_default()
        .entry(udid.into())
        .or_default()
        .clone()
}

/// Ends the device's replay, if one runs; whether one did. A fix being written finishes first, so
/// none lands after this returns.
pub(in crate::sim) fn stop(udid: &str) -> bool {
    std::mem::take(&mut *lock(&slot(udid))) != 0
}

/// Whether a replay runs on `udid`.
pub(in crate::sim) fn running(udid: &str) -> bool {
    *lock(&slot(udid)) != 0
}

/// By device, the session that started its replay through `sim set route`, and that replay's number.
static STARTED: Mutex<Option<HashMap<String, (String, u64)>>> = Mutex::new(None);

/// `sim set route <file>` by session `me` went through: the replay running now is `me`'s.
pub(in crate::sim) fn started_by(me: &str, udid: &str, rest: &[&str]) {
    let run = *lock(&slot(udid));
    if rest.first() == Some(&"route") && rest.get(1) != Some(&"stop") && run != 0 {
        lock(&STARTED)
            .get_or_insert_default()
            .insert(udid.into(), (me.into(), run));
    }
}

/// Session `me` was archived or deleted: each replay it started that still runs ends; one another
/// route or place took over from goes on.
pub(in crate::sim) fn ended(me: &str) {
    let mut all = lock(&STARTED);
    let all = all.get_or_insert_default();
    for (udid, (_, run)) in all.iter().filter(|(_, (s, _))| s == me) {
        let slot = slot(udid);
        let mut now = lock(&slot);
        if *now == *run {
            *now = 0;
        }
    }
    all.retain(|_, (s, _)| s != me);
}

/// "lat,lon" as a place on Earth, checked before any replay stops for it.
pub(in crate::sim) fn place(text: &str) -> Option<(f64, f64)> {
    let (lat, lon) = text.split_once(',')?;
    let (lat, lon) = (
        lat.trim().parse::<f64>().ok()?,
        lon.trim().parse::<f64>().ok()?,
    );
    ((-90.0..=90.0).contains(&lat) && (-180.0..=180.0).contains(&lon)).then_some((lat, lon))
}

/// Starts replaying `points` (lat, lon) into the emulator; the first is sent before it answers.
pub(super) fn start(
    data: &Path,
    udid: &str,
    serial: &str,
    points: Vec<(f64, f64)>,
) -> Result<(), String> {
    if points.is_empty() {
        return Err("Not sent: the file has no points.".into());
    }
    let pid = droid::which(data, serial)
        .ok_or("Not sent: the emulator isn't answering: brigadier sim list.")?;
    let serial = serial.to_string();
    let same = {
        let (data, serial) = (data.to_path_buf(), serial.clone());
        move || droid::which(&data, &serial) == Some(pid)
    };
    replay(udid, points, same, move |lat, lon| {
        android::location(&serial, &lat.to_string(), &lon.to_string())
    })
}

/// Replays `points` through `send`, one a second, each fix as the file has it; the first is sent
/// before it answers. It ends at the last, a stop or newer replay, `alive` turning false, or a
/// send failing. It takes the place of the one running, and is registered and sends its first fix
/// holding the device's slot, so a stop meanwhile waits for both and then ends it.
pub(super) fn replay(
    udid: &str,
    points: Vec<(f64, f64)>,
    alive: impl Fn() -> bool + Send + 'static,
    send: impl Fn(f64, f64) -> Result<(), String> + Send + 'static,
) -> Result<(), String> {
    let Some(&(lat, lon)) = points.first() else {
        return Err("Not sent: the file has no points.".into());
    };
    let me = NEXT.fetch_add(1, Ordering::Relaxed);
    let slot = slot(udid);
    {
        let mut run = lock(&slot);
        *run = me;
        if let Err(e) = send(lat, lon) {
            *run = 0;
            return Err(e);
        }
    }
    thread::spawn(move || {
        for (lat, lon) in points.into_iter().skip(1) {
            thread::sleep(Duration::from_secs(1));
            // Checked and written holding the slot: a stop or a place set meanwhile waits for it.
            let run = lock(&slot);
            if *run != me || !alive() || send(lat, lon).is_err() {
                break;
            }
        }
        let mut run = lock(&slot);
        if *run == me {
            *run = 0;
        }
    });
    Ok(())
}

/// A GPX file's track, route or way points (the first of these it has), or a KML file's coordinates
/// and gx:Track's coords, in order; elements by their local name, whatever their prefix. A file
/// that isn't well-formed XML with one root, or has a point that isn't a place, is refused whole,
/// never replayed up to its fault or with the point left out.
pub(super) fn points(text: &str, file: &str) -> Result<Vec<(f64, f64)>, String> {
    let mut r = Reader::from_str(text);
    let mut gpx: [Vec<(f64, f64)>; 3] = Default::default();
    let mut kml = vec![];
    // In <coordinates> ("lon,lat[,alt] …") or <gx:coord> ("lon lat alt").
    let mut inside: Option<bool> = None;
    // Elements open now: a file that ends inside one was cut short. And the roots seen.
    let (mut open, mut roots) = (0usize, 0usize);
    let bad = |what: &str| format!("Not sent: {file} has a point that isn't a place: {what}.");
    loop {
        let event = r.read_event();
        if let Ok(Event::Start(_) | Event::Empty(_)) = &event {
            roots += usize::from(open == 0);
            if roots > 1 {
                return Err(format!("Not sent: {file} has more than one root element."));
            }
        }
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
                            .map(|a| a.value.trim().to_string())
                            .unwrap_or_default()
                    };
                    let (lat, lon) = (get("lat"), get("lon"));
                    let p = place(&format!("{lat},{lon}")).ok_or_else(|| {
                        bad(&format!("<{} lat=\"{lat}\" lon=\"{lon}\">", name.as_ref()))
                    })?;
                    gpx[i].push(p);
                }
                inside = match name.as_ref() {
                    "coordinates" => Some(true),
                    "coord" => Some(false),
                    _ => None,
                };
            }
            // Words after the root (or before it) are a file cut or pasted wrong.
            Ok(Event::Text(t)) if open == 0 && !t.trim().is_empty() => {
                return Err(format!(
                    "Not sent: {file} has text outside its root element."
                ));
            }
            Ok(Event::CData(_) | Event::GeneralRef(_)) if open == 0 => {
                return Err(format!(
                    "Not sent: {file} has text outside its root element."
                ));
            }
            Ok(Event::Text(t)) if inside.is_some() => {
                let body: &str = &t;
                // Each tuple whole: lon and lat, and an altitude or not, every field a number.
                let tuples: Vec<Vec<&str>> = match inside == Some(true) {
                    true => body
                        .split_whitespace()
                        .map(|p| p.split(',').collect())
                        .collect(),
                    false => vec![body.split_whitespace().collect()],
                };
                for n in tuples.iter().filter(|n| !n.is_empty()) {
                    let alt = n.get(2).is_none_or(|a| a.parse::<f64>().is_ok());
                    let p = match n[..] {
                        [lon, lat] | [lon, lat, _] if alt => place(&format!("{lat},{lon}")),
                        _ => None,
                    };
                    kml.push(p.ok_or_else(|| bad(&n.join(",")))?);
                }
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
    Ok((gpx.into_iter().find(|g| !g.is_empty())).unwrap_or(kml))
}
