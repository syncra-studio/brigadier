//! Rebirth on its own [D88, D108]: the daemon asks here for a session whose window refused its
//! last turn, or whose turn a stricter level stops, which carries on under it [D17]; the fresh
//! conversation starts from the hand-off alone, in the same session. A turn that only passed its
//! threshold is never cut: it finishes, and `core::send` renews with the next input [D7, D10, D76].
//! Another agent or login picked while a turn runs: that turn is asked to hand over, then the one
//! picked carries on. Past two empty fresh conversations in a row the loop guard holds it, till the
//! user's Continue [D144].

use crate::{owner, workers};
use brigadier_core::{self as core, message::Message};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

/// The user's Continue on a turn the guard stopped: the guard starts over and it carries on.
pub fn go_on(data: &Path, id: &str) -> io::Result<Value> {
    let spec = core::load(data, id)?;
    owner::ensure(data, &spec)?;
    let f = core::fold(&spec.dir, true)?.fold;
    let Some(turn) = f.last.as_ref().filter(|_| core::rebirth::stalled(&f)) else {
        return Ok(json!({"ok": false, "error": "not_due"}));
    };
    owner::call(
        data,
        id,
        json!({"op": "note", "data": {"event": "go_on", "turn": turn["id"]}}),
    )?;
    run(data, id)
}

