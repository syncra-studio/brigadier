//! A chat's carry-on once its usage limit has reset, outside a night [C34, C54]: the daemon asks
//! here once the row's `reset.due` has passed (the D2028 pattern, no timer), and this command,
//! under the session's fence, checks it all again and sends only if it's still due. A message the
//! user sent meanwhile ended the limit, so nothing is due.

use crate::owner;
use brigadier_core::{self as core, Spec, adapters, fold::Fold, message::Message};
use brigadier_frames::log;
use serde_json::{Value, json};
use std::io;
use std::path::Path;

/// The row's `reset`: its carry-on, or why it won't go by itself; none for a worker (routing's
/// hold waits for it, D2028), archived or going, in a night (the night carries on, C17), or at no
/// limit. Always on: moving to another agent instead is the switch's, and Stop ends the wait [D182].
pub fn row(spec: &Spec, f: &Fold, worker: bool) -> Option<Value> {
    let off = f.limit.is_none()
        || !f.turn.is_none()
        || worker
        || core::session::retired(&spec.dir).is_some()
        || core::overnight::load(&spec.dir).night();
    if off {
        return None;
    }
    let mut due = core::reset::reset_due(f, |last| {
        let b = last["backend"].as_str().unwrap_or(&spec.backend);
        let (Some(a), Some(id)) = (adapters::get(b), f.resume.get(b)) else {
            return false;
        };
        a.accepted(
            &core::as_run(spec, f, b, None),
            id,
            last["cid"].as_str().unwrap_or(""),
        )
    })?;
    // A try refused (a rule, the project's trust, a level): its words, while it tries each minute.
    let refused: Value = crate::workers::read_json(&spec.dir.join(REFUSED)).unwrap_or_default();
    if due["cid"].is_string() && refused["cid"] == due["cid"] {
        due["error"] = refused["error"].clone();
    }
    Some(due)
}

/// A worker's limit given no time, with a message waiting that goes at its reset: its account's
/// usage asked as a chat's is, for the queue's drain [D74, D182].
pub(crate) fn ask(data: &Path, id: &str) -> io::Result<()> {
    let spec = core::load(data, id)?;
    owner::ensure(data, &spec)?;
    probe(data, id, &spec)
}

/// A limit its CLI gave no time for (a 429 with no reset): its account's usage read, and the reset
/// its latest reading gives, or now where it shows room past it, noted in the log, unless the log moved
/// meanwhile; none read, none noted, never a guess [D74, D182]. Outside the fence: the read takes
/// a few seconds. A worker's too: its queue's drain goes by that note, as a chat's carry-on does.
fn probe(data: &Path, id: &str, spec: &Spec) -> io::Result<()> {
    // The log's length with the limit still given no time, and its fold, else none.
    let unknown = || -> io::Result<Option<(u64, core::fold::Fold)>> {
        let ping = owner::call(data, id, json!({"op": "ping"}))?;
        let f = core::fold(&spec.dir, true)?.fold;
        let held = row(spec, &f, false).is_some_and(|d| d["held"] == "unknown");
        Ok(ping["len"].as_u64().filter(|_| held).map(|len| (len, f)))
    };
    let Some((mut len, f)) = unknown()? else {
        return Ok(());
    };
    let b = if f.backend.is_empty() {
        &spec.backend
    } else {
        &f.backend
    };
    let account = f.limit_on.clone().unwrap_or_default();
    // A login Remove took is never checked [#1056].
    if account.is_empty() && core::account::login_off(data, b) {
        return Ok(());
    }
    let model = (f.models.get(b).cloned())
        .or(spec.model.clone())
        .unwrap_or_default();
    let Ok(a) = crate::accounts::agent(b) else {
        return Ok(());
    };
    // A window used up that resets after the limit came explains it, even once that reset passed;
    // read before the check too, whose fresh reading replaces it.
    let frees = || crate::usage::frees(data, b, &account, &model, f.finished);
    let before = frees();
    crate::accounts::check(a, data, &account, &spec.cwd);
    // The CLI saying the 429 was the server's, not the account's, and its latest reading (that
    // check, or its runs' own limit events, as Claude's check reads none) showing room on every
    // window of the model: it carries on now; its next 429 is asked again.
    let windows: Vec<_> = (crate::usage::of(data, b, &account).into_iter())
        .filter(|w| (w.models.as_ref()).is_none_or(|m| m.contains(&model)))
        .collect();
    // The CLI's own word on this limit that it is the server's: Claude's for a bare 429.
    // shortcut: its words, until its stream marks a server throttle apart.
    let server = (f.limit.as_deref()).is_some_and(|l| l.contains("not your usage limit"));
    let room =
        server && !windows.is_empty() && (windows.iter()).all(|w| w.used.is_some_and(|u| u < 100));
    // Or with no word from the CLI, a reading since the limit with room on a window renewed since:
    // since the limited turn's own end, a quiet one's too, which leaves `finished` as it was.
    let ended = |f: &Fold| (f.last.as_ref()).and_then(|l| l["ts"].as_u64());
    let since = ended(&f).unwrap_or(0).max(f.finished);
    let room = room || crate::usage::renewed(data, b, &account, &model, since);
    // A fresh reading still full with no reset says the one kept from before didn't free it.
    let full = (windows.iter()).any(|w| w.used.is_some_and(|u| u >= 100) && w.resets.is_none());
    let before = before.filter(|_| !full);
    // Room now over the reset a window full before the check gave: it may have been freed early.
    let Some(resets) = frees().or(room.then(log::now_ms)).or(before) else {
        return Ok(());
    };
    let note = json!({"event": "limit_resets", "resets": resets});
    // A line logged meanwhile (a note, a check) refuses it: asked again while the limit still holds.
    for _ in 0..3 {
        let reply = owner::call(data, id, json!({"op": "note", "data": note, "if_len": len}))?;
        if reply["error"] != "changed" {
            break;
        }
        // Only for the limit read, its turn's end the same: a later one has its own reset.
        match unknown()? {
            Some((now, g))
                if g.finished == f.finished
                    && ended(&g) == ended(&f)
                    && (g.limit.as_ref(), g.limit_on.as_ref(), g.backend.as_str())
                        == (f.limit.as_ref(), f.limit_on.as_ref(), f.backend.as_str())
                    && g.models.get(b) == f.models.get(b) =>
            {
                len = now
            }
            _ => break,
        }
    }
    Ok(())
}

