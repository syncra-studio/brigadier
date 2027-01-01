//! `brigadier sim show` and `hide`: an agent places a device's view in its session's layout, as the
//! owner's own move is kept (views.rs), and is told what's true afterwards. A chat's lead runs these
//! and the lifecycle itself; its driving verbs go to a worker.

use super::Words;
use crate::sim::simctl::Device;
use crate::sim::views::{self, Spot};
use brigadier_core as core;
use serde_json::Value;
use std::path::Path;

/// What a lead runs itself: its lifecycle, app and read verbs. It holds no turn drive for them (a
/// boot, install or launch leaves a chat lease, not a turn lock, so its worker's first tap finds the
/// device ready); its workers drive the screen.
pub(in crate::sim) const LEADS: [&str; 17] = [
    "list",
    "boot",
    "shutdown",
    "create",
    "delete",
    "erase",
    "install",
    "uninstall",
    "launch",
    "terminate",
    "show",
    "hide",
    "release",
    "snapshot",
    "screenshot",
    "logs",
    "apps",
];

/// A `shutdown` of a device Brigadier didn't start: it was the owner's, so it stays up and is only
/// let go of here, as `hide` and putting it down would.
pub(super) fn leave_running(data: &Path, chat: &str, me: &str, d: &Device) -> String {
    let saved = kept(data, me, d);
    let _ = views::place(data, chat, &d.udid, Spot::Hide);
    crate::sim::holder::put_down(me, &d.udid);
    crate::sim::screen::forget(me, Some(&d.udid));
    format!(
        "Not shut down: {} was running before Brigadier used it, so it's left running and is no longer attached to this chat; the owner can shut it down from the device menu.{saved}",
        d.name
    )
}

/// The line giving `me`'s recording on `d`, stopped as `record stop` would, before it's let go of.
fn kept(data: &Path, me: &str, d: &Device) -> String {
    match crate::sim::act::stop(data, me, d) {
        Ok(Some(l)) => format!("\n{l}"),
        Ok(None) => String::new(),
        Err(e) => format!("\n{e}"),
    }
}

/// `release`, the device's own close: its view closes and the device keeps running, no longer this
/// chat's, unless another session drives it now.
pub(super) fn release(data: &Path, chat: &str, me: &str, d: &Device) -> Result<String, String> {
    use crate::sim::holder;
    if holder::blocking_holder(me, chat, &d.udid).is_some() {
        return Err(format!(
            "Not sent: another session drives {} now; release it once its turn ends.",
            d.name
        ));
    }
    if holder::chat_lease(data, &d.udid).as_deref() != Some(chat)
        && holder::holder(&d.udid).is_none()
    {
        return Err(format!("Not sent: {} isn't attached to this chat.", d.name));
    }
    let saved = kept(data, me, d);
    let _ = views::place(data, chat, &d.udid, Spot::Hide);
    holder::put_down(me, &d.udid);
    crate::sim::screen::forget(me, Some(&d.udid));
    Ok(format!(
        "Done: {} is no longer attached to this chat and keeps running; brigadier sim boot --device \"{}\" takes it back.{saved}",
        d.name, d.name
    ))
}

/// A session's title in the rows, else its own, else its id.
fn title(data: &Path, rows: &[Value], id: &str) -> String {
    (rows.iter().find(|r| r["id"] == id))
        .and_then(|r| r["title"].as_str().map(String::from))
        .or_else(|| core::load(data, id).ok().map(|s| core::share::title(&s)))
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| id.into())
}

/// Session `other` as `me`, in `chat`, knows it: its lead, a worker of its chat, or another chat.
pub(in crate::sim) fn who(
    data: &Path,
    rows: &[Value],
    me: &str,
    chat: &str,
    other: &str,
) -> String {
    let t = title(data, rows, other);
    match () {
        _ if other == chat => format!("this chat's lead \"{t}\" ({other})"),
        _ if crate::workers::place(data, other).0 != chat => {
            format!("the chat \"{t}\" ({other})")
        }
        _ if me == chat => format!("your worker \"{t}\" ({other})"),
        _ => format!("this chat's worker \"{t}\" ({other})"),
    }
}

