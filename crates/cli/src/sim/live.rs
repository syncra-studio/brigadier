//! The Device tab's live view (simulator.md "The tab"). The page's `sim_watch` starts a helper
//! stream for one device; its frames, the device's state, its logs and an agent's taps are pushed
//! as `{"sim": <watch>, "ev", …}`. The page's `sim_input` relays the owner's touches, keys and
//! buttons, in order. The owner's first touch while an agent holds the device pauses that agent
//! until Continue, as the browser's takeover does.

use super::{android, helper, holder, lock, verbs};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::Sender;
use std::time::{Duration, Instant};
use takeover::pause;
pub(super) use takeover::{held, owner_pressed, taken, wait_for_owner};

mod input;
mod takeover;
pub use input::input;

struct Watch {
    conn: u64,
    udid: String,
    /// What the helper's ops take to reach the device: `udid`, or Android's `grpc` and `token`.
    target: Value,
    out: Sender<String>,
    /// The helper's stream for the device, shared by all its views (simulator.md "Load").
    stream: String,
    /// The longest side this view shows, in pixels; None shows the stream whole (D127).
    side: Option<u32>,
    /// The screen's own size, as the helper said: frames sized to the views are smaller.
    full: Value,
    /// Body buttons and two fingers this view holds down, by name, each as its release: sent if the
    /// view goes first.
    held: HashMap<String, Value>,
    /// The app's screens port this view's page shows the screen through, natively, instead of frames;
    /// `wanted` false while it's out of sight, so the helper hands it nothing then.
    native: Option<String>,
    wanted: bool,
}

static WATCHES: Mutex<Option<HashMap<String, Watch>>> = Mutex::new(None);
/// Each PNG stream's last frame: a view joining a still screen paints it at once.
static LAST: Mutex<Option<HashMap<String, Value>>> = Mutex::new(None);
static NEXT: AtomicU64 = AtomicU64::new(1);
/// Each stream's last native line (its surface's size and turn): a native view joining it hears it at once.
static NATIVE: Mutex<Option<HashMap<String, Value>>> = Mutex::new(None);
/// Held from a change of a stream's views to its size posted, so the helper hears sizes in order.
static SIZING: Mutex<()> = Mutex::new(());

/// The app's ports `stream`'s screen goes to, and whether any of its views still takes frames.
fn shared(map: &HashMap<String, Watch>, stream: &str) -> (Vec<String>, bool) {
    let views = || map.values().filter(|w| w.stream == stream);
    let mut ports: Vec<String> = (views().filter(|w| w.wanted))
        .filter_map(|w| w.native.clone())
        .collect();
    ports.sort();
    ports.dedup();
    (ports, views().any(|w| w.native.is_none()))
}

/// The helper's ask to share `stream` as its views now want, if that changed from `was`.
fn reshared(
    map: &HashMap<String, Watch>,
    stream: &str,
    was: &(Vec<String>, bool),
) -> Option<Value> {
    let now = shared(map, stream);
    let w = map.values().find(|w| w.stream == stream)?;
    let mut req = w.target.clone();
    req["op"] = "share".into();
    req["watch"] = stream.into();
    req["services"] = json!(now.0);
    req["encode"] = now.1.into();
    (now != *was).then_some(req)
}

/// The longest side any view of `stream` shows; 0, the stream's own size, if one shows it whole.
fn side(map: &HashMap<String, Watch>, stream: &str) -> u32 {
    (map.values().filter(|w| w.stream == stream))
        .try_fold(0, |most, w| w.side.map(|s| most.max(s)))
        .unwrap_or(0)
}

/// The helper's ask for `stream`'s new size, if its views changed it from `was`.
fn resized(map: &HashMap<String, Watch>, stream: &str, was: u32) -> Option<Value> {
    let now = side(map, stream);
    let w = map.values().find(|w| w.stream == stream)?;
    let mut req = w.target.clone();
    req["op"] = "size".into();
    req["watch"] = stream.into();
    req["side"] = now.into();
    (now != was).then_some(req)
}

fn push(w: &Watch, id: &str, mut frame: Value) -> bool {
    frame["sim"] = id.into();
    w.out.send(frame.to_string()).is_ok()
}

/// Whether any view watches `udid`.
pub(super) fn watched(udid: &str) -> bool {
    lock(&WATCHES)
        .as_ref()
        .is_some_and(|m| m.values().any(|w| w.udid == udid))
}

/// Every view of `udid` hears `frame`.
pub(super) fn tell(udid: &str, frame: Value) {
    let mut all = lock(&WATCHES);
    let Some(map) = all.as_mut() else { return };
    map.retain(|id, w| w.udid != udid || push(w, id, frame.clone()));
}

