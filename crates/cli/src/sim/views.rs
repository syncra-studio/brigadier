//! Where device views live, per session: the Simulators tab's devices and the one in
//! front, each picture in picture's corner and width, and each detached window's bounds, in `sim-views.json` by session id (`@home` / `@home:<key>` for Home drafts), so a relaunch puts
//! them back. Every window's page hears each change, so one window's move shows in the others.
//! The main window keeps every active session's detached device windows open, whichever chat shows.

use super::lock;
use brigadier_core as core;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::Mutex;
use std::sync::mpsc::Sender;
mod front;
mod one;
mod place;
pub(super) use front::front;
pub(super) use place::{Spot, in_panel, place};

/// Each session's layout; an older project-keyed file reads as empty.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct All {
    sessions: BTreeMap<String, Views>,
    /// Each device's chat that last placed it or brought it back: where its live view is.
    live: BTreeMap<String, String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Views {
    rev: u64,
    tabs: Vec<String>,
    active: Option<String>,
    pips: Vec<Pip>,
    windows: Vec<Window>,
    /// Its devices whose live view is in another chat, told to its pages, never kept.
    #[serde(skip)]
    away: BTreeMap<String, one::Away>,
}

impl Page {
    fn on(&self, id: &str) -> bool {
        self.session == id || self.shows.iter().any(|s| s == id)
    }
}

impl Views {
    fn devices(&self) -> HashSet<String> {
        let mut set = HashSet::new();
        set.extend(self.tabs.iter().cloned());
        set.extend(self.pips.iter().map(|p| p.device.clone()));
        set.extend(self.windows.iter().map(|w| w.device.clone()));
        set
    }

