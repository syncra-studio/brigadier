//! Where device views live, per project (owner, 2026-12-06; D55 was app-wide): the Devices panel's tabs
//! and the one in front (D64), whether it's expanded, each picture in picture's corner and width, each
//! window's bounds and each main-area tab's session, in `sim-views.json` by project id ("" for Chats),
//! so a relaunch puts them back. Every window's page hears each change, so one window's move shows in
//! the others. A device another project has (owners.rs) is in no other project's layout. The main
//! window keeps every project's device windows open, whichever project it shows (owner, 2026-12-07).

use super::lock;
use brigadier_core as core;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;
use std::path::Path;
use std::sync::Mutex;
use std::sync::mpsc::Sender;

/// Each project's layout; the app-wide one from before reads as none.
#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct All {
    projects: std::collections::BTreeMap<String, Views>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Views {
    rev: u64,
    tabs: Vec<String>,
    active: Option<String>,
    expanded: bool,
    pips: Vec<Pip>,
    windows: Vec<Window>,
    mains: Vec<Main>,
}

/// A device in a session's main-area tab (D77); `owner` "" until the main window's session takes it.
/// `open`: an agent's `sim show --in tab` for chat `owner`, whose tab opens once that chat shows.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Main {
    device: String,
    owner: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    open: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Pip {
    device: String,
    /// `tl`, `tr`, `bl` or `br`.
    corner: String,
    width: u32,
    /// Where it was dropped (D121): its top-left in the main window's pixels; none while at its corner.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    x: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    y: Option<i32>,
    /// Shrunk to a bubble: its screen in a circle, opened again by a click.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    bubble: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Window {
    device: String,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
}

/// A page that asked, told every change: the project it shows, whether it's the main window's, and
/// the chat that one shows, so an agent's `sim show` can say whether its view is in sight.
struct Page {
    conn: u64,
    out: Sender<String>,
    project: String,
    main: bool,
    shows: String,
    /// The main window, whatever page it shows, and whether it's in sight (not minimized or hidden).
    home: bool,
    visible: bool,
}

/// The pages that asked, by connection.
static PAGES: Mutex<Vec<Page>> = Mutex::new(Vec::new());
/// One change at a time, so a rev only grows.
static FILE: Mutex<()> = Mutex::new(());