fn state(udid: &str) -> Value {
    match taken(udid) {
        true => json!({"kind": "paused", "driver": holder::holder(udid).unwrap_or_default()}),
        false => match holder::holder(udid) {
            Some(driver) => json!({"kind": "live", "driver": driver}),
            None => json!({"kind": "live"}),
        },
    }
}

/// The last device list a view read, and when: `watch` starts from it (agents always read afresh).
static SEEN: Mutex<Option<(Instant, Vec<super::simctl::Device>)>> = Mutex::new(None);
fn listed() -> Result<Vec<super::simctl::Device>, String> {
    let all = verbs::devices()?;
    *lock(&SEEN) = Some((Instant::now(), all.clone()));
    Ok(all)
}

/// `{"op": "sim_devices", "project"?}`: the devices the tab's picker lists (owners.rs), with each holder.
pub fn devices(data: &Path, project: &str) -> Value {
    match listed().map(|all| super::owners::visible(data, project, all).0) {
        Ok(all) => json!({"ok": true, "devices": all.iter().map(|d| json!({
            "id": d.udid, "name": d.name, "os": d.os, "booted": d.booted, "booting": super::create::booting(&d.udid),
            "platform": if d.android() { "android" } else { "ios" },
            "holder": holder::holder(&d.udid),
            "recording": super::control::recording(&d.udid),
        })).collect::<Vec<_>>()}),
        Err(e) => json!({"ok": false, "error": e}),
    }
}

/// `{"op": "sim_watch", "device", "side"?}`: answers `{"re", "ok", "watch", "platform", "full"}`,
/// then pushes until `unwatch` or the connection goes.
pub fn watch(
    data: &Path,
    conn: u64,
    device: &str,
    shown: Option<u32>,
    native: Option<String>,
    re: Value,
    out: Sender<String>,
) {
    let answer = |v: Value| {
        let mut v = v;
        v["re"] = re.clone();
        let _ = out.send(v.to_string());
    };
    // A view switched back to starts at once from a list read in the last 10 s (the page polls every
    // 5) that showed the device booted; one that stopped since fails at the helper's start.
    let recent = match lock(&SEEN).as_ref() {
        Some((at, all)) if at.elapsed() < Duration::from_secs(10) => {
            all.iter().find(|d| d.udid == device && d.booted).cloned()
        }
        _ => None,
    };
    let d = match recent {
        Some(d) => d,
        None => match listed() {
            Ok(all) => match all.into_iter().find(|d| d.udid == device) {
                Some(d) => d,
                None => {
                    return answer(json!({"ok": false, "error": format!("No device {device}.")}));
                }
            },
            Err(e) => return answer(json!({"ok": false, "error": e})),
        },
    };
    if !d.booted {
        return answer(json!({"ok": false, "error": "The device isn't booted."}));
    }
    let target = match super::droid::target(&d) {
        Ok(t) => t,
        Err(e) => return answer(json!({"ok": false, "error": e})),
    };
    let id = format!("{conn}.{}", NEXT.fetch_add(1, Ordering::SeqCst));
    let native = native.filter(|service| {
        cfg!(target_os = "macos") && service.starts_with("sh.brigadier.screens.")
    });
    // Android keeps its native capture separate from the encoded stream.
    let sizing = lock(&SIZING);
    let (joined, post) = {
        let mut all = lock(&WATCHES);
        let map = all.get_or_insert_default();
        let joined = map
            .values()
            .find(|w| w.udid == d.udid && (!d.android() || w.native.is_some() == native.is_some()))
            .map(|w| (w.stream.clone(), w.full.clone()));
        let stream = joined.as_ref().map_or(id.clone(), |j| j.0.clone());
        let was = side(map, &stream);
        let had = shared(map, &stream);
        let w = Watch {
            conn,
            udid: d.udid.clone(),
            target: target.clone(),
            out: out.clone(),
            stream: stream.clone(),
            side: shown,
            full: joined.as_ref().map_or(Value::Null, |j| j.1.clone()),
            held: HashMap::new(),
            native: native.clone(),
            wanted: true,
        };
        map.insert(id.clone(), w);
        let changed = [resized(map, &stream, was), reshared(map, &stream, &had)];
        let post: Vec<Value> = match joined {
            Some(_) => changed.into_iter().flatten().collect(),
            None => vec![],
        };
        (joined.is_some(), post)
    };
    for req in post {
        let _ = helper::post(req);
    }
    drop(sizing);
    if !joined {
        let mut req = target.clone();
        req["op"] = "watch".into();
        req["watch"] = id.as_str().into();
        req["side"] = shown.unwrap_or(0).into();
        req["device"] = device.into();
        req["services"] = json!(native.iter().collect::<Vec<_>>());
        req["encode"] = native.is_none().into();
        let started = helper::call(data, &|| true, req, Duration::from_secs(20));
        if let Ok(reply) = &started {
            let full = json!({"w": reply["w"], "h": reply["h"]});
            let _sizing = lock(&SIZING);
            let post = {
                let mut all = lock(&WATCHES);
                let map = all.get_or_insert_default();
                // Views that joined while it started were answered without it.
                let told = json!({"ev": "full", "full": full});
                for (o, w) in map.iter_mut().filter(|(_, w)| w.stream == id) {
                    w.full = full.clone();
                    if *o != id {
                        push(w, o, told.clone());
                    }
                }
                // Views that joined while it started may show it larger.
                [
                    resized(map, &id, shown.unwrap_or(0)),
                    reshared(
                        map,
                        &id,
                        &(native.iter().cloned().collect(), native.is_none()),
                    ),
                ]
            };
            for req in post.into_iter().flatten() {
                let _ = helper::post(req);
            }
        }
        if let Err(e) = started {
            // Views that joined meanwhile end with it.
            let ended = json!({"ev": "ended", "error": e});
            lock(&WATCHES).get_or_insert_default().retain(|o, w| {
                if w.stream == id && *o != id {
                    push(w, o, ended.clone());
                }
                w.stream != id
            });
            stop(&id, target); // A watch the helper was only slow on may still start: it's stopped again.
            return answer(json!({"ok": false, "error": e}));
        }
        // Every view went while the helper started it: it stops again.
        if !lock(&WATCHES)
            .get_or_insert_default()
            .values()
            .any(|w| w.stream == id)
        {
            stop(&id, target);
            return answer(json!({"ok": false, "error": "not_watching"}));
        }
    }
    let platform = if d.android() { "android" } else { "ios" };
    let full = lock(&WATCHES)
        .get_or_insert_default()
        .get(&id)
        .map_or(Value::Null, |w| w.full.clone());
    let shown = native.is_some();
    answer(json!({"ok": true, "watch": id, "platform": platform, "full": full, "native": shown}));
    if let Some(w) = lock(&WATCHES).get_or_insert_default().get(&id) {
        push(w, &id, json!({"ev": "state", "state": state(&d.udid)}));
    }
    super::tail::watching(data, &d);
}

