//! A row waiting in its agent's own inbox (OpenCode's): Enter hands it over at once to wait for
//! the turn's end; Delete and Edit cancel it there, Send now makes it a steer there, each only
//! while the agent still holds it [D65 Q19, D34]. It leaves the strip on the agent's receipt.

use super::*;
use brigadier_core::adapters;

/// Its agent's word on a change to row `cid` in its inbox: `steer`, or with no delivery, cancel.
fn change(data: &Path, id: &str, cid: &str, delivery: Option<&str>) -> io::Result<Value> {
    let req = json!({"cid": control::new_cid(), "control": {"kind": "inbox", "of": cid}});
    let msg = json!({"kind": "inbox", "of": cid, "delivery": delivery});
    control::deliver(data, id, req, false, |f| {
        match adapters::get(&f.backend).is_some_and(|a| a.inbox()) {
            true => Ok(msg.clone()),
            false => Err(control::refused("unsupported", Value::Null)),
        }
    })
}

/// Delete's and Edit's cancel of row `qid`, when it waits in its agent's inbox: Some(true) once
/// cancelled, the row waiting again under a new command id; Some(false) when its agent took it
/// in first, so it's sent and leaves the strip, nothing pulled. None for a row that isn't there.
pub(super) fn cancel(data: &Path, id: &str, q: &mut Queue, qid: &str) -> io::Result<Option<bool>> {
    let Some(item) = q.items.iter_mut().find(|i| i.id == qid && i.inbox) else {
        return Ok(None);
    };
    let reply = change(data, id, &item.cid(), None)?;
    // Its agent gone, it holds nothing to cancel: Recover's to carry what it was given [D66].
    let gone = reply["error"] == "not_running";
    match reply["result"].as_str() {
        Some("delivered") => {}
        Some("refused") if reply["why"] == adapters::ALREADY_SENT => {
            q.items.retain(|i| i.id != qid);
            return Ok(Some(false));
        }
        _ if gone => {}
        _ => return Err(io::Error::other(cant(&reply))),
    }
    (item.handed, item.inbox, item.sends) = (None, false, item.sends + 1);
    Ok(Some(true))
}

/// Send now on row `qid` in its agent's inbox: a steer there, taken in at its next step. None for
/// a row that isn't one.
pub(super) fn steer(data: &Path, id: &str, q: &Queue, qid: &str) -> io::Result<Option<Value>> {
    let Some(item) = q.items.iter().find(|i| i.id == qid && i.inbox) else {
        return Ok(None);
    };
    let reply = change(data, id, &item.cid(), Some("steer"))?;
    Ok(Some(match reply["result"].as_str() {
        Some("delivered") => {
            json!({"ok": true, "at": index::touched(&core::session_dir(data, id))})
        }
        Some("refused") if reply["why"] == adapters::ALREADY_SENT => gone(qid),
        _ => json!({"ok": false, "error": "busy", "message": cant(&reply)}),
    }))
}

/// Its agent's inbox keeps its own order: a row there or already handed doesn't move.
pub(super) fn fixed(q: &Queue, qid: &str) -> io::Result<()> {
    match q.items.iter().find(|i| i.id == qid) {
        Some(i) if i.inbox => Err(io::Error::other(
            "Waiting in the agent's own queue: it goes in its order.",
        )),
        Some(i) if i.handed.is_some() => {
            Err(io::Error::other("That message is already on its way."))
        }
        _ => Ok(()),
    }
}

/// First slot after every row already in the agent's inbox or handed to it.
pub(super) fn floor(q: &Queue) -> usize {
    q.items
        .iter()
        .rposition(|i| i.inbox || i.handed.is_some())
        .map_or(0, |n| n + 1)
}

/// Rejects editing rows that belong to peers, queued commands, widgets, or non-inbox handed items.
pub(super) fn editable(q: &Queue, qid: &str) -> io::Result<()> {
    let blocked = q.items.iter().find(|i| i.id == qid).is_some_and(|i| {
        i.origin.is_some()
            || i.command.is_some()
            || !i.parts["a2ui"].is_null()
            || (i.handed.is_some() && !i.inbox)
    });
    match blocked {
        true => Err(io::Error::other("That message can't be edited.")),
        false => Ok(()),
    }
}

fn cant(reply: &Value) -> String {
    let why = reply["why"]
        .as_str()
        .or(reply["error"].as_str())
        .unwrap_or("no answer");
    format!("The agent's queue couldn't be changed: {why}")
}
