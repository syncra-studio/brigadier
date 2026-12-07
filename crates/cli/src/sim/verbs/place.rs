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

pub(in crate::sim) fn lead_refusal(job: &str) -> String {
    format!("Simulators run in a worker: brigadier start --job \"{job}\" \"<brief>\"")
}

/// A session's title in the rows, else its id.
pub(in crate::sim) fn title(rows: &[Value], id: &str) -> String {
    (rows.iter().find(|r| r["id"] == id))
        .and_then(|r| r["title"].as_str().map(String::from))
        .unwrap_or_else(|| id.into())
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
        None => "panel",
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
        _ => Spot::Panel,
    };
    let panel = matches!(spot, Spot::Panel);
    let placed = views::place(data, project, &d.udid, spot)?;
    let off = match d.booted {
        true => "",
        false => " The device is shut down: the view shows its Shut down state, with Boot.",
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
    if panel {
        let args = ["panel", "view", "device"].map(String::from);
        crate::panel::run(data, &args).map_err(|e| e.to_string())?;
    }
    let at = match into {
        "tab" => format!("a Device tab of the chat \"{}\"", title(&rows, &chat)),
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
    let seen = match () {
        _ if !placed.project_open => {
            " It can't be seen now: no Brigadier window shows this project; it's there when one does."
        }
        _ if into == "tab" && !placed.chat_open => {
            " It can't be seen now: that chat isn't the one shown; its tab opens when the owner opens it."
        }
        _ => "",
    };
    Ok(format!("Done: {} is in {at}{moved}.{seen}{off}", d.name))
}
