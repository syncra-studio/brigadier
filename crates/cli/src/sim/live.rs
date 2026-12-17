//! The Device tab's live view (simulator.md "The tab"). The page's `sim_watch` starts a helper
//! stream for one device; its frames, the device's state, its logs and an agent's taps are pushed
//! as `{"sim": <watch>, "ev", …}`. The page's `sim_input` relays the owner's touches, keys and
//! buttons, in order. The owner's first touch while an agent holds the device pauses that agent
//! until Continue, as the browser's takeover does.

use super::{android, helper, holder, lock, verbs};
pub use lag::write_queued;
pub use picker::launch;
pub(super) use recovery::{helper_gone, shutting_down};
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
mod lag;
mod native;
use native::{refused, reshared, shared};
mod picker;
mod recovery;
mod takeover;
mod upgrade;
pub use input::input;

struct Watch {
    conn: u64,
    udid: String,
    /// What the helper's ops take to reach the device: `udid`, or Android's `grpc` and `token`.
    target: Value,
    out: Sender<String>,
    /// The chat whose panel shows it: while another chat's agent works on the device, it only looks.
    session: Option<String>,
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
    video: lag::VideoQueue,
}

static WATCHES: Mutex<Option<HashMap<String, Watch>>> = Mutex::new(None);
/// Each PNG stream's last frame: a view joining a still screen paints it at once.
static LAST: Mutex<Option<HashMap<String, Value>>> = Mutex::new(None);
static NEXT: AtomicU64 = AtomicU64::new(1);
/// Each stream's last native line (its surface's size and turn): a native view joining it hears it at once.
static NATIVE: Mutex<Option<HashMap<String, Value>>> = Mutex::new(None);
/// Held from a change of a stream's views to its size posted, so the helper hears sizes in order.
static SIZING: Mutex<()> = Mutex::new(());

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

/// The devices any view shows.
pub(super) fn viewed() -> Vec<String> {
    (lock(&WATCHES).iter())
        .flat_map(|all| all.values())
        .map(|w| w.udid.clone())
        .collect()
}

/// Whether a view shows an iOS simulator other than `udid`: the iOS helper streams it.
pub(super) fn other_ios_viewed(udid: &str) -> bool {
    (lock(&WATCHES).iter())
        .flat_map(|all| all.values())
        .any(|w| w.udid != udid && !w.target["grpc"].is_string())
}

/// Every view of `udid` hears `frame`.
pub(super) fn tell(udid: &str, frame: Value) {
    let mut all = lock(&WATCHES);
    let Some(map) = all.as_mut() else { return };
    map.retain(|id, w| w.udid != udid || push(w, id, frame.clone()));
}

