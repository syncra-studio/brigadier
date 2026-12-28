//! A message into the turn that runs.

use super::{new_cid, refused, send, unsent, written};
use brigadier_core::{self as core, adapters};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

/// A message into the turn that runs, where the agent can take one [D109, D159], from `origin`:
/// the user, or another session's `peer:<id>` [D2034]. `queued`: the caller holds the queue's lock.
pub fn steer_as(
    data: &Path,
    id: &str,
    text: &str,
    parts: &Value,
    cid: Option<&str>,
    origin: &str,
    queued: bool,
) -> io::Result<Value> {
    let spec = core::load(data, id).map_err(unsent)?;
    // The user's hand-typed command of another CLI's own, refused as a send refuses it [D175].
    let elsewhere =
        (origin == "user").then(|| crate::commands::others_own(data, &spec, None, text, false));
    if let Some((error, why)) = elsewhere.flatten() {
        return Ok(
            json!({"ok": false, "result": "refused", "error": error, "logged": false, "message": why}),
        );
    }
    let cid = cid.map_or_else(new_cid, String::from);
    core::message::take(data, &spec.dir, parts, None).map_err(unsent)?;
    // With no turn to take it the user's starts one, which carries on a block its subagents or
    // workers hold open [D521]; a turn that began meanwhile takes it as any steer.
    let f = core::fold(&spec.dir, true).map_err(unsent)?.fold;
    let idle = f.turn.is_none() && !core::rebirth::compacting(&f);
    let mut unanswered = false;
    if origin == "user" && idle {
        let (p, c) = (parts.clone(), Some(cid.as_str()));
        let reply = send(data, &spec, text, p, c, None, None, queued)?;
        if reply["error"] != "busy: a turn is running" {
            return Ok(reply);
        }
        unanswered = reply["answered"] == false;
    }
    // The user's own goes in now, ⌘Enter's "send now"; another session's at the next step [D34].
    // So do the user's answer to a drawing, and all they say while one is drawn: the agent works on
    // meanwhile, nothing it runs is cut.
    let drawing = || crate::answers::read(&spec.dir).is_ok_and(|thread| thread.drawing_now());
    let now = origin == "user" && !core::answer::is(parts) && !drawing();
    let priority = if now { "now" } else { "next" };
    let mut reply = steer_turn(data, &spec, text, parts, &cid, origin, priority)?;
    // A send before it that got no answer may still be logged: this refusal proves nothing [D54].
    if unanswered && reply["ok"] != true {
        reply["answered"] = false.into();
    }
    Ok(reply)
}

