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
    let cid = cid.map_or_else(new_cid, String::from);
    core::message::take(data, &spec.dir, parts, None).map_err(unsent)?;
    // With no turn to take it the user's starts one, which carries on a block its subagents or
    // workers hold open [D521]; a turn that began meanwhile takes it as any steer.
    let idle = core::fold(&spec.dir, true)
        .map_err(unsent)?
        .fold
        .turns
        .is_empty();
    let mut unanswered = false;
    if origin == "user" && idle {
        let (p, c) = (parts.clone(), Some(cid.as_str()));
        let reply = send(data, &spec, text, p, c, None, None, queued)?;
        if reply["error"] != "busy: a turn is running" {
            return Ok(reply);
        }
        unanswered = reply["answered"] == false;
    }
    let mut reply = steer_turn(data, &spec, text, parts, &cid, origin)?;
    // A send before it that got no answer may still be logged: this refusal proves nothing [D54].
    if unanswered && reply["ok"] != true {
        reply["answered"] = false.into();
    }
    Ok(reply)
}

/// The same, its files taken, into a running turn alone: it never starts one.
pub fn steer_turn(
    data: &Path,
    spec: &core::Spec,
    text: &str,
    parts: &Value,
    cid: &str,
    origin: &str,
) -> io::Result<Value> {
    let msg = core::message::compose(spec, text, parts.clone(), None).map_err(unsent)?;
    let mut req = json!({"cid": cid, "text": text, "steer": true, "origin": origin});
    if core::message::direct(&spec.dir, cid, origin) {
        req["direct"] = true.into();
    }
    if !parts.is_null() {
        req["parts"] = msg.parts;
    }
    let images = msg.images;
    // A steer is a message as a send is: Overnight's line leads it, and counts as told once in.
    let night = core::overnight::line(&spec.dir, origin);
    let agent = match &night {
        Some(line) => format!("{line}\n\n{}", msg.agent),
        None => msg.agent,
    };
    let reply = written(data, &spec.id, req, false, |f| {
        let running = f.turns.first().is_some_and(|t| t.began);
        let can = adapters::get(&f.backend).is_some_and(|a| a.can().steer);
        // A summary turn takes nothing: the message waits, then goes to the fresh one [rev 3 §2.2].
        let summary = f.turns.first().is_some_and(|t| t.origin == "summary");
        match (running, can) {
            _ if summary => Err(refused("busy", Value::Null)),
            (false, _) => Err(refused("not_running", Value::Null)),
            (_, false) => Err(refused("unsupported", Value::Null)),
            _ => Ok(
                json!({"kind": "steer", "text": agent, "images": images, "commands": msg.commands}),
            ),
        }
    })?;
    if night.is_some() && reply["ok"] == true {
        core::overnight::told(&spec.dir);
    }
    Ok(reply)
}

/// Brigadier's word to session `id`, once by `cid`: into the turn that runs, else, with `wake`, as
/// a turn of its own once it's between turns and nothing of the user's waits to go, as a worker's
/// result wakes its parent. In the background: a summary turn, or one about to end, is waited out.
pub fn tell(data: &Path, id: &str, cid: &str, text: &str, wake: bool) {
    let (data, id) = (data.to_path_buf(), id.to_string());
    let (cid, text) = (cid.to_string(), text.to_string());
    std::thread::spawn(move || {
        let dir = core::session_dir(&data, &id);
        let takes = || crate::queue::takes(&dir, None);
        for _ in 0..600 {
            let Ok(f) = core::fold(&dir, true).map(|f| f.fold) else {
                return;
            };
            if f.cids.contains_key(&cid) {
                return;
            }
            let last = (f.last.as_ref()).filter(|_| f.turns.is_empty());
            let went = match last.and_then(|l| l["id"].as_str()) {
                Some(turn) if wake => {
                    crate::queue::own(&data, &id, turn, &cid, &text, false, &takes)
                }
                Some(_) => return,
                None => steer_as(&data, &id, &text, &Value::Null, Some(&cid), "system", false)
                    .map(|r| matches!(r["result"].as_str(), Some("delivered" | "logged" | "sent"))),
            };
            if went.unwrap_or(false) {
                return;
            }
            std::thread::sleep(std::time::Duration::from_secs(1));
        }
        eprintln!("brigadierd: {id} wasn't told {cid}");
    });
}