/// `{"op": "sim_watch", "watch", "stop": true}`. The device's last view stops its helper stream.
pub fn unwatch(id: &str) {
    let _sizing = lock(&SIZING);
    let mut all = lock(&WATCHES);
    let map = all.get_or_insert_default();
    let was = map.get(id).map_or(0, |w| side(map, &w.stream));
    let had = (map.get(id)).map_or_else(Default::default, |w| shared(map, &w.stream));
    let Some(w) = map.remove(id) else { return };
    let last = !map.values().any(|o| o.stream == w.stream);
    let post = [resized(map, &w.stream, was), reshared(map, &w.stream, &had)];
    drop(all);
    for up in w.held.into_values() {
        let _ = helper::post(up);
    }
    if last {
        stop(&w.stream, w.target);
    } else {
        for req in post.into_iter().flatten() {
            let _ = helper::post(req);
        }
    }
}

/// To the helper the stream went to: an Android watch's `grpc` routes it there.
fn stop(stream: &str, mut req: Value) {
    lock(&LAST).get_or_insert_default().remove(stream);
    lock(&NATIVE).get_or_insert_default().remove(stream);
    req["op"] = "unwatch".into();
    req["watch"] = stream.into();
    let _ = helper::post(req);
}

/// The connection went: its views stop.
pub fn leave(conn: u64) {
    let gone: Vec<String> = (lock(&WATCHES).get_or_insert_default().iter())
        .filter(|(_, w)| w.conn == conn)
        .map(|(id, _)| id.clone())
        .collect();
    gone.iter().for_each(|id| unwatch(id));
    super::views::leave(conn);
}

/// `{"op": "sim_launch", "watch", "app"}`: the tab's picker launches `app` on its view's device, the
/// owner's act as a touch is, so an agent holding the device waits.
pub fn launch(data: &Path, conn: u64, req: &Value) -> Value {
    let udid = match lock(&WATCHES)
        .get_or_insert_default()
        .get(req["watch"].as_str().unwrap_or(""))
    {
        Some(w) if w.conn == conn => w.udid.clone(),
        _ => return json!({"ok": false, "error": "not_watching"}),
    };
    let app = req["app"].as_str().unwrap_or("");
    let found = verbs::devices().map(|all| all.into_iter().find(|d| d.udid == udid));
    let Ok(Some(d)) = found else {
        return json!({"ok": false, "error": "The device went."});
    };
    if holder::holder(&udid).is_some() {
        pause(&udid);
    }
    let done = match &d.serial {
        Some(s) if d.android() => android::launch(s, app).map(drop),
        _ => super::simctl::launch(&udid, app, &[]).map(drop),
    };
    match done {
        Ok(()) => {
            super::tail::launched(data, &d, app);
            json!({"ok": true})
        }
        Err(e) => json!({"ok": false, "error": e}),
    }
}

