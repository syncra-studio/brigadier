//! The Device tab's live view (simulator.md "The tab"). The page's `sim_watch` starts a helper
//! stream for one device; its frames, the device's state, its logs and an agent's taps are pushed
//! as `{"sim": <watch>, "ev", …}`. The page's `sim_input` relays the owner's touches, keys and
//! buttons, in order. The owner's first touch while an agent holds the device pauses that agent
//! until Continue, as the browser's takeover does.

use super::{android, helper, holder, lock, verbs};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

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
}

static WATCHES: Mutex<Option<HashMap<String, Watch>>> = Mutex::new(None);
/// Each PNG stream's last frame: a view joining a still screen paints it at once.
static LAST: Mutex<Option<HashMap<String, Value>>> = Mutex::new(None);
static NEXT: AtomicU64 = AtomicU64::new(1);
/// Held from a change of a stream's views to its size posted, so the helper hears sizes in order.
static SIZING: Mutex<()> = Mutex::new(());
/// Devices the owner took over, by UDID, and the agents' calls waiting on them.
static PAUSED: Mutex<Option<HashSet<String>>> = Mutex::new(None);
static RESUMED: Condvar = Condvar::new();
/// How long an agent's action waits for Continue before it answers that the owner has the device.
const PAUSE_WAIT: Duration = Duration::from_secs(50);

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
    match lock(&PAUSED).as_ref().is_some_and(|p| p.contains(udid)) {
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
    // One helper stream per device: another view of it joins, and its key frame ask paints it.
    let sizing = lock(&SIZING);
    let (joined, post) = {
        let mut all = lock(&WATCHES);
        let map = all.get_or_insert_default();
        let joined = map
            .values()
            .find(|w| w.udid == d.udid)
            .map(|w| (w.stream.clone(), w.full.clone()));
        let stream = joined.as_ref().map_or(id.clone(), |j| j.0.clone());
        let was = side(map, &stream);
        let w = Watch {
            conn,
            udid: d.udid.clone(),
            target: target.clone(),
            out: out.clone(),
            stream: stream.clone(),
            side: shown,
            full: joined.as_ref().map_or(Value::Null, |j| j.1.clone()),
        };
        map.insert(id.clone(), w);
        (
            joined.is_some(),
            resized(map, &stream, was).filter(|_| joined.is_some()),
        )
    };
    if let Some(req) = post {
        let _ = helper::post(req);
    }
    drop(sizing);
    if !joined {
        let mut req = target.clone();
        req["op"] = "watch".into();
        req["watch"] = id.as_str().into();
        req["side"] = shown.unwrap_or(0).into();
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
                resized(map, &id, shown.unwrap_or(0))
            };
            if let Some(req) = post {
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
    let full = (lock(&WATCHES).get_or_insert_default().get(&id)).map(|w| w.full.clone());
    answer(json!({"ok": true, "watch": id, "platform": platform, "full": full}));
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
    let Some(w) = map.remove(id) else { return };
    let last = !map.values().any(|o| o.stream == w.stream);
    let post = resized(map, &w.stream, was);
    drop(all);
    if last {
        stop(&w.stream, w.target);
    } else if let Some(req) = post {
        let _ = helper::post(req);
    }
}

/// To the helper the stream went to: an Android watch's `grpc` routes it there.
fn stop(stream: &str, mut req: Value) {
    lock(&LAST).get_or_insert_default().remove(stream);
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

/// `{"op": "sim_input", "watch", "press" | "key" | "button" | "paused" | "keyframe"}`, from this connection's view.
/// `button` is a name (`home`, `back`, `rotate`) or a body's `{name, page?, usage?, phase, hold?}`.
pub fn input(conn: u64, req: &Value) -> Value {
    let id = req["watch"].as_str().unwrap_or("");
    let (udid, target, stream) = match lock(&WATCHES).get_or_insert_default().get(id) {
        Some(w) if w.conn == conn => (w.udid.clone(), w.target.clone(), w.stream.clone()),
        _ => return json!({"ok": false, "error": "not_watching"}),
    };
    if req["paused"] == false {
        resume(&udid);
        return json!({"ok": true});
    }
    // The view shows another size: its stream's is the largest any of its views shows.
    if let Some(s) = req.get("side") {
        let _sizing = lock(&SIZING);
        let post = {
            let mut all = lock(&WATCHES);
            let map = all.get_or_insert_default();
            let was = side(map, &stream);
            if let Some(w) = map.get_mut(id) {
                w.side = s.as_u64().map(|n| n as u32);
            }
            resized(map, &stream, was)
        };
        return match post.map(helper::post) {
            Some(Err(e)) => json!({"ok": false, "error": e}),
            _ => json!({"ok": true}),
        };
    }
    // The owner's first touch, key or button while an agent holds the device is the take-over.
    let button = &req["button"];
    let owners = req["press"]["phase"] == "down"
        || req.get("key").is_some()
        || button.is_string()
        || (button.is_object() && button["phase"] != "up");
    if owners && holder::holder(&udid).is_some() {
        pause(&udid);
    }
    let mut call = target;
    if let Some(p) = req.get("press") {
        call["op"] = "press".into();
        for k in ["phase", "x", "y", "edge"] {
            call[k] = p[k].clone();
        }
    } else if let Some(k) = req.get("key") {
        call["op"] = "key".into();
        call["key"] = k["key"].clone();
        call["mods"] = k["mods"].clone();
    } else if let Some(b) = button.as_str() {
        call["op"] = "button".into();
        call["name"] = b.into();
    } else if button.is_object() {
        // A body's button (shape.rs): down at the press and up at the lift, so a hold is held; by its HID
        // usage on iOS, by its name on Android.
        call["op"] = "button".into();
        for k in ["name", "page", "usage", "phase", "hold"] {
            call[k] = button[k].clone();
        }
    } else if req["keyframe"] == true {
        // A decoder that missed the stream's first key frame, or lost its place, asks for another.
        // A PNG stream's last frame is whole: this view alone gets it again.
        let last = lock(&LAST).get_or_insert_default().get(&stream).cloned();
        if let Some(frame) = last {
            if let Some(w) = lock(&WATCHES).get_or_insert_default().get(id) {
                push(w, id, frame);
            }
            return json!({"ok": true});
        }
        call["op"] = "keyframe".into();
        call["watch"] = stream.into();
    } else {
        return json!({"ok": false, "error": "no input"});
    }
    match helper::post(call) {
        Ok(()) => json!({"ok": true}),
        Err(e) => json!({"ok": false, "error": e}),
    }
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

/// `udid`'s holder changed: its views show who drives it now. A pause ends with the turn that held it.
pub(super) fn held(udid: &str) {
    if holder::holder(udid).is_none() && lock(&PAUSED).get_or_insert_default().remove(udid) {
        RESUMED.notify_all();
    }
    tell(udid, json!({"ev": "state", "state": state(udid)}));
}

fn pause(udid: &str) {
    if lock(&PAUSED).get_or_insert_default().insert(udid.into()) {
        tell(udid, json!({"ev": "state", "state": state(udid)}));
    }
}

fn resume(udid: &str) {
    if lock(&PAUSED).get_or_insert_default().remove(udid) {
        RESUMED.notify_all();
        tell(udid, json!({"ev": "state", "state": state(udid)}));
    }
}

/// The owner has `udid` now: an agent's input already on its way isn't sent (act.rs).
pub(super) fn taken(udid: &str) -> bool {
    lock(&PAUSED).as_ref().is_some_and(|p| p.contains(udid))
}

/// Before an agent acts on `udid`: waits while the owner has it. Its refs aren't reset; the
/// action reads the screen afresh after Continue, so a ref that went is refused (act.rs).
pub(super) fn wait_for_owner(udid: &str) -> Result<(), String> {
    let paused = lock(&PAUSED);
    let (paused, wait) = RESUMED
        .wait_timeout_while(paused, PAUSE_WAIT, |p| {
            p.as_ref().is_some_and(|p| p.contains(udid))
        })
        .unwrap_or_else(|e| e.into_inner());
    drop(paused);
    match wait.timed_out() {
        true => Err("Not sent: the owner is using this device. Wait for them to press Continue, then snapshot again.".into()),
        false => Ok(()),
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
    let ended = v["ev"] == "ended";
    match ended {
        true => drop(lock(&LAST).get_or_insert_default().remove(&stream)),
        false if v["codec"] == "png" => drop(
            lock(&LAST)
                .get_or_insert_default()
                .insert(stream.clone(), v.clone()),
        ),
        false => {}
    }
    lock(&WATCHES)
        .get_or_insert_default()
        .retain(|id, w| w.stream != stream || (push(w, id, v.clone()) && !ended));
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
    all.get_or_insert_default().retain(|id, w| {
        let its = w.target.get("grpc").is_some() == android;
        if its {
            last.get_or_insert_default().remove(&w.stream);
            push(
                w,
                id,
                json!({"ev": "ended", "error": "Brigadier Simulator stopped."}),
            );
        }
        !its
    });
}
