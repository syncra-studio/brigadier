//! `brigadier sim show` and `hide`: an agent places a device's view in its project's layout, as the
//! owner's own move is kept (views.rs), and is told what's true afterwards. A chat's lead runs these
//! and the lifecycle itself; its driving verbs go to a worker.

use super::Words;
use crate::sim::simctl::Device;
use crate::sim::views::{self, Spot};
use serde_json::Value;
use std::path::Path;

/// What a lead runs itself: it holds no device for them (a boot leaves no hold its worker meets).
pub(in crate::sim) const LEADS: [&str; 7] = [
    "list",
    "boot",
    "shutdown",
    "show",
    "hide",
    "screenshot",
    "logs",
];

/// A session's title in the rows, else its id.
pub(in crate::sim) fn title(rows: &[Value], id: &str) -> String {
    (rows.iter().find(|r| r["id"] == id))
        .and_then(|r| r["title"].as_str().map(String::from))
        .unwrap_or_else(|| id.into())
}

/// What a boot's answer says of who drives the device next: a lead's boot holds nothing, but a worker that
/// held the device already still does, by name.
pub(super) fn after_boot(lead: bool, me: &str, udid: &str, rows: &[Value]) -> String {
    match (lead, crate::sim::holder::holder(udid).filter(|h| h != me)) {
        (true, Some(h)) => format!(
            "The session \"{}\" holds it till its turn ends.",
            title(rows, &h)
        ),
        (true, None) => "Nobody holds it: a worker's first action takes it.".into(),
        (false, _) => "It's yours till your turn ends; brigadier sim install <app> next.".into(),
    }
}

/// The chat `me` works in: a worker's is its lead's, up its parents.
fn chat_of(rows: &[Value], me: &str) -> String {
    let mut at = me.to_string();
    for _ in 0..8 {
        let parent = (rows.iter().find(|r| r["id"] == at.as_str()))
            .and_then(|r| r["worker"]["parent"].as_str().map(String::from));
        match parent {
            Some(p) if p != at => at = p,
            _ => break,
        }
    }
    at
}

fn corner_words(corner: &str) -> &'static str {
    match corner {
        "tl" => "top left",
        "bl" => "bottom left",
        "br" => "bottom right",
        _ => "top right",
    }
}

fn where_words(at: &str) -> &'static str {
    match at {
        "tab" => "a main-area tab",
        "pip" => "a picture in picture",
        "window" => "its own window",
        _ => "the Devices panel",
    }
}

/// Adds a newly booted device to the Devices panel (or keeps it where the owner already has it).
pub(in crate::sim) fn on_boot(
    data: &Path,
    me: &str,
    project: &str,
    udid: &str,
    rows: &dyn Fn() -> Vec<Value>,
) {
    let chat = chat_of(&rows(), me);
    if let Ok(placed) = views::place(data, project, udid, Spot::Stay(&chat))
        && placed.now == "panel"
    {
        let args = ["panel", &placed.chat, "view", "device"].map(String::from);
        let _ = crate::panel::run(data, &args);
    }
}

pub(in crate::sim) fn run(
    data: &Path,
    me: &str,
    project: &str,
    d: &Device,
    w: &Words,
    rows: &dyn Fn() -> Vec<Value>,
) -> Result<String, String> {
    let corner = w.get("--corner");
    if corner.is_some_and(|c| !["tl", "tr", "bl", "br"].contains(&c)) {
        return Err("Not shown: --corner is tl, tr, bl or br.".into());
    }
    let into = match w.get("--in") {
        None if corner.is_some() => "pip",
        None => "",
        Some(at @ ("tab" | "panel" | "pip" | "window")) => at,
        Some(other) => {
            return Err(format!(
                "Not shown: --in is tab, panel, pip or window, not {other}."
            ));
        }
    };
    if w.verb == "show" && corner.is_some() && into != "pip" {
        return Err("Not shown: --corner is for --in pip.".into());
    }
    let rows = rows();
    let chat = chat_of(&rows, me);
    let spot = match (w.verb, into) {
        ("hide", _) => Spot::Hide,
        (_, "tab") => Spot::Tab(&chat),
        (_, "pip") => Spot::Pip(corner),
        (_, "window") => Spot::Window,
        (_, "panel") => Spot::Panel(&chat),
        _ => Spot::Stay(&chat),
    };
    let placed = views::place(data, project, &d.udid, spot)?;
    let into = placed.now;
    let off = match d.booted {
        true => "",
        // What the device is, never what its view draws, which only the page knows once it has read the device again.
        false => " The device is shut down; brigadier sim boot starts it.",
    };
    if w.verb == "hide" {
        return Ok(match placed.was {
            Some(at) => format!(
                "Done: {}'s view in {} is closed; the device {}.",
                d.name,
                where_words(at),
                if d.booted {
                    "keeps running"
                } else {
                    "stays shut down"
                }
            ),
            None => format!("Done: {} had no view open; nothing changed.", d.name),
        });
    }
    // The Devices panel in front of Files, kept for the next launch too; an open window turns to it as it hears the move.
    if into == "panel" {
        let args = ["panel", &placed.chat, "view", "device"].map(String::from);
        crate::panel::run(data, &args).map_err(|e| e.to_string())?;
    }
    let at = match into {
        "tab" => format!(
            "a Device tab of the chat \"{}\"",
            title(&rows, &placed.chat)
        ),
        "pip" => format!(
            "a picture in picture at the chat's {} corner",
            corner_words(&placed.corner)
        ),
        "window" => "its own window".into(),
        _ => "the Devices panel, in front".into(),
    };
    let moved = match placed.was {
        Some(was) if was != into => format!(" (moved from {})", where_words(was)),
        _ => String::new(),
    };
    // By the surface's own window: a device window is opened by the main window whatever project or page it shows; the
    // panel, a PiP and a tab are in its chat page, which can be minimized or hidden. It's said so, never brought forward.
    let seen = match () {
        _ if into == "window" && !placed.main_open => {
            " It can't be seen now: no Brigadier window is open; its window opens when one is."
        }
        _ if into == "window" => "",
        _ if !placed.home_open => {
            " It can't be seen now: no Brigadier window shows this project; it's there when one does."
        }
        _ if !placed.project_open => {
            " It can't be seen now: the Brigadier window shows another page, not this project's chat; it's there when the chat shows."
        }
        _ if placed.hidden => {
            " It can't be seen now: the Brigadier window is minimized or hidden; it's there when the owner brings it back."
        }
        _ if into == "tab" && !placed.chat_open => {
            " It can't be seen now: that chat isn't the one shown; its tab opens when the owner opens it."
        }
        _ if into == "panel" && !placed.chat_open => {
            " It can't be seen now: that chat isn't the one shown; its Devices panel opens when the owner opens it."
        }
        _ => "",
    };
    Ok(format!("Done: {} is in {at}{moved}.{seen}{off}", d.name))
}