/// An agent's tap at 0–1 `x, y` shows on every view of the device.
pub(super) fn tapped(udid: &str, x: f64, y: f64) {
    tell(udid, json!({"ev": "tap", "x": x, "y": y}));
}

/// A helper line with an `ev`: a stream's `frame` for each of its views, or its `ended`.
pub(super) fn event(mut v: Value) {
    let Some(stream) = v["watch"].as_str().map(String::from) else {
        return;
    };
    v.as_object_mut().map(|o| o.remove("watch"));
    if v["ev"] == "refused" {
        return refused(&stream, &v);
    }
    let ended = v["ev"] == "ended";
    let native = v["codec"] == "native";
    match ended {
        true => {
            lock(&LAST).get_or_insert_default().remove(&stream);
            lock(&NATIVE).get_or_insert_default().remove(&stream);
        }
        false if v["codec"] == "png" => drop(
            lock(&LAST)
                .get_or_insert_default()
                .insert(stream.clone(), v.clone()),
        ),
        false if native => drop(
            lock(&NATIVE)
                .get_or_insert_default()
                .insert(stream.clone(), v.clone()),
        ),
        false => {}
    }
    // Frames to the views that draw them, the native line to those the app draws; the end to all.
    lock(&WATCHES).get_or_insert_default().retain(|id, w| {
        let its = v["ev"] != "frame" || w.native.is_some() == native;
        w.stream != stream || !its || (push(w, id, v.clone()) && !ended)
    });
}

/// The helper couldn't hand the screen to an app's port: its views take frames instead, told why.
fn refused(stream: &str, v: &Value) {
    let service = v["service"].as_str().unwrap_or_default();
    let said = json!({"ev": "native", "ok": false, "error": v["error"]});
    let post = {
        let mut all = lock(&WATCHES);
        let map = all.get_or_insert_default();
        let had = shared(map, stream);
        for (id, w) in map.iter_mut() {
            if w.stream == stream && w.native.as_deref() == Some(service) {
                // An Android native capture lasts until its view unwatches.
                if w.target.get("grpc").is_none() {
                    w.native = None;
                }
                push(w, id, said.clone());
            }
        }
        reshared(map, stream, &had)
    };
    if let Some(req) = post {
        let _ = helper::post(req);
    }
}

/// The H.264 switch or Linux's codec install changed: replace each Android stream without stopping its
/// emulator.
#[cfg(any(target_os = "linux", windows))]
pub(super) fn codec_changed(data: &Path) {
    static CHANGING: Mutex<()> = Mutex::new(());
    let _one = lock(&CHANGING);
    let streams: HashMap<String, Value> = {
        let mut all = lock(&WATCHES);
        let map = all.get_or_insert_default();
        (map.values())
            .filter(|w| w.target.get("grpc").is_some())
            .map(|w| {
                let mut target = w.target.clone();
                target["side"] = side(map, &w.stream).into();
                (w.stream.clone(), target)
            })
            .collect()
    };
    for (stream, mut req) in streams {
        let target = req.clone();
        lock(&LAST).get_or_insert_default().remove(&stream);
        req["watch"] = stream.as_str().into();
        req["op"] = "unwatch".into();
        let result =
            helper::call(data, &|| true, req.clone(), Duration::from_secs(20)).and_then(|_| {
                req["op"] = "watch".into();
                helper::call(data, &|| true, req, Duration::from_secs(20))
            });
        if let Err(error) = result {
            event(json!({"ev": "ended", "watch": stream, "error": error}));
        } else if !lock(&WATCHES)
            .get_or_insert_default()
            .values()
            .any(|w| w.stream == stream)
        {
            // Its last view may have closed while the helper was restarting it.
            stop(&stream, target);
        }
    }
}

/// A helper died: each of its views ends with words; the page's Retry watches again, which starts another.
pub(super) fn helper_gone(android: bool) {
    let mut all = lock(&WATCHES);
    let mut last = lock(&LAST);
    let mut native = lock(&NATIVE);
    all.get_or_insert_default().retain(|id, w| {
        let its = w.target.get("grpc").is_some() == android;
        if its {
            last.get_or_insert_default().remove(&w.stream);
            native.get_or_insert_default().remove(&w.stream);
            push(
                w,
                id,
                json!({"ev": "ended", "error": "Brigadier Simulator stopped."}),
            );
        }
        !its
    });
}
