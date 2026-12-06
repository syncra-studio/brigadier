//! Where device views live, per project (owner, 2026-12-06; D55 was app-wide): the Devices panel's tabs
//! and the one in front (D64), whether it's expanded, each picture in picture's corner and width, each
//! window's bounds and each main-area tab's session, in `sim-views.json` by project id ("" for Chats),
//! so a relaunch puts them back. Every window's page hears each change, so one window's move shows in
//! the others. A device another project has (owners.rs) is in no other project's layout.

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
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Main {
    device: String,
    owner: String,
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

/// The pages that asked, by connection, each told every change.
static PAGES: Mutex<Vec<(u64, Sender<String>)>> = Mutex::new(Vec::new());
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

fn state(views: &Views, project: &str) -> Value {
    let mut v = serde_json::to_value(views).unwrap_or_default();
    v["ok"] = true.into();
    v["project"] = project.into();
    v
}

/// `{"op": "sim_views", "project"}` answers the project's layout and tells this page every later change;
/// `{"op": "sim_views", "project", "set": {tabs, active, expanded, pips, windows, mains}, "base": rev}` replaces it
/// if `base` is still the rev; else it answers `stale` with the layout now, for the page to redo its change on.
/// Each push names its project, for the pages showing it.
pub fn views(data: &Path, conn: u64, req: &Value, out: &Sender<String>) -> Value {
    let _one = lock(&FILE);
    let project = req["project"].as_str().unwrap_or("");
    let mut all = read(data);
    let mut views = layout(data, &mut all, project);
    let Some(set) = req.get("set") else {
        let mut pages = lock(&PAGES);
        if !pages.iter().any(|(c, _)| *c == conn) {
            pages.push((conn, out.clone()));
        }
        return state(&views, project);
    };
    if req["base"].as_u64() != Some(views.rev) {
        let mut now = state(&views, project);
        now["ok"] = false.into();
        now["stale"] = true.into();
        return now;
    }
    let mut next: Views = match serde_json::from_value(set.clone()) {
        Ok(v) => v,
        Err(e) => return json!({"ok": false, "error": format!("Not a layout: {e}")}),
    };
    let corners = ["tl", "tr", "bl", "br"];
    if next
        .pips
        .iter()
        .any(|p| !corners.contains(&p.corner.as_str()))
    {
        return json!({"ok": false, "error": "A picture in picture's corner is tl, tr, bl or br."});
    }
    next.rev = views.rev + 1;
    views = next;
    let shown = (views.tabs.iter().map(String::as_str))
        .chain(views.pips.iter().map(|p| p.device.as_str()))
        .chain(views.windows.iter().map(|w| w.device.as_str()))
        .chain(views.mains.iter().map(|m| m.device.as_str()))
        .filter(|id| !id.starts_with("new:"));
    if let Err(error) = super::owners::claim_views(data, project, shown) {
        return json!({"ok": false, "error": error});
    }
    all.projects.insert(project.into(), views);
    let bytes = serde_json::to_vec(&all).unwrap_or_default();
    if let Err(e) = core::write_atomic(&data.join("sim-views.json"), &bytes) {
        return json!({"ok": false, "error": e.to_string()});
    }
    let views = &all.projects[project];
    let mut push = state(views, project);
    push["sim"] = "views".into();
    push["ev"] = "views".into();
    let push = push.to_string();
    lock(&PAGES).retain(|(_, page)| page.send(push.clone()).is_ok());
    state(views, project)
}

/// The connection went.
pub(super) fn leave(conn: u64) {
    lock(&PAGES).retain(|(c, _)| *c != conn);
}
