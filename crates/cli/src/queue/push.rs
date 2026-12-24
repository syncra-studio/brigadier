//! A queued message the user pushes: into the turn that runs, or as the next one where none does.

use super::*;
use std::time::{Duration, Instant};

/// What a command on a message no longer queued answers: it went, or was deleted, meanwhile, which
/// is nothing to show the user. Not ok, so a client that doesn't know `gone` takes it as before.
pub(super) fn gone(qid: &str) -> Value {
    json!({"ok": false, "gone": true, "error": missing(qid).to_string()})
}

/// Whether a refusal only says the session is between states (a turn not begun yet, a summary, a
/// switch or restart under way, an agent that just exited): it passes by itself, so it's tried
/// again and never shown.
pub(super) fn passing(reply: &Value) -> bool {
    let busy = [
        "not_running",
        "busy",
        "changed",
        "busy: a turn is running",
        "no_child",
    ];
    reply["error"].as_str().is_some_and(|e| busy.contains(&e))
}

/// When a push between states is answered by: within the phone's 30 s deadline.
const WAIT: Duration = Duration::from_secs(28);
/// A try's longest: one that starts a turn waits for its agent's start (`owner::call`'s spawn).
const TRY: Duration = Duration::from_secs(20);

/// The Stops session `dir` has had.
pub(crate) fn stops(dir: &Path) -> io::Result<u64> {
    Ok(read(dir)?.stops)
}

/// Whether steer `cid` is logged and its agent hasn't read it: its row is handed, till its receipt
/// settles it (`step::settle`). One that became a turn of its own is that turn's to show.
fn unsettled(dir: &Path, cid: &str) -> bool {
    core::fold(dir, true).is_ok_and(|f| {
        let f = f.fold;
        let turn = f.turn.as_ref().and_then(|t| t.cid.as_deref());
        let own = turn == Some(cid) || f.last.as_ref().is_some_and(|l| l["cid"] == cid);
        !own && (f.acking.contains_key(cid) || f.unread(cid))
    })
}

/// A message steered straight from the field: a handed row till its agent has read it, so one
/// refused or stopped unread waits in the queue again, paused after a Stop since it was sent
/// (`stops`, those counted before). Whether it was kept so.
pub(crate) fn steered(
    dir: &Path,
    cid: &str,
    text: &str,
    parts: &Value,
    stops: u64,
) -> io::Result<bool> {
    change(dir, |q| {
        let keep = unsettled(dir, cid);
        if keep && !q.items.iter().any(|i| i.id == cid) {
            let now = brigadier_frames::log::now_ms();
            q.items.push(Item {
                id: cid.into(),
                text: text.into(),
                parts: parts.clone(),
                at: now,
                handed: Some(now),
                ..Item::default()
            });
            q.paused |= q.stopping || q.stops != stops;
        }
        Ok(keep)
    })
}

