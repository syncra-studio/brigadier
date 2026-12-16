//! Rebirth on its own [D88, D108]: the daemon asks here for a session whose window refused its
//! last turn, or whose last turn ended done past its threshold; the fresh conversation starts from
//! the hand-off alone, in the same session. A running turn is never cut for it: it finishes, then
//! renews at once (after its summary, where one is written), unless a message waits in the queue,
//! which `core::send` carries into the fresh one instead [D7, D10, D76]. Another agent or login
//! picked starts nothing here: the next input goes to it [session-design-research D99]. A stricter level stops the
//! running step, and it carries on under it [D17]. Past two empty fresh
//! conversations in a row the loop guard holds it, till the user's Continue [D144].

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
    let spec = core::load(data, id)?;
    owner::ensure(data, &spec)?;
    // Its input lost to a crash before any CLI read it: sent again, as a rebirth [D54].
    let f = core::fold(&spec.dir, true)?.fold;
    if f.turn.as_ref().is_some_and(|t| {
        (t.switch["why"] == "cut" || t.switch["quiet"] == true) && t.delivered.is_none()
    }) {
        return crate::queue::recover(data, id, false);
    }
    crate::rewind::settled(data, &spec)?;
    let _fence = core::session::fence(data, &spec)?;
    let f = core::fold(&spec.dir, true)?.fold;
    let Some(why) = core::rebirth::due(&spec, &f) else {
        return Ok(not_due);
    };
    // A summary turn past its minutes, or one that called a tool, is stopped; its renewal goes
    // ahead without it [rev 3 §4].
    if why == "late" {
        if crate::control::interrupt(data, id, "summary")?.is_none() {
            owner::call(data, id, json!({"op": "stop", "by": "summary"}))?;
        }
        return Ok(json!({"ok": true, "result": "late"}));
    }
    if why == "compact" {
        return compact(data, id, &spec, &f);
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
    // A turn ended done past its line, or one this cut stopped, first writes its summary in the
    // old conversation, once per renewal [D92; rev 3 §2.2].
    let cut = f.cut.as_deref() == last["id"].as_str() && last["outcome"] != "done";
    let fresh = cut && f.renewing.is_none() && core::summary::applies(&spec, &f);
    // A summary turn that failed, not by the user's hand nor a limit, is asked once more
    // [session-design-research D113].
    let again = (f.renewing.as_ref())
        .filter(|r| r["turn"] == last["id"] && r["again"] != true)
        .filter(|_| last["outcome"] != "done" && core::summary::runs(&f, last))
        .and_then(|r| r["why"].as_str());
    let summary = match why {
        "summary" => Some("rebirth"),
        "cut" if fresh => Some("cut"),
        _ => again,
    };
    // The turn the renewal serves, past its summary turn.
    let served = core::summary::served(&f).unwrap_or_else(|| last.clone());
    // One per turn it carries on: a repeat or a racing pass finds its id logged [D54].
    let cid = match summary {
        Some(_) => format!("sm-{}", last["id"].as_str().unwrap_or("")),
        None => format!("rb-{}", served["id"].as_str().unwrap_or("")),
    };
    // A worker's cut turn would have reported to its parent: the fresh one does instead, so a
    // second cut can't leave the first reading as finished. A wake serves the turn it carries on.
    let turn = served[if served["origin"] == "agent" {
        "of"
    } else {
        "id"
    }]
    .as_str()
    .unwrap_or("");
    // A renewal after a turn's end carries no task on: the ended turn's answer stays the report.
    let worker = workers::link(data, id).filter(|_| summary.is_none() && why != "renew");
    // By the turn each report reads now, past a reconnect or switch that carried it on.
    let on = |l: &workers::Link| workers::reported(l, &f);
    if let Some(mut l) = worker.filter(|l| on(l).iter().any(|r| r == turn)) {
        let now = on(&l);
        l.report = (l.report.iter().zip(&now))
            .filter(|(_, n)| *n != turn)
            .map(|(r, _)| r.clone())
            .collect();
        l.report.push(cid.clone());
        workers::write_json(&spec.dir.join("worker.json"), &l)?;
    }
    let child = (ping["child"].as_i64()).map(|_| ping["spawn"].as_u64().unwrap_or(0));
    // The first write only: a new setup the same agent confirms first moves the log itself.
    let first = std::cell::Cell::new(true);
    let len = std::cell::Cell::new(len);
    let call = |mut req: Value| {
        let writes = matches!(req["op"].as_str(), Some("input" | "spawn"));
        if req["if_len"].is_null() && writes && first.replace(false) {
            req["if_len"] = len.get().into();
        }
        if writes && let Some(why) = summary {
            req["renewing"] = why.into();
        }
        owner::call(data, id, req)
    };
    if summary.is_some() {
        // The failed one's why is noted first, as its renewal would have.
        if again.is_some()
            && let Ok(Some(l)) = core::summary::settle(&spec, &f, &call, Some(len.get()))
        {
            len.set(l);
        }
        // Every tool call is refused while it's there; the daemon takes it away at the turn's end.
        let flag = core::summary::flag(&spec.dir);
        std::fs::write(&flag, b"")?;
        let msg = Message::plain(core::summary::PROMPT);
        let told = crate::routing::told(data, &spec);
        let reply = core::send(&told, &f, child, &call, &cid, "summary", &msg, None, None);
        if reply["ok"] != true {
            let _ = std::fs::remove_file(flag);
        }
        return Ok(reply);
    }
    // Another agent picked carries on from the hand-off; a stricter level, in the same
    // conversation, told why it stopped [D110, D70].
    // A turn of the CLI's own review command (the user's `/review`) is no
    // note's to carry on (Codex's runs as `review/start`, a task of its own): the stricter level
    // runs that command again [D47, D91].
    let backend = served["backend"].as_str().unwrap_or(&spec.backend);
    let review = core::adapters::review::command(backend, "", "", None, "")
        .map(|(name, _)| format!("command:{name}"));
    // Picked from the menu, or typed out in full (D219).
    let typed = (served["text"].as_str())
        .and_then(|t| t.trim_start().strip_prefix('/')?.split_whitespace().next())
        .map(|name| format!("command:{name}"));
    let chip = core::message::command(&served["parts"]).map(|c| c["id"].as_str().map(String::from));
    let rerun = review.is_some() && chip.unwrap_or(typed) == review;
    let msg = match why == "switch" && f.picked.is_none() {
        true if rerun => core::message::again(
            &spec,
            served["text"].as_str().unwrap_or(""),
            &served["parts"],
        ),
        true => Message::plain(core::switch::STRICTER),
        false => Message::plain(""),
    };
    let origin = if why == "renew" { "renew" } else { "system" };
    // With what the cut turn's agent never took of the steers written to it [D66].
    let told = crate::routing::told(data, &spec);
    let reply = crate::peers::held::recovery(data, id, || {
        core::with_back(&told, &f, child, &call, &cid, origin, &msg, None, None)
    })?;
    if reply["ok"] == true && (why == "renew" || f.picked.is_some()) {
        crate::routing::record_launch(data, id);
    }
    Ok(reply)
}

