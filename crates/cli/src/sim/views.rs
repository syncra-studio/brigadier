//! Where device views live, per session: the Devices panel's tabs and the one in front, whether
//! it's expanded, each picture in picture's corner and width, and each detached window's bounds,
//! in `sim-views.json` by session id (`@home` / `@home:<key>` for Home drafts), so a relaunch puts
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

/// Each session's layout; an older project-keyed file reads as empty.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct All {
    sessions: BTreeMap<String, Views>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Views {
    rev: u64,
    tabs: Vec<String>,
    active: Option<String>,
    expanded: bool,
    pips: Vec<Pip>,
    windows: Vec<Window>,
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

/// A page that asked, told every change: the session it shows, whether it's the main window's, and
/// the chat that one shows, so an agent's `sim show` can say whether its view is in sight.
struct Page {
    conn: u64,
    out: Sender<String>,
    main: bool,
    shows: String,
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
    v
}

/// Broadcasts a sticky lease update to all open pages so pickers and views update at once.
pub(super) fn tell_lease(device: &str, lease: Option<&str>) {
    let push = json!({"sim": "lease", "ev": "lease", "device": device, "lease": lease}).to_string();
    lock(&PAGES).retain(|page| page.out.send(push.clone()).is_ok());
}

/// `{"op": "sim_views", "session", "main"?, "shows"?}` answers the session's layout and tells this
/// page every later change; `set` replaces it if `base` matches `rev`; `window` updates bounds or
/// returns a closed window back to that session's panel.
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
    if let Some(device) = req["window"].as_str() {
        let Some(at) = views.windows.iter().position(|w| w.device == device) else {
            return state(&views, session);
        };
        let b = &req["bounds"];
        let n = |k: &str| b[k].as_i64().unwrap_or_default();
        if b.is_object() {
            let w = &mut views.windows[at];
            (w.x, w.y, w.w, w.h) = (n("x") as i32, n("y") as i32, n("w") as u32, n("h") as u32);
        } else {
            views.windows.remove(at);
            views.tabs.retain(|t| t != device);
            views.tabs.push(device.into());
            views.active = Some(device.into());
        }
        let rev = views.rev;
        return keep(data, all, session, views, rev, None);
    }
    let Some(set) = req.get("set") else {
        let mut pages = lock(&PAGES);
        pages.retain(|p| p.conn != conn);
        pages.push(Page {
            conn,
            out: out.clone(),
            main: req["main"] == true,
            shows: req["shows"].as_str().unwrap_or("").into(),
            home: req["home"] == true,
            visible: req["visible"] != false,
        });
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
    let empty = next.tabs.is_empty() && next.pips.is_empty() && next.windows.is_empty();
    let views = next.clone();
    if empty {
        all.sessions.remove(session);
    } else {
        all.sessions.insert(session.into(), next);
    }
    let bytes = serde_json::to_vec(&all).unwrap_or_default();
    if let Err(e) = core::write_atomic(&data.join("sim-views.json"), &bytes) {
        return json!({"ok": false, "error": e.to_string()});
    }
    broadcast(&views, session, show);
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

/// Where an agent's `sim show` puts a device, or `Hide` for nowhere.
pub(super) enum Spot<'a> {
    /// The Devices panel, opened in this session.
    Panel,
    /// At this corner; None keeps the one it has, else the app's own default.
    Pip(Option<&'a str>),
    Window,
    /// Where it is already, opening the Devices panel in this session if the view is there or new.
    Stay,
    Hide,
}

/// What's true once a device is placed: where it was, and whether a main window shows this chat.
pub(super) struct Placed {
    pub was: Option<&'static str>,
    /// Where it is now: `panel`, `pip` or `window`; "" once hidden.
    pub now: &'static str,
    /// The chat whose Devices panel comes forward.
    pub chat: String,
    /// A picture in picture's corner now.
    pub corner: String,
    pub chat_open: bool,
    /// The main window is open, whatever it shows: it opens every session's device windows.
    pub main_open: bool,
    /// Its chat page is minimized or hidden.
    pub hidden: bool,
}

fn place_of(views: &Views, device: &str) -> Option<&'static str> {
    let is = |d: &String| d == device;
    match () {
        _ if views.windows.iter().any(|w| is(&w.device)) => Some("window"),
        _ if views.pips.iter().any(|p| is(&p.device)) => Some("pip"),
        _ if views.tabs.iter().any(is) => Some("panel"),
        _ => None,
    }
}

/// An agent's move of `device` in `session`'s layout, kept as a page's own move is.
pub(super) fn place(
    data: &Path,
    session: &str,
    device: &str,
    spot: Spot,
) -> Result<Placed, String> {
    let _one = lock(&FILE);
    let mut all = read(data);
    let mut views = all.sessions.remove(session).unwrap_or_default();
    let (rev, was) = (views.rev, place_of(&views, device));
    let pip = (views.pips.iter().find(|p| p.device == device)).map(|p| (p.corner.clone(), p.width));
    let window = (views.windows.iter().find(|w| w.device == device)).map(|w| (w.x, w.y, w.w, w.h));
    let d = device.to_string();
    let mut at = String::new();
    let name = match (spot, was) {
        (Spot::Stay, Some(was)) => {
            at = pip.map(|p| p.0).unwrap_or_default();
            if was == "panel" {
                views.active = Some(d);
            }
            was
        }
        (spot, _) => {
            views.remove_device(device);
            match spot {
                Spot::Panel | Spot::Stay => {
                    views.tabs.push(d.clone());
                    views.active = Some(d);
                    "panel"
                }
                Spot::Pip(corner) => {
                    let (kept, width) = pip.unwrap_or(("tr".into(), 180));
                    at = corner.map(String::from).unwrap_or(kept);
                    let corner = at.clone();
                    views.pips.push(Pip {
                        device: d,
                        corner,
                        width,
                        x: None,
                        y: None,
                    });
                    "pip"
                }
                Spot::Window => {
                    let (x, y, w, h) = window.unwrap_or((160, 80, 380, 820));
                    views.windows.push(Window {
                        device: d,
                        x,
                        y,
                        w,
                        h,
                    });
                    "window"
                }
                Spot::Hide => "",
            }
        }
    };
    if name == "pip" {
        views.expanded = false;
    }
    let show = (!name.is_empty()).then(|| json!({"device": device, "in": name, "chat": session}));
    let kept = keep(data, all, session, views, rev, show);
    if kept["ok"] != true {
        return Err(kept["error"]
            .as_str()
            .unwrap_or("The layout wasn't kept.")
            .into());
    }
    // Hide closes the view; the device stays attached and running.
    let pages = lock(&PAGES);
    let showing = || {
        pages
            .iter()
            .filter(|p| p.home && p.main && p.shows == session)
    };
    Ok(Placed {
        was,
        now: name,
        corner: at,
        chat: session.into(),
        chat_open: showing().next().is_some(),
        main_open: pages.iter().any(|p| p.home),
        hidden: showing().next().is_some() && !showing().any(|p| p.visible),
    })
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
    all.sessions.insert(to.into(), carried.clone());
    let bytes = serde_json::to_vec(&all).unwrap_or_default();
    if core::write_atomic(&data.join("sim-views.json"), &bytes).is_ok() {
        let empty = Views {
            rev: home_rev + 1,
            ..Views::default()
        };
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
    let empty = Views {
        rev: old.rev + 1,
        ..Views::default()
    };
    let bytes = serde_json::to_vec(&all).unwrap_or_default();
    if core::write_atomic(&data.join("sim-views.json"), &bytes).is_ok() {
        broadcast(&empty, session, None);
    }
}

/// The owner attached `devices` in `session`'s view: each is the session's, and one already up is
/// adopted, so it shuts down once no live session uses it. Listed off the page's call.
fn attached(data: &Path, session: &str, devices: Vec<String>) {
    if devices.is_empty() || session.is_empty() {
        return;
    }
    let (data, session) = (data.to_path_buf(), session.to_string());
    std::thread::spawn(move || {
        let all = super::verbs::devices().unwrap_or_default();
        for d in devices {
            match all.iter().any(|x| x.udid == d && (x.booted || x.booting)) {
                true => super::records::adopt(&data, &session, &d),
                false => super::records::used(&data, &session, &d),
            }
        }
    });
}

/// A removed project's Home draft: its views go, and the devices it alone used shut down.
pub fn remove_project_home(data: &Path, project: &str) {
    let home = format!("@home:{project}");
    remove_session(data, &home);
    super::holder::unlease_session(&home);
    let devices = super::records::let_go(data, &home);
    super::settle(data, devices);
}

/// Removes a deleted simulator/emulator from every session's saved views.
pub(super) fn remove_device(data: &Path, device: &str) {
    let _one = lock(&FILE);
    let mut all = read(data);
    let mut changed = vec![];
    for (session, views) in &mut all.sessions {
        if views.remove_device(device) {
            views.rev += 1;
            changed.push((session.clone(), views.clone()));
        }
    }
    if changed.is_empty() {
        return;
    }
    all.sessions
        .retain(|_, v| !v.tabs.is_empty() || !v.pips.is_empty() || !v.windows.is_empty());
    let bytes = serde_json::to_vec(&all).unwrap_or_default();
    if core::write_atomic(&data.join("sim-views.json"), &bytes).is_ok() {
        for (session, views) in changed {
            broadcast(&views, &session, None);
        }
    }
}

/// The connection went.
pub(super) fn leave(conn: u64) {
    lock(&PAGES).retain(|p| p.conn != conn);
}
