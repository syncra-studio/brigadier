//! An agent's `sim show`: where it puts a device in its chat's layout.

use super::{FILE, PAGES, Pip, Views, Window, close_empty, keep, read};
use crate::sim::lock;
use serde_json::json;
use std::path::Path;

/// Where an agent's `sim show` puts a device, or `Hide` for nowhere.
pub(in crate::sim) enum Spot<'a> {
    /// The Simulators tab, opened in this session.
    Panel,
    /// At this corner; None keeps the one it has, else the app's own default.
    Pip(Option<&'a str>),
    Window,
    /// Where it is already, opening the Simulators tab in this session if the view is there or new.
    Stay,
    Hide,
}

/// What's true once a device is placed: where it was, and whether a main window shows it there.
pub(in crate::sim) struct Placed {
    pub was: Option<&'static str>,
    /// Where it is now: `panel`, `pip` or `window`; "" once hidden.
    pub now: &'static str,
    /// A picture in picture's corner now.
    pub corner: String,
    pub chat_open: bool,
    /// The main window is open, whatever it shows: it opens every session's device windows.
    pub main_open: bool,
    /// Its chat page is minimized or hidden.
    pub hidden: bool,
}

pub(super) fn place_of(views: &Views, device: &str) -> Option<&'static str> {
    let is = |d: &String| d == device;
    match () {
        _ if views.windows.iter().any(|w| is(&w.device)) => Some("window"),
        _ if views.pips.iter().any(|p| is(&p.device)) => Some("pip"),
        _ if views.tabs.iter().any(is) => Some("panel"),
        _ => None,
    }
}

/// Whether `spot` puts `device` in `session`'s Simulators tab: opened first, before its pages hear of
/// the view and open it themselves, so it's kept as the agent's.
pub(in crate::sim) fn in_panel(data: &Path, session: &str, device: &str, spot: &Spot) -> bool {
    let at = |d| (read(data).sessions.get(session)).and_then(|v| place_of(v, d));
    match spot {
        Spot::Panel => true,
        Spot::Stay => matches!(at(device), None | Some("panel")),
        _ => false,
    }
}

/// An agent's move of `device` in `session`'s layout, kept as a page's own move is.
pub(in crate::sim) fn place(
    data: &Path,
    session: &str,
    device: &str,
    spot: Spot,
) -> Result<Placed, String> {
    let one = lock(&FILE);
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
    if !name.is_empty() {
        all.live.insert(device.into(), session.into());
    }
    let show = (!name.is_empty()).then(|| json!({"device": device, "in": name, "chat": session}));
    let kept = keep(data, all, session, views, rev, show);
    if kept["ok"] != true {
        return Err(kept["error"]
            .as_str()
            .unwrap_or("The layout wasn't kept.")
            .into());
    }
    drop(one);
    // Hide closes the view; the device stays attached and running.
    if name.is_empty() {
        close_empty(data, session);
    }
    let pages = lock(&PAGES);
    // A split's pictures in picture are only its session's last used.
    let showing = || {
        pages.iter().filter(|p| match name {
            "pip" => p.home && p.session == session,
            _ => p.home && p.shows.iter().any(|s| s == session),
        })
    };
    Ok(Placed {
        was,
        now: name,
        corner: at,
        chat_open: showing().next().is_some(),
        main_open: pages.iter().any(|p| p.home),
        hidden: showing().next().is_some() && !showing().any(|p| p.visible),
    })
}