pub fn run(data: &Path, id: &str) -> io::Result<Value> {
    let not_due = json!({"ok": false, "error": "not_due"});
    // The user finishes picking first.
    let spec = loop {
        let spec = core::load(data, id)?;
        let f = core::fold(&spec.dir, true)?.fold;
        match core::rebirth::due(&spec, &f) {
            Some(why) if core::rebirth::settling(&f, why) => {
                std::thread::sleep(std::time::Duration::from_millis(500));
            }
            Some("hand_over") => return hand_over(data, id, &f),
            _ => break spec,
        }
    };
    owner::ensure(data, &spec)?;
    // Its input lost to a crash before any CLI read it: sent again, as a rebirth [D54].
    let f = core::fold(&spec.dir, true)?.fold;
    if f.turn.as_ref().is_some_and(|t| {
        (t.switch["why"] == "cut" || t.switch["quiet"] == true) && t.delivered.is_none()
    }) {
        return crate::queue::recover(data, id, false);
    }
    crate::rewind::settled(data, &spec)?;
    // A worker's queue lock, for its link's change, is taken before the fence, as a send takes them.
    let _queue = (workers::link(data, id).map(|_| crate::queue::hold(&spec.dir))).transpose()?;
    let _fence = core::session::fence(data, &spec)?;
    let f = core::fold(&spec.dir, true)?.fold;
    let Some(why) = core::rebirth::due(&spec, &f) else {
        return Ok(not_due);
    };
    // A summary turn a version before 0.2.0 left open is stopped; its renewal goes ahead without it.
    if why == "late" {
        if crate::control::interrupt(data, id, "summary")?.is_none() {
            owner::call(data, id, json!({"op": "stop", "by": "summary"}))?;
        }
        return Ok(json!({"ok": true, "result": "late"}));
    }
    // Picked since: the daemon's next pass waits for the user to finish.
    if why == "hand_over" {
        return Ok(not_due);
    }
    if let Some(t) = f.turn.as_ref() {
        // Logged before the stop, so its end is known as this one's, never the user's Stop.
        let cut = json!({"op": "note", "data": {"event": "rebirth_cut", "turn": t.id, "switch": why == "switch"}});
        owner::call(data, id, cut)?;
        let done = |f: &core::fold::Fold| {
            f.turn.is_none()
                && f.last
                    .as_ref()
                    .is_some_and(|l| l["id"] == t.id.as_str() && l["outcome"] == "done")
        };
        // A turn that ended on its own first is left be: it rebirths at the next message [D108].
        if crate::control::interrupt(data, id, "rebirth")?.is_none()
            && !done(&core::fold(&spec.dir, true)?.fold)
        {
            // Its CLI can't end a turn and stay: its processes stop instead.
            owner::call(data, id, json!({"op": "stop", "by": "rebirth"}))?;
        }
    }
    // A try before this one stopped the old agent: what outlived that stop ends first.
    let f = core::fold(&spec.dir, true)?.fold;
    if core::rebirth::handed(&f)
        && f.last.as_ref().is_some_and(|l| l["halted"] == true)
        && owner::call(data, id, json!({"op": "stop", "by": "handoff"}))?["ok"] != true
    {
        return Ok(json!({"ok": false, "error": "stop_failed"}));
    }
    let ping = owner::call(data, id, json!({"op": "ping"}))?;
    let Some(len) = ping["len"].as_u64() else {
        return Ok(not_due);
    };
    let f = core::fold(&spec.dir, true)?.fold;
    let Some(last) = f.last.as_ref().filter(|_| f.turn.is_none()) else {
        return Ok(not_due);
    };
    let Some(why) = core::rebirth::due(&spec, &f) else {
        return Ok(not_due);
    };
    // A fresh conversation's connector calls start fresh helpers, as its background ones end [D100, D215].
    crate::workers::skill::close_helpers(data, id);
    // The turn the renewal serves, past an old log's summary turn.
    let served = core::summary::served(&f).unwrap_or_else(|| last.clone());
    // One per turn it carries on: a repeat or a racing pass finds its id logged [D54].
    let cid = format!("rb-{}", served["id"].as_str().unwrap_or(""));
    // A worker's cut turn would have reported to its parent: the fresh one does instead, so a
    // second cut can't leave the first reading as finished. A wake serves the turn it carries on.
    let turn = served[if served["origin"] == "agent" {
        "of"
    } else {
        "id"
    }]
    .as_str()
    .unwrap_or("");
    // By the turn each report reads now, past a reconnect or switch that carried it on.
    workers::relinked(data, id, |l| {
        let on = workers::hands_on(l, &f, turn);
        if on {
            l.report.push(cid.clone());
        }
        on
    })?;
    let child = (ping["child"].as_i64()).map(|_| ping["spawn"].as_u64().unwrap_or(0));
    // The first write only: a new setup the same agent confirms first moves the log itself.
    let first = std::cell::Cell::new(true);
    let call = |mut req: Value| {
        let writes = matches!(req["op"].as_str(), Some("input" | "spawn"));
        if writes && first.replace(false) {
            if req["if_len"].is_null() {
                req["if_len"] = len.into();
            } else if core::rebirth::due(&spec, &core::fold(&spec.dir, true)?.fold).is_none() {
                // The send read the log again for its own guard: a Stop since `len` still wins.
                return Ok(json!({"ok": false, "result": "refused", "error": "not_due"}));
            }
        }
        owner::call(data, id, req)
    };
    // Another agent picked carries on from the hand-off; a stricter level, in the same
    // conversation, told why it stopped [D110, D70].
    // A turn of the CLI's own review command (the user's `/review`) is no
    // note's to carry on (Codex's runs as `review/start`, a task of its own): the stricter level
    // runs that command again [D47, D91].
    let backend = served["backend"].as_str().unwrap_or(&spec.backend);
    let review = core::adapters::get(backend)
        .and_then(|a| a.review())
        .map(|name| format!("command:{name}"));
    // Picked from the menu, or typed out in full (D219).
    let typed = (served["text"].as_str())
        .and_then(|t| t.trim_start().strip_prefix('/')?.split_whitespace().next())
        .map(|name| format!("command:{name}"));
    let chip = core::message::command(&served["parts"]).map(|c| c["id"].as_str().map(String::from));
    let rerun = review.is_some() && chip.unwrap_or(typed) == review;
    let msg = match why == "switch" && f.picked.is_none() {
        _ if why == "back" => Message::plain(core::switch::BACK),
        true if rerun => core::message::again(
            &spec,
            served["text"].as_str().unwrap_or(""),
            &served["parts"],
        ),
        true => Message::plain(core::switch::STRICTER),
        false => Message::plain(""),
    };
    // With what the cut turn's agent never took of the steers written to it [D66].
    let told = crate::routing::told(data, &spec);
    let reply = crate::peers::held::recovery(data, id, || {
        core::with_back(&told, &f, child, &call, &cid, "system", &msg, None, None)
    })?;
    // A fresh conversation starts with the jobs and rules of now; one gone back to, or stopped for a
    // stricter level, goes on.
    if reply["ok"] == true && (why == "cut" || why == "switch" && f.picked.is_some()) {
        crate::routing::record_launch(data, id);
    }
    Ok(reply)
}

/// Asks the running turn, as Brigadier and not the user, to finish its step, say where it stands
/// and end, for the agent or login picked. One that ended meanwhile leaves the pick to the next
/// message.
fn hand_over(data: &Path, id: &str, f: &core::fold::Fold) -> io::Result<Value> {
    let turn = f.turn.as_ref().map_or("", |t| &t.id);
    let cid = core::rebirth::ask_id(turn);
    let (ask, none) = (core::switch::HAND_OVER, Value::Null);
    let mut reply = crate::control::steer_as(data, id, ask, &none, Some(&cid), "system", false)?;
    if reply["error"] == "not_running" {
        reply["error"] = "not_due".into();
    }
    Ok(reply)
}