    fn remove_device(&mut self, device: &str) -> bool {
        let mut changed = false;
        if let Some(at) = self.tabs.iter().position(|t| t == device) {
            self.tabs.remove(at);
            if self.active.as_deref() == Some(device) {
                self.active = self.tabs.get(at.saturating_sub(1)).cloned();
            }
            changed = true;
        }
        let p = self.pips.len();
        self.pips.retain(|x| x.device != device);
        changed |= self.pips.len() != p;
        let w = self.windows.len();
        self.windows.retain(|x| x.device != device);
        changed |= self.windows.len() != w;
        changed
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct Pip {
    device: String,
    /// `tl`, `tr`, `bl` or `br`.
    corner: String,
    width: u32,
    /// Where it was dropped: its top-left in the main window's pixels; none while at its corner.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    x: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    y: Option<i32>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Window {
    device: String,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
}

/// A page that asked, told every change: the session it asked for last, and every one it has on
/// screen, so an agent's `sim show` can say whether its view is in sight.
struct Page {
    conn: u64,
    out: Sender<String>,
    session: String,
    /// The chats on the main window's screen, more than one in a split.
    shows: Vec<String>,
    /// Those of them whose Simulators tab is in sight.
    sees: Vec<String>,
    /// The main window, whatever page it shows, and whether it's in sight (not minimized or hidden).
    home: bool,
    visible: bool,
}

static PAGES: Mutex<Vec<Page>> = Mutex::new(Vec::new());
static FILE: Mutex<()> = Mutex::new(());

fn read(data: &Path) -> All {
    (fs::read(data.join("sim-views.json")).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn live_owner(data: &Path, id: &str) -> bool {
    if id.is_empty() || id.starts_with("@home") {
        return true;
    }
    let dir = core::session_dir(data, id);
    dir.join("session.json").exists() && core::session::lifecycle(&dir).0.is_none()
}

/// Each active session's detached windows and rev, by session id.
fn every(data: &Path) -> Value {
    let all = read(data);
    let each = all
        .sessions
        .into_iter()
        .filter(|(id, views)| !views.windows.is_empty() && live_owner(data, id))
        .map(|(id, views)| (id, json!({"rev": views.rev, "windows": views.windows})));
    Value::Object(each.collect())
}

fn state(views: &Views, session: &str) -> Value {
    let mut v = serde_json::to_value(views).unwrap_or_default();
    v["ok"] = true.into();
    v["session"] = session.into();
    v["away"] = json!(views.away);
    v
}

/// Who works on `device` changed: each page hears the chat its session only looks on, if any.
pub(super) fn tell_looking(device: &str) {
    lock(&PAGES).retain(|page| {
        let others = page.shows.iter().filter(|s| **s != page.session);
        others.chain([&page.session]).all(|session| {
            let looking = super::holder::looking(Some(session), device);
            let push =
                json!({"sim": "looking", "device": device, "session": session, "looking": looking});
            page.out.send(push.to_string()).is_ok()
        })
    });
}

/// `{"op": "sim_views", "session", "shows"?, "sees"?}` answers the session's layout and tells this
/// page every later change; `set` replaces it if `base` matches `rev`; `window` updates bounds or
/// returns a closed window to that session's tab if it shows none; `theirs` names a device whose
/// view the user opened or moved.
pub fn views(data: &Path, conn: u64, req: &Value, out: &Sender<String>) {
    let _one = lock(&FILE);
    let mut reply = answer(data, conn, req, out);
    reply["re"] = req["id"].clone();
    let _ = out.send(reply.to_string());
}

fn answer(data: &Path, conn: u64, req: &Value, out: &Sender<String>) -> Value {
    let session = req["session"].as_str().unwrap_or("");
    let mut all = read(data);
    let mut views = all.sessions.remove(session).unwrap_or_default();
    one::told(data, &all, session, &mut views);
    if let Some(device) = req["theirs"].as_str() {
        super::warm::theirs(data, device);
        return state(&views, session);
    }
    if let Some(device) = req["claim"].as_str() {
        all.live.insert(device.into(), session.into());
        super::holder::try_lease(data, session, device);
        let rev = views.rev;
        return keep(data, all, session, views, rev, None);
    }
    if let Some(device) = req["window"].as_str() {
        let Some(at) = views.windows.iter().position(|w| w.device == device) else {
            return state(&views, session);
        };
        let b = &req["bounds"];
        let n = |k: &str| b[k].as_i64().unwrap_or_default();
        if b.is_object() {
            let w = &mut views.windows[at];
            // Not the app fitting it to its phone or the screen.
            if b["moved"] == true {
                super::warm::theirs(data, device);
            }
            (w.x, w.y, w.w, w.h) = (n("x") as i32, n("y") as i32, n("w") as u32, n("h") as u32);
        } else {
            // Closed, it comes back to an empty tab; else it stays running, in the picker.
            views.windows.remove(at);
            if views.tabs.is_empty() {
                views.tabs.push(device.into());
                views.active = Some(device.into());
            }
        }
        let rev = views.rev;
        return keep(data, all, session, views, rev, None);
    }
    let Some(set) = req.get("set") else {
        let before = one::owners(data, &read(data));
        let list = |key: &str| {
            (req[key].as_array().into_iter().flatten())
                .filter_map(|s| s.as_str().map(String::from))
                .collect()
        };
        let mut pages = lock(&PAGES);
        pages.retain(|p| p.conn != conn);
        pages.push(Page {
            conn,
            out: out.clone(),
            session: session.into(),
            shows: list("shows"),
            sees: list("sees"),
            home: req["home"] == true,
            visible: req["visible"] != false,
        });
        drop(pages);
        one::seen(data, all, session, &mut views, &before);
        let mut now = state(&views, session);
        if req["home"] == true {
            now["every"] = every(data);
        }
        return now;
    };
    if req["base"].as_u64() != Some(views.rev) {
        let mut now = state(&views, session);
        now["ok"] = false.into();
        now["stale"] = true.into();
        return now;
    }
    let next: Views = match serde_json::from_value(set.clone()) {
        Ok(v) => v,
        Err(e) => return json!({"ok": false, "error": format!("Not a layout: {e}")}),
    };
    let prev_devices = views.devices();
    let next_devices = next.devices();
    for d in next_devices.difference(&prev_devices) {
        all.live.insert(d.clone(), session.into());
    }
    let kept = keep(data, all, session, next, views.rev, None);
    if kept["ok"] == true {
        let added: Vec<String> = next_devices.difference(&prev_devices).cloned().collect();
        for d in &added {
            super::holder::try_lease(data, session, d);
        }
        attached(data, session, added);
        for d in prev_devices.difference(&next_devices) {
            super::holder::unlease(session, d);
        }
    }
    kept
}

fn keep(
    data: &Path,
    mut all: All,
    session: &str,
    mut next: Views,
    rev: u64,
    show: Option<Value>,
) -> Value {
    let corners = ["tl", "tr", "bl", "br"];
    if next
        .pips
        .iter()
        .any(|p| !corners.contains(&p.corner.as_str()))
    {
        return json!({"ok": false, "error": "A picture in picture's corner is tl, tr, bl or br."});
    }
    next.rev = rev + 1;
    let mut views = next.clone();
    // Kept while empty too: a rev that started over would make every later change of its pages stale.
    all.sessions.insert(session.into(), next);
    let others = one::moved(data, &mut all, session, &mut views);
    let bytes = serde_json::to_vec(&all).unwrap_or_default();
    if let Err(e) = core::write_atomic(&data.join("sim-views.json"), &bytes) {
        return json!({"ok": false, "error": e.to_string()});
    }
    broadcast(&views, session, show);
    for (id, told) in others {
        broadcast(&told, &id, None);
    }
    state(&views, session)
}

fn broadcast(views: &Views, session: &str, show: Option<Value>) {
    let mut push = state(views, session);
    push["sim"] = "views".into();
    push["ev"] = "views".into();
    if let Some(show) = show {
        push["show"] = show;
    }
    let push = push.to_string();
    lock(&PAGES).retain(|page| page.out.send(push.clone()).is_ok());
}

/// Carries a Home draft's open device views into the newly started session `to`, clearing `home`.
pub fn carry(data: &Path, home: &str, to: &str) {
    super::records::transfer_used(data, home, to);
    let _one = lock(&FILE);
    let mut all = read(data);
    let Some(mut carried) = all.sessions.remove(home) else {
        return;
    };
    let devices = carried.devices();
    if devices.is_empty() {
        return;
    }
    let home_rev = carried.rev;
    carried.rev = 1;
    all.live
        .values_mut()
        .filter(|s| *s == home)
        .for_each(|s| *s = to.into());
    let empty = Views {
        rev: home_rev + 1,
        ..Views::default()
    };
    all.sessions.insert(home.into(), empty.clone());
    all.sessions.insert(to.into(), carried.clone());
    one::told(data, &all, to, &mut carried);
    let bytes = serde_json::to_vec(&all).unwrap_or_default();
    if core::write_atomic(&data.join("sim-views.json"), &bytes).is_ok() {
        broadcast(&empty, home, None);
        broadcast(&carried, to, None);
        for d in devices {
            super::holder::try_lease(data, to, &d);
        }
    }
}

/// Closes any detached device windows belonging to an archived session.
pub(super) fn clear_windows(data: &Path, session: &str) {
    let _one = lock(&FILE);
    let mut all = read(data);
    let Some(mut views) = all.sessions.remove(session) else {
        return;
    };
    if views.windows.is_empty() {
        return;
    }
    views.windows.clear();
    let rev = views.rev;
    let _ = keep(data, all, session, views, rev, None);
}

/// Drops a deleted session's device views and closes any detached windows it had.
pub(super) fn remove_session(data: &Path, session: &str) {
    let _one = lock(&FILE);
    let mut all = read(data);
    let Some(old) = all.sessions.remove(session) else {
        return;
    };
    let mut empty = Views {
        rev: old.rev + 1,
        ..Views::default()
    };
    let others = one::moved(data, &mut all, session, &mut empty);
    let bytes = serde_json::to_vec(&all).unwrap_or_default();
    if core::write_atomic(&data.join("sim-views.json"), &bytes).is_ok() {
        broadcast(&empty, session, None);
        for (id, told) in others {
            broadcast(&told, &id, None);
        }
    }
}

/// The owner attached `devices` in `session`'s view: each is the session's, so one Brigadier
/// started shuts down once no live session uses it; one the owner started stays theirs.
fn attached(data: &Path, session: &str, devices: Vec<String>) {
    if session.is_empty() {
        return;
    }
    for d in devices {
        super::records::used(data, session, &d);
        super::simctl::sync_clipboard(data, &d);
    }
}

/// A removed project's Home draft: its views go, and the devices it alone used shut down.
pub fn remove_project_home(data: &Path, project: &str) {
    let home = format!("@home:{project}");
    remove_session(data, &home);
    super::holder::unlease_session(&home);
    let devices = super::records::let_go(data, &home);
    super::settle(data, devices);
}

/// `device` shut down with its work done: its view closes wherever it is, and each Simulators tab an
/// agent opened closes once empty.
pub(super) fn close(data: &Path, device: &str) {
    for session in remove_device(data, device) {
        close_empty(data, &session);
    }
}

/// `session`'s Simulators tab closes if it's empty and an agent opened it, and its pages hear so.
fn close_empty(data: &Path, session: &str) {
    let empty = || {
        let views = read(data).sessions.remove(session).unwrap_or_default();
        views.tabs.is_empty().then_some(views)
    };
    // Never holding `FILE`: the tab's close takes the session's lock.
    if empty().is_none() || !crate::tabs::close_agents(data, session) {
        return;
    }
    let _one = lock(&FILE);
    if let Some(mut views) = empty() {
        one::told(data, &read(data), session, &mut views);
        broadcast(
            &views,
            session,
            Some(json!({"in": "closed", "chat": session})),
        );
    }
}

/// Removes a deleted simulator/emulator from every session's saved views: those that had it.
pub(super) fn remove_device(data: &Path, device: &str) -> Vec<String> {
    let _one = lock(&FILE);
    let mut all = read(data);
    all.live.remove(device);
    let mut changed = vec![];
    for (session, views) in &mut all.sessions {
        if views.remove_device(device) {
            views.rev += 1;
            changed.push((session.clone(), views.clone()));
        }
    }
    if changed.is_empty() {
        return vec![];
    }
    let bytes = serde_json::to_vec(&all).unwrap_or_default();
    if core::write_atomic(&data.join("sim-views.json"), &bytes).is_err() {
        return vec![];
    }
    (changed.into_iter())
        .map(|(session, mut views)| {
            one::told(data, &all, &session, &mut views);
            broadcast(&views, &session, None);
            session
        })
        .collect()
}

/// The connection went: a chat it alone showed is out of sight, so a device's live view may move.
pub(super) fn leave(data: &Path, conn: u64) {
    let _one = lock(&FILE);
    let all = read(data);
    let before = one::owners(data, &all);
    lock(&PAGES).retain(|p| p.conn != conn);
    one::seen(data, all, "", &mut Views::default(), &before);
}