/// Its CLI compacts between turns [D11, D31]: its instant command where it has one (Codex's
/// `thread/compact/start`, OpenCode's queued compact), the one the menu's `/compact` runs; else
/// its own `/compact` as Brigadier's quiet turn (Claude) [D60, D76].
fn compact(data: &Path, id: &str, spec: &core::Spec, f: &core::fold::Fold) -> io::Result<Value> {
    let reply = asked(data, id, spec, f)?;
    // One that couldn't be asked failed: the cycle renews instead of asking again [D31]. A log
    // that moved meanwhile is asked again on the next pass.
    if reply["ok"] != true && reply["error"] != "changed" {
        let note = json!({"event": "compact_failed", "error": reply["error"]});
        owner::call(data, id, json!({"op": "note", "data": note}))?;
    }
    Ok(reply)
}

fn asked(data: &Path, id: &str, spec: &core::Spec, f: &core::fold::Fold) -> io::Result<Value> {
    if crate::command::listed(f, "compact") {
        return crate::command::now(data, id, "compact");
    }
    let ping = owner::call(data, id, json!({"op": "ping"}))?;
    let Some(len) = ping["len"].as_u64() else {
        return Ok(json!({"ok": false, "error": "not_due"}));
    };
    let child = (ping["child"].as_i64()).map(|_| ping["spawn"].as_u64().unwrap_or(0));
    // One per turn it follows: a repeat or a racing pass finds its id logged [D54].
    let last = f.last.as_ref().and_then(|l| l["id"].as_str()).unwrap_or("");
    let cid = format!("cp-{last}");
    let first = std::cell::Cell::new(true);
    let call = |mut req: Value| {
        let writes = matches!(req["op"].as_str(), Some("input" | "spawn"));
        if req["if_len"].is_null() && writes && first.replace(false) {
            req["if_len"] = len.into();
        }
        owner::call(data, id, req)
    };
    let msg = Message::plain("/compact");
    // With the rules every launch carries, so its setup reads as unchanged [D376].
    let told = crate::routing::told(data, spec);
    Ok(core::send(
        &told, f, child, &call, &cid, "compact", &msg, None, None,
    ))
}