/// `queue <id> steer <qid>`, under its queued id: gone from the queue once the log has it. Between
/// states nothing takes it yet: it's tried again a second apart, the lock let go between. A Stop since it was clicked (`--stops`, those its row showed) or its first try ends
/// it, a Resume after it too; a queue paused before then doesn't (Send now on a paused row). Still
/// refused, it stays queued, and its refusal is answered. With no turn it starts one, so never
/// beside a `!` command.
pub(super) fn steer(
    data: &Path,
    id: &str,
    dir: &Path,
    qid: &str,
    args: &[String],
) -> io::Result<Option<Value>> {
    let start = Instant::now();
    let spec = core::load(data, id)?;
    let mut stops = flag(args, "--stops").and_then(|n| n.parse().ok());
    loop {
        let (reply, went) = change(dir, |q| {
            super::step::mine(q, qid)?;
            if !q.items.iter().any(|i| i.id == qid) {
                return Ok((gone(qid), false));
            }
            let first = *stops.get_or_insert(q.stops);
            if q.stops != first {
                return Ok((json!({"ok": false, "error": "paused"}), false));
            }
            // A command never steers in: it waits for the turn's end [D54].
            let running = || core::fold(dir, true).map(|f| f.fold.turn.is_some());
            let item = q.items.iter().find(|i| i.id == qid);
            // One typed out in full is the session's own agent's: a worker's row is the worker's to take.
            let command = match item {
                Some(i) if i.command.is_some() || core::message::commands_in(&i.parts) => true,
                Some(i) => i.to.is_none() && core::message::typed_in(&spec, &i.text, &i.parts)?,
                None => false,
            };
            if command && running()? {
                let message = "A command waits for the turn to end.";
                return Ok((
                    json!({"ok": false, "error": "command_waits", "message": message}),
                    false,
                ));
            }
            // Waiting in its agent's inbox: a steer there; it leaves on its receipt [D65 Q19].
            if let Some(reply) = super::inbox::steer(data, id, q, qid)? {
                return Ok((reply, false));
            }
            let item = (q.items.iter())
                .find(|i| i.id == qid && i.shell.is_none())
                .ok_or_else(|| missing(qid))?;
            if item.to.is_some() {
                let n = q.items.len();
                return Ok(match to::give(data, id, q, qid, true)? {
                    Some(reply) => (reply, q.items.len() < n),
                    None if q.items.len() < n => (Value::Null, true),
                    // Its worker is paused: it waits for Resume, said so rather than as sent.
                    None => (json!({"ok": false, "error": "paused"}), false),
                });
            }
            if !q.running.is_empty() && core::fold(dir, true)?.fold.turn.is_none() {
                let message = "A command is running: this goes once it ends.";
                return Ok((
                    json!({"ok": false, "error": "command_running", "message": message}),
                    false,
                ));
            }
            // A try begun past this, the lock waited for, could answer after the phone gave up.
            if start.elapsed() + TRY > WAIT {
                return Ok((json!({"ok": false, "error": "busy"}), false));
            }
            let origin = item.origin.as_deref().unwrap_or("user");
            let (text, parts) = (item.text.clone(), item.parts.clone());
            let cid = item.cid();
            // A retry queued behind its hand-off keeps its link; a command, it never steers in [D219].
            let reply = match item.retry_of.as_deref() {
                Some(of) => {
                    core::message::take(data, dir, &parts, None)?;
                    control::send(data, &spec, &text, parts, Some(&cid), None, Some(of), true)?
                }
                None => {
                    let reply =
                        control::steer_as(data, id, &text, &parts, Some(&cid), origin, true)?;
                    // A cut-off turn takes none: as a message, it starts the agent again, as a send's does.
                    let dead = reply["error"] == "not_running" && reply["answered"] != false;
                    if origin == "user" && dead && cut::now(data, id)?.1 == "interrupted" {
                        crate::owner::ensure(data, &spec)?;
                        control::send(data, &spec, &text, parts, Some(&cid), None, None, true)?
                    } else {
                        reply
                    }
                }
            };
            let went = went(dir, &reply, &cid);
            let unread = went && unsettled(dir, &cid);
            match q.items.iter_mut().find(|i| i.id == qid) {
                Some(i) if unread => i.handed = Some(brigadier_frames::log::now_ms()),
                _ if went => q.items.retain(|i| i.id != qid),
                _ => {}
            }
            Ok((reply, went))
        })?;
        if went {
            return Ok(None);
        }
        if !passing(&reply) || start.elapsed() + Duration::from_secs(1) + TRY > WAIT {
            return Ok(Some(reply));
        }
        thread::sleep(Duration::from_secs(1));
    }
}

/// Whether a message reached the log under `cid`: delivered, logged though not proven delivered
/// (the log's to settle from here), written to an agent whose reply is still to come, or found there.
pub(super) fn went(dir: &Path, reply: &Value, cid: &str) -> bool {
    matches!(
        reply["result"].as_str(),
        Some("delivered" | "logged" | "sent")
    ) || core::fold(dir, true).is_ok_and(|f| f.fold.cids.contains_key(cid))
}

/// What the id of an answer to a question a limit left up starts with (`control/given.rs`).
pub(crate) const LATE: &str = "late";

/// Such answers that wait in the queue, into the turn that carries the chat on: its agent needs
/// them now, not once that turn ends. One it can't take so stays queued for then.
pub(crate) fn late(data: &Path, id: &str) {
    let dir = core::session_dir(data, id);
    let q = read(&dir).unwrap_or_default();
    let late = |i: Item| (i.id.starts_with(LATE) && i.handed.is_none()).then_some(i.id);
    let ids: Vec<_> = q.items.into_iter().filter_map(late).collect();
    if ids.is_empty() {
        return;
    }
    let (data, id) = (data.to_path_buf(), id.to_string());
    thread::spawn(move || {
        for qid in ids {
            if let Err(e) = steer(&data, &id, &dir, &qid, &[]) {
                eprintln!("brigadierd: queue {id}: {e}");
            }
        }
    });
}