/// What a boot's answer says of who drives the device next.
pub(super) fn after_boot(data: &Path, lead: bool, me: &str, udid: &str, rows: &[Value]) -> String {
    match (lead, crate::sim::holder::holder(udid).filter(|h| h != me)) {
        (true, Some(h)) => format!(
            "{} holds it till its turn ends.",
            who(data, rows, me, me, &h)
        ),
        (true, None) => {
            let job = crate::routing::driver(data, &["simulator", "emulator"]).unwrap_or_default();
            format!(
                "It's attached to this session. Driving it is a worker's: brigadier start {job}--title \"<name>\" \"<brief>\"."
            )
        }
        (false, _) => "It's attached to this session; brigadier sim install <app> next.".into(),
    }
}

/// The chat `me` works in: a worker's is its lead's, up its parents.
pub(in crate::sim) fn chat_of(rows: &[Value], me: &str) -> String {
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
        "pip" => "a picture in picture",
        "window" => "its own window",
        _ => "the Simulators tab",
    }
}

/// `chat`'s Simulators tab opens, behind the one in front, if `spot` puts `udid` there.
fn open_tab(data: &Path, chat: &str, udid: &str, spot: &Spot) -> Result<(), String> {
    if views::in_panel(data, chat, udid, spot) {
        crate::tabs::open_agents(data, chat).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Adds a newly booted device to this session's Simulators tab (or keeps it where it already is):
/// whether it opened a view for it.
pub(in crate::sim) fn on_boot(data: &Path, chat: &str, udid: &str) -> bool {
    crate::sim::holder::followed(chat, udid);
    let _ = open_tab(data, chat, udid, &Spot::Stay);
    views::place(data, chat, udid, Spot::Stay).is_ok_and(|placed| placed.was.is_none())
}

/// A boot that failed: the view it opened goes.
pub(in crate::sim) fn off_boot(data: &Path, chat: &str, udid: &str) {
    let _ = views::place(data, chat, udid, Spot::Hide);
}

pub(in crate::sim) fn run(
    data: &Path,
    chat: &str,
    d: &Device,
    w: &Words,
) -> Result<String, String> {
    let corner = w.get("--corner");
    if corner.is_some_and(|c| !["tl", "tr", "bl", "br"].contains(&c)) {
        return Err("Not shown: --corner is tl, tr, bl or br.".into());
    }
    let into = match w.get("--in") {
        None if corner.is_some() => "pip",
        None => "",
        Some(at @ ("tab" | "pip" | "window")) => at,
        Some(other) => {
            return Err(format!(
                "Not shown: --in is tab, pip or window, not {other}."
            ));
        }
    };
    if w.verb == "show" && corner.is_some() && into != "pip" {
        return Err("Not shown: --corner is for --in pip.".into());
    }
    let spot = match (w.verb, into) {
        ("hide", _) => Spot::Hide,
        (_, "pip") => Spot::Pip(corner),
        (_, "window") => Spot::Window,
        (_, "tab") => Spot::Panel,
        _ => Spot::Stay,
    };
    open_tab(data, chat, &d.udid, &spot)?;
    let placed = views::place(data, chat, &d.udid, spot)?;
    let into = placed.now;
    let off = match d.booted {
        true => "",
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
    crate::sim::holder::followed(chat, &d.udid);
    let at = match into {
        "pip" => format!(
            "a picture in picture at the chat's {} corner",
            corner_words(&placed.corner)
        ),
        "window" => "its own window".into(),
        _ => "the chat's Simulators tab".into(),
    };
    let moved = match placed.was {
        Some(was) if was != into => format!(" (moved from {})", where_words(was)),
        _ => String::new(),
    };
    let seen = match () {
        _ if into == "window" && !placed.main_open => {
            " It can't be seen now: no Brigadier window is open; its window opens when one is."
        }
        _ if into == "window" => "",
        _ if !placed.chat_open => {
            " It can't be seen now: that chat isn't the one in front; it's there when the owner opens it."
        }
        _ if placed.hidden => {
            " It can't be seen now: the Brigadier window is minimized or hidden; it's there when the owner brings it back."
        }
        _ if into == "panel" => " That tab never comes over the one the owner has in front.",
        _ => "",
    };
    Ok(format!("Done: {} is in {at}{moved}.{seen}{off}", d.name))
}