/// The last carry-on refused, `{cid, error}`, for the row's words.
const REFUSED: &str = "reset.json";

pub fn run(data: &Path, id: &str) -> io::Result<Value> {
    let not_due = json!({"ok": false, "error": "not_due"});
    let spec = core::load(data, id)?;
    owner::ensure(data, &spec)?;
    crate::rewind::settled(data, &spec)?;
    let worker = crate::workers::link(data, id).is_some();
    probe(data, id, &spec)?;
    let _fence = core::session::fence(data, &spec)?;
    // The log's length before it's read: a Stop or message landing meanwhile refuses the send.
    let ping = owner::call(data, id, json!({"op": "ping"}))?;
    let Some(len) = ping["len"].as_u64() else {
        return Ok(not_due);
    };
    let f = core::fold(&spec.dir, true)?.fold;
    let Some(due) =
        row(&spec, &f, worker).filter(|d| d["due"].as_u64().is_some_and(|at| at <= log::now_ms()))
    else {
        return Ok(not_due);
    };
    let cid = due["cid"].as_str().unwrap_or("");
    if f.cids.contains_key(cid) {
        return Ok(not_due);
    }
    let child = (ping["child"].as_i64()).map(|_| ping["spawn"].as_u64().unwrap_or(0));
    let first = std::cell::Cell::new(true);
    // Every write till one lands: an input finding no child leaves the log as it was, so the
    // spawn after it is guarded too.
    let call = |mut req: Value| {
        let writes = matches!(req["op"].as_str(), Some("input" | "spawn"));
        // Still due right before it goes: a setup's confirm or restart can wait, and its newer
        // log length would take in a Stop meanwhile; the setting turned off leaves no mark there.
        if writes {
            let now = core::fold(&spec.dir, true)?.fold;
            let still = row(&spec, &now, worker).is_some_and(|d| d["cid"] == cid);
            if !still || now.cids.contains_key(cid) {
                return Ok(json!({"ok": false, "error": "changed"}));
            }
        }
        let guard = req["if_len"].is_null() && writes && first.get();
        if guard {
            req["if_len"] = len.into();
        }
        let reply = owner::call(data, id, req)?;
        if guard && reply["error"] != "no_child" {
            first.set(false);
        }
        Ok(reply)
    };
    let spec = crate::routing::told(data, &spec);
    let mut reply = core::send(
        &spec,
        &f,
        child,
        &call,
        cid,
        "system",
        &Message::plain(core::reset::LIMIT_RESET),
        due["backend"].as_str().filter(|b| !b.is_empty()),
        due["of"].as_str(),
    );
    let error = reply["message"].as_str().or(reply["error"].as_str());
    match error.filter(|_| reply["ok"] != true && reply["error"] != "changed") {
        Some(e) => core::write_atomic(
            &spec.dir.join(REFUSED),
            json!({"cid": cid, "error": e}).to_string().as_bytes(),
        )?,
        None => _ = std::fs::remove_file(spec.dir.join(REFUSED)),
    }
    if reply["ok"] == true {
        crate::queue::late(data, id);
    }
    reply["recovered"] = "reset".into();
    Ok(reply)
}