/// The same, its files taken, into a running turn alone: it never starts one. `priority`, where
/// the agent orders what it takes: `now`, `next` at its next step [D34], or `queue` in its own
/// inbox for the turn's end [D65 Q19].
pub fn steer_turn(
    data: &Path,
    spec: &core::Spec,
    text: &str,
    parts: &Value,
    cid: &str,
    origin: &str,
    priority: &str,
) -> io::Result<Value> {
    let msg = core::message::compose(spec, text, parts.clone(), None).map_err(unsent)?;
    let mut req = json!({"cid": cid, "text": text, "steer": true, "origin": origin});
    // Waiting in its agent's inbox for the turn's end: its bubble comes with its receipt [D65 Q19].
    if priority == "queue" {
        req["delivery"] = "queue".into();
    }
    if core::message::direct(&spec.dir, cid, origin) {
        req["direct"] = true.into();
    }
    if !parts.is_null() {
        req["parts"] = msg.parts;
    }
    let images = msg.images;
    // A steer is a message as a send is: Overnight's line leads it unless its agent knows it, and
    // counts as told once in.
    let night = core::overnight::line(&spec.dir, origin);
    let f = (origin == "user" || night.is_some()).then(|| core::fold(&spec.dir, true).ok());
    let f = f.flatten();
    let night =
        night.filter(|line| (f.as_ref()).is_none_or(|f| core::overnight::due(spec, &f.fold, line)));
    // The note on the user's screen ends it, as a send.
    let screen = f.and_then(|f| {
        core::message::context::tail(spec, &f.fold, origin, &msg.agent, Some(priority))
    });
    let parts = [night.as_ref(), Some(&msg.agent), screen.as_ref()];
    let agent = (parts.into_iter().flatten().cloned().collect::<Vec<_>>()).join("\n\n");
    let reply = written(data, &spec.id, req, false, |f| {
        let running = f.turn.as_ref().is_some_and(|t| t.began);
        let can = adapters::get(&f.backend).is_some_and(|a| a.can().steer);
        // Summary, compaction, or a pending user question takes no steer: it waits, the card open [rev 3 §2.2].
        let question = origin == "user"
            && f.turn.as_ref().is_some_and(|t| {
                t.asks
                    .values()
                    .any(|r| r["items"].is_array() && r["to"] != "parent")
            });
        let busy = f
            .turn
            .as_ref()
            .is_some_and(|t| matches!(t.origin.as_str(), "summary" | "compact"))
            || core::rebirth::compacting(f)
            || question;
        match (running, can) {
            _ if busy => Err(refused("busy", Value::Null)),
            (false, _) => Err(refused("not_running", Value::Null)),
            (_, false) => Err(refused("unsupported", Value::Null)),
            _ => {
                let mut m = json!({"kind": "steer", "text": agent, "images": images, "commands": msg.commands, "priority": priority});
                // A worker's result or system notice (e.g. live routing update): OpenCode shows it as a notice, not a bubble [D48].
                if origin.starts_with("result:") || origin == "system" {
                    let line = text.lines().next().unwrap_or("Update");
                    m["description"] = line.chars().take(80).collect::<String>().into();
                }
                Ok(m)
            }
        }
    });
    if screen.is_some() {
        let ok = reply.as_ref().is_ok_and(|r| r["ok"] == true);
        core::message::context::told(&spec.dir, ok, Some(cid));
    }
    if night.is_some() {
        let mut told = reply.as_ref().cloned().unwrap_or_default();
        told["cid"] = cid.into();
        core::message::context::marks::told(&spec.dir, &told);
    }
    let reply = reply?;
    if night.is_some() && reply["ok"] == true {
        core::overnight::told(&spec.dir);
    }
    Ok(reply)
}

/// Brigadier's word to session `id`, once by `cid`: into the turn that runs, else, with `wake`, as
/// a turn of its own once it's between turns and nothing of the user's waits to go, as a worker's
/// result wakes its parent. In the background: a summary turn, or one about to end, is waited out.
pub fn tell(data: &Path, id: &str, cid: &str, text: &str, wake: bool) {
    tell_or(data, id, cid, text, wake, || ());
}

/// The same, `missed` run once if it never went in: with no `wake`, its turn ended first.
pub fn tell_or(
    data: &Path,
    id: &str,
    cid: &str,
    text: &str,
    wake: bool,
    missed: impl FnOnce() + Send + 'static,
) {
    let (data, id) = (data.to_path_buf(), id.to_string());
    let (cid, text) = (cid.to_string(), text.to_string());
    // A CLI that runs this itself, with no daemon, waits for it before it exits.
    core::wait_at_exit(std::thread::spawn(move || {
        let dir = core::session_dir(&data, &id);
        let takes = || crate::queue::takes(&dir, None);
        for _ in 0..600 {
            let Ok(f) = core::fold(&dir, true).map(|f| f.fold) else {
                return;
            };
            if f.cids.contains_key(&cid) {
                return;
            }
            let last = (f.last.as_ref()).filter(|_| f.turn.is_none());
            let went = match last.and_then(|l| l["id"].as_str()) {
                Some(turn) if wake => {
                    crate::queue::own(&data, &id, turn, &cid, &text, false, &takes)
                }
                Some(_) => return missed(),
                None => steer_as(&data, &id, &text, &Value::Null, Some(&cid), "system", false)
                    .map(|r| matches!(r["result"].as_str(), Some("delivered" | "logged" | "sent"))),
            };
            if went.unwrap_or(false) {
                return;
            }
            std::thread::sleep(std::time::Duration::from_secs(1));
        }
        eprintln!("brigadierd: {id} wasn't told {cid}");
        missed();
    }));
}