fn read(data: &Path) -> All {
    (fs::read(data.join("sim-views.json")).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// `project`'s layout, without the devices another project has.
fn layout(data: &Path, all: &mut All, project: &str) -> Views {
    let mut views = all.projects.remove(project).unwrap_or_default();
    let gone = super::owners::elsewhere(data, project);
    let here = |d: &String| !gone.contains(d);
    views.tabs.retain(here);
    views.active = views.active.filter(here);
    views.pips.retain(|p| here(&p.device));
    views.windows.retain(|w| here(&w.device));
    views.mains.retain(|m| here(&m.device));
    views
}

/// Each project's windows and rev, by project: projects since removed have none.
fn every(data: &Path) -> Value {
    let mut all = read(data);
    let known = core::projects::list(data).unwrap_or_default();
    let ids = all.projects.keys().cloned().collect::<Vec<_>>();
    let ids = ids
        .into_iter()
        .filter(|id| id.is_empty() || known.iter().any(|p| &p.id == id));
    let each = ids.map(|id| {
        let views = layout(data, &mut all, &id);
        (id, json!({"rev": views.rev, "windows": views.windows}))
    });
    Value::Object(each.collect())
}

fn state(views: &Views, project: &str) -> Value {
    let mut v = serde_json::to_value(views).unwrap_or_default();
    v["ok"] = true.into();
    v["project"] = project.into();
    v
}

/// `{"op": "sim_views", "project", "main"?, "shows"?}` answers the project's layout and tells this page every later change
/// (`main`: the main window's page, `shows`: the chat it shows);
/// the main window's (`home`) also gets `every` project's windows, as it keeps them all open;
/// `{"op": "sim_views", "project", "set": {tabs, active, expanded, pips, windows, mains}, "base": rev}` replaces it
/// if `base` is still the rev; else it answers `stale` with the layout now, for the page to redo its change on;
/// `{"op": "sim_views", "project", "window": device, "bounds"?: {x, y, w, h}}`: that project's device window moved,
/// or closed, which sends its device home to the panel; one whose device moved on already changes nothing.
/// Each push names its project, for the pages showing it and the main window's list of every window.
/// The reply goes out under the lock pushes go out under, so no later change's push comes before it.
pub fn views(data: &Path, conn: u64, req: &Value, out: &Sender<String>) {
    let _one = lock(&FILE);
    let mut reply = answer(data, conn, req, out);
    reply["re"] = req["id"].clone();
    let _ = out.send(reply.to_string());
}

fn answer(data: &Path, conn: u64, req: &Value, out: &Sender<String>) -> Value {
    let project = req["project"].as_str().unwrap_or("");
    let mut all = read(data);
    let mut views = layout(data, &mut all, project);
    if let Some(device) = req["window"].as_str() {
        let Some(at) = views.windows.iter().position(|w| w.device == device) else {
            return state(&views, project);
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
        return keep(data, all, project, views, rev, None);
    }
    let Some(set) = req.get("set") else {
        let mut pages = lock(&PAGES);
        pages.retain(|p| p.conn != conn);
        pages.push(Page {
            conn,
            out: out.clone(),
            project: project.into(),
            main: req["main"] == true,
            shows: req["shows"].as_str().unwrap_or("").into(),
            home: req["home"] == true,
            visible: req["visible"] != false,
        });
        let mut now = state(&views, project);
        if req["home"] == true {
            now["every"] = every(data);
        }
        return now;
    };
    if req["base"].as_u64() != Some(views.rev) {
        let mut now = state(&views, project);
        now["ok"] = false.into();
        now["stale"] = true.into();
        return now;
    }
    let next: Views = match serde_json::from_value(set.clone()) {
        Ok(v) => v,
        Err(e) => return json!({"ok": false, "error": format!("Not a layout: {e}")}),
    };
    keep(data, all, project, next, views.rev, None)
}

/// `next` is `project`'s layout after `rev`, kept and told to every page; `show` asks the main
/// window to bring that device in sight.
fn keep(
    data: &Path,
    mut all: All,
    project: &str,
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
    let shown = (next.tabs.iter().map(String::as_str))
        .chain(next.pips.iter().map(|p| p.device.as_str()))
        .chain(next.windows.iter().map(|w| w.device.as_str()))
        .chain(next.mains.iter().map(|m| m.device.as_str()))
        .filter(|id| !id.starts_with("new:"));
    if let Err(error) = super::owners::claim_views(data, project, shown) {
        return json!({"ok": false, "error": error});
    }
    all.projects.insert(project.into(), next);
    let bytes = serde_json::to_vec(&all).unwrap_or_default();
    if let Err(e) = core::write_atomic(&data.join("sim-views.json"), &bytes) {
        return json!({"ok": false, "error": e.to_string()});
    }
    let views = &all.projects[project];
    let mut push = state(views, project);
    push["sim"] = "views".into();
    push["ev"] = "views".into();
    if let Some(show) = show {
        push["show"] = show;
    }
    let push = push.to_string();
    lock(&PAGES).retain(|page| page.out.send(push.clone()).is_ok());
    state(views, project)
}

/// Where an agent's `sim show` puts a device, or `Hide` for nowhere.
pub(super) enum Spot<'a> {
    /// A main-area tab in this chat.
    Tab(&'a str),
    /// The Devices panel, opened in this chat.
    Panel(&'a str),
    /// At this corner; None keeps the one it has, else the app's own default.
    Pip(Option<&'a str>),
    Window,
    /// Where it is already, opening the Devices panel in this chat if the view is there or new.
    Stay(&'a str),
    Hide,
}

/// What's true once a device is placed: where it was, and whether a main window shows its project
/// and, for a tab or the Devices panel, its chat.
pub(super) struct Placed {
    pub was: Option<&'static str>,
    /// Where it is now: `tab`, `panel`, `pip` or `window`; "" once hidden.
    pub now: &'static str,
    /// The chat whose tab or Devices panel comes forward.
    pub chat: String,
    /// A picture in picture's corner now.
    pub corner: String,
    pub project_open: bool,
    pub chat_open: bool,
    /// The main window has this project, whatever its page.
    pub home_open: bool,
    /// The main window is open, whatever it shows: it opens every project's device windows.
    pub main_open: bool,
    /// Its chat page is minimized or hidden.
    pub hidden: bool,
}

/// Where `device` is in `views`.
fn place_of(views: &Views, device: &str) -> Option<&'static str> {
    let is = |d: &String| d == device;
    match () {
        _ if views.windows.iter().any(|w| is(&w.device)) => Some("window"),
        _ if views.pips.iter().any(|p| is(&p.device)) => Some("pip"),
        _ if views.mains.iter().any(|m| is(&m.device)) => Some("tab"),
        _ if views.tabs.iter().any(is) => Some("panel"),
        _ => None,
    }
}

/// An agent's move of `device` in `project`'s layout, kept as a page's own move is: every window
/// hears it, and the main window brings it in sight.
pub(super) fn place(
    data: &Path,
    project: &str,
    device: &str,
    spot: Spot,
) -> Result<Placed, String> {
    let _one = lock(&FILE);
    let mut all = read(data);
    let mut views = layout(data, &mut all, project);
    let (rev, was) = (views.rev, place_of(&views, device));
    let pip = (views.pips.iter().find(|p| p.device == device)).map(|p| (p.corner.clone(), p.width));
    let window = (views.windows.iter().find(|w| w.device == device)).map(|w| (w.x, w.y, w.w, w.h));
    let d = device.to_string();
    let mut at = String::new();
    let mut chat = String::new();
    let name = match (spot, was) {
        // Left where the owner has it, a window's bounds and a dropped PiP's spot with it: only brought in sight, the
        // panel's tab in front, a main-area tab opened again in its chat, both in their place and order.
        (Spot::Stay(owner), Some(was)) => {
            at = pip.map(|p| p.0).unwrap_or_default();
            if was == "panel" {
                views.active = Some(d);
                chat = owner.into();
            }
            if let Some(main) = views.mains.iter_mut().find(|m| m.device == device) {
                main.open = true;
                chat = main.owner.clone();
            }
            was
        }
        (spot, _) => {
            // Nowhere first, as the page's `without`: the panel's front tab falls to the one before it.
            if let Some(at) = views.tabs.iter().position(|t| t == device) {
                views.tabs.remove(at);
                if views.active.as_deref() == Some(device) {
                    views.active = views.tabs.get(at.saturating_sub(1)).cloned();
                }
            }
            views.pips.retain(|p| p.device != device);
            views.windows.retain(|w| w.device != device);
            views.mains.retain(|m| m.device != device);
            match spot {
                Spot::Panel(owner) | Spot::Stay(owner) => {
                    chat = owner.into();
                    views.tabs.push(d.clone());
                    views.active = Some(d);
                    "panel"
                }
                Spot::Tab(owner) => {
                    chat = owner.into();
                    views.mains.push(Main {
                        device: d,
                        owner: owner.into(),
                        open: true,
                    });
                    "tab"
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
                        bubble: false,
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
    // An expanded Devices panel covers the chat, its tabs and PiPs with it: one placed there brings the chat back.
    if matches!(name, "tab" | "pip") {
        views.expanded = false;
    }
    let show = (!name.is_empty()).then(|| json!({"device": device, "in": name, "chat": chat}));
    let kept = keep(data, all, project, views, rev, show);
    if kept["ok"] != true {
        return Err(kept["error"]
            .as_str()
            .unwrap_or("The layout wasn't kept.")
            .into());
    }
    let pages = lock(&PAGES);
    let homes = || pages.iter().filter(|p| p.home && p.project == project);
    let mains = || homes().filter(|p| p.main);
    Ok(Placed {
        was,
        now: name,
        corner: at,
        project_open: mains().next().is_some(),
        chat_open: mains().any(|p| !chat.is_empty() && p.shows == chat),
        home_open: homes().next().is_some(),
        main_open: pages.iter().any(|p| p.home),
        hidden: mains().next().is_some() && !mains().any(|p| p.visible),
        chat,
    })
}

/// The connection went.
pub(super) fn leave(conn: u64) {
    lock(&PAGES).retain(|p| p.conn != conn);
}