fn state(udid: &str) -> Value {
    match taken(udid) {
        true => {
            json!({"kind": "paused", "driver": holder::holder(udid).or_else(|| holder::lease_of(udid)).unwrap_or_default()})
        }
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

/// `{"op": "sim_devices", "session"?}`: every real simulator and emulator on the machine, with
/// active driver (`holder`), the working chat whose lease keeps others off (`lease`), and the one
/// `session`'s view only looks on while it works (`looking`).
pub fn devices(data: &Path, session: Option<&str>) -> Value {
    let row = |d: &super::simctl::Device| {
        // Read first: a chat whose agents all stopped is idle again before `looking` asks.
        let lease = holder::active_lease(data, &d.udid);
        json!({
            "id": d.udid, "name": d.name, "os": d.os, "booted": d.booted, "booting": super::create::booting(&d.udid),
            "platform": if d.android() { "android" } else { "ios" },
            "holder": holder::holder(&d.udid),
            "lease": lease,
            "looking": holder::looking(session, &d.udid),
            "recording": super::control::recording(&d.udid),
            "used": d.used,
        })
    };
    match listed() {
        Ok(all) => json!({"ok": true, "devices": all.iter().map(row).collect::<Vec<_>>()}),
        Err(e) => json!({"ok": false, "error": e}),
    }
}

pub struct WatchRequest<'a> {
    pub device: &'a str,
    pub side: Option<u32>,
    pub native: Option<String>,
    pub again: bool,
    pub session: Option<String>,
}

/// Whether `w`'s chat only looks: another chat's agent is working on its device.
fn looks(w: &Watch) -> bool {
    holder::looking(w.session.as_deref(), &w.udid).is_some()
}

/// Every view of `udid` hears who has it now, the chat it only looks on, if any, and when its
/// recording under way started.
pub(super) fn tell_state(udid: &str) {
    let (state, recording) = (state(udid), super::control::recording(udid));
    let mut all = lock(&WATCHES);
    let Some(map) = all.as_mut() else { return };
    map.retain(|id, w| {
        let looking = holder::looking(w.session.as_deref(), udid);
        w.udid != udid
            || push(
                w,
                id,
                json!({"ev": "state", "state": state, "looking": looking, "recording": recording}),
            )
    });
}

/// `{"op": "sim_watch", "device", "side"?, "again"?}`: answers `{"re", "ok", "watch", "platform", "full"}`,
/// then pushes until `unwatch` or the connection goes. `again`: the view's own reconnect, not the owner's open.
pub fn watch(data: &Path, conn: u64, request: WatchRequest<'_>, re: Value, out: Sender<String>) {
    let WatchRequest {
        device,
        side: shown,
        native,
        again,
        session,
    } = request;
    let answer = |v: Value| {
        let mut v = v;
        v["re"] = re.clone();
        let _ = out.send(v.to_string());
    };
    // A view switched back to starts at once from a list read in the last 10 s (the page polls every
    // 5) that showed the device booted; one that stopped since fails at the helper's start.
    let recent = match lock(&SEEN).as_ref() {
        Some((at, all)) if !again && at.elapsed() < Duration::from_secs(10) => {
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
    let mut target = match super::droid::view(data, &d) {
        Ok(t) => t,
        Err(e) => return answer(json!({"ok": false, "error": e})),
    };
    if let Err(error) = helper::prepare(data, &target, again) {
        return answer(json!({"ok": false, "error": error}));
    }
    let id = format!("{conn}.{}", NEXT.fetch_add(1, Ordering::SeqCst));
    let native = native.filter(|service| {
        cfg!(target_os = "macos") && service.starts_with("sh.brigadier.screens.")
    });
    let native_error =
        (native.is_some() && target["adb"].is_string()).then_some("Android gRPC is unavailable.");
    let native = native.filter(|_| native_error.is_none());
    // Android keeps its native capture separate from the encoded stream.
    let sizing = lock(&SIZING);
    let (joined, post) = {
        let mut all = lock(&WATCHES);
        let map = all.get_or_insert_default();
        let joined = map
            .values()
            .find(|w| w.udid == d.udid && (!d.android() || w.native.is_some() == native.is_some()))
            .map(|w| (w.stream.clone(), w.full.clone(), w.target.clone()));
        let stream = joined.as_ref().map_or(id.clone(), |j| j.0.clone());
        let was = side(map, &stream);
        let had = shared(map, &stream);
        let w = Watch {
            conn,
            udid: d.udid.clone(),
            target: joined.as_ref().map_or(&target, |j| &j.2).clone(),
            out: out.clone(),
            session,
            stream: stream.clone(),
            side: shown,
            full: joined.as_ref().map_or(Value::Null, |j| j.1.clone()),
            held: HashMap::new(),
            native: native.clone(),
            wanted: true,
            video: lag::VideoQueue::default(),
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
        let started = match &native {
            Some(service) => native::start(data, &target, &id, device, shown.unwrap_or(0), service),
            None => upgrade::start(data, &d, &id, &mut target, shown.unwrap_or(0)),
        };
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
            let native_failed = d.android() && native.is_some();
            let ended = json!({"ev": "ended", "error": e, "native": native_failed});
            lock(&WATCHES).get_or_insert_default().retain(|o, w| {
                if w.stream == id && *o != id {
                    push(w, o, ended.clone());
                }
                w.stream != id
            });
            stop(&id, target); // A watch the helper was only slow on may still start: it's stopped again.
            return answer(json!({"ok": false, "error": e, "native": native_failed}));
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
    answer(json!({
        "ok": true, "watch": id, "platform": platform, "full": full,
        "native": native.is_some(), "nativeError": native_error,
    }));
    let recording = super::control::recording(&d.udid);
    if let Some(w) = lock(&WATCHES).get_or_insert_default().get(&id) {
        let looking = holder::looking(w.session.as_deref(), &d.udid);
        push(
            w,
            &id,
            json!({"ev": "state", "state": state(&d.udid), "looking": looking, "recording": recording}),
        );
    }
    super::tail::watching(data, &d);
}

/// `{"op": "sim_watch", "watch", "stop": true}`. The device's last view stops its helper stream.
pub fn unwatch(conn: u64, id: &str) {
    let _sizing = lock(&SIZING);
    let mut all = lock(&WATCHES);
    let map = all.get_or_insert_default();
    if !map.get(id).is_some_and(|w| w.conn == conn) {
        return;
    }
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
pub fn leave(data: &Path, conn: u64) {
    let gone: Vec<String> = (lock(&WATCHES).get_or_insert_default().iter())
        .filter(|(_, w)| w.conn == conn)
        .map(|(id, _)| id.clone())
        .collect();
    gone.iter().for_each(|id| unwatch(conn, id));
    super::views::leave(data, conn);
}

/// An agent's tap at 0–1 `x, y` shows on every view of the device.
pub(super) fn tapped(udid: &str, x: f64, y: f64) {
    tell(udid, json!({"ev": "tap", "x": x, "y": y}));
}

/// A helper line with an `ev`: a stream's `frame` for each of its views, or its `ended`.
pub(super) fn event(mut v: Value) {
    if v["ev"] == "hostQuit" {
        recovery::host_quit();
        return;
    }
    if v["ev"] == "input" {
        let id = v["view"].take();
        if let Some(id) = id.as_str()
            && let Some(w) = lock(&WATCHES).get_or_insert_default().get(id)
        {
            push(w, id, v);
        }
        return;
    }
    let Some(stream) = v["watch"].as_str().map(String::from) else {
        return;
    };
    if v["ev"] == "deviceDown" {
        recovery::device_down(stream);
        return;
    }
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
    let frame = v["ev"] == "frame";
    lock(&WATCHES).get_or_insert_default().retain(|id, w| {
        if w.stream != stream || (frame && w.native.is_some() != native) {
            return true;
        }
        if frame && !native {
            lag::push(w, id, v.clone())
        } else {
            push(w, id, v.clone()) && !ended
        }
    });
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
            .filter(|w| w.target["grpc"].is_string())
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
