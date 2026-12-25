//! The queue's drain [D188]: what may go now goes, a message to the agent, a `!` command to its shell.

use super::*;
use crate::control::enter;
use std::cell::Cell;
use std::collections::BTreeSet;
use std::sync::{Mutex, PoisonError};

/// What the agent reads after a command's report (proposed words).
const REPLY: &str =
    "\n\nIf it needs nothing from you, say how it went in one short line; else go on from it.";

/// What a worker reads ahead of the message that goes once its limit reset, where that limit cut
/// its turn short (proposed words).
const CUT: &str = "[Your last turn was cut off at your usage limit, which has reset. Finish what it asked too, along with this message. Don't redo anything you already did.]\n\n";

/// The states a session takes its next queued message in: between turns, however the last ended
/// but at a limit, a sign-in or a cut-off run, which need the user (D237); but for a cut-off
/// worker, which its parent's message carries on (`cut`).
pub(super) const DRAINS: [&str; 4] = ["idle", "idle_jobs", "stopped", "failed"];

/// Sessions handing rows into their agent's inbox now.
static HANDING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// Sessions sending their first queued message now.
static DRAINING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// Whether a worker at its limit, or on the routing card its limit opened, takes its next message:
/// a minute past its reset, as a chat's carry-on goes, and no move of the daemon's under way for
/// it, which goes first where an account has room [D2028]. A fix turn's limit with nothing sent
/// stays its end [D3026].
fn past_limit(worker: bool, state: &str, resets: Option<u64>) -> bool {
    let now = brigadier_frames::log::now_ms();
    worker
        && matches!(state, "limited" | "waiting_answer")
        && resets.is_some_and(|r| r.saturating_add(core::reset::waits().0) <= now)
}

/// A worker at its limit given no reset time, a message waiting to go: its account's usage asked
/// for one every few minutes, as a chat's is (the daemon's `reset.rs`); the note a reading leaves
/// lets it go by `past_limit`, never a guess [D74, D182]. `finished`: its row's, so a later limit
/// is asked at once. One ask at a time each, as a check can take a while.
fn ask(data: &Path, id: &str, finished: &Value) {
    static ASKED: Mutex<BTreeMap<String, (Value, u64)>> = Mutex::new(BTreeMap::new());
    static GOING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
    let now = brigadier_frames::log::now_ms();
    let mut asked = ASKED.lock().unwrap_or_else(PoisonError::into_inner);
    let again = |when: u64| when.saturating_add(core::reset::waits().1);
    if (asked.get(id)).is_some_and(|(at, when)| at == finished && now < again(*when)) {
        return;
    }
    let Some(going) = enter(&GOING, id.to_string()) else {
        return;
    };
    asked.insert(id.into(), (finished.clone(), now));
    let (data, id) = (data.to_path_buf(), id.to_string());
    thread::spawn(move || {
        let _going = going;
        if let Err(e) = crate::accounts::reset::ask(&data, &id) {
            eprintln!("brigadierd: queue {id}: limit: {e}");
        }
    });
}

/// The daemon's pass: each session between turns whose queue waits and isn't paused sends its
/// first message, off the daemon's loop; a worker's go to it once it's free.
/// `switching`: whether the daemon's own move of a session at its limit is under way.
pub fn drain(data: &Path, rows: &BTreeMap<String, Value>, switching: fn(&str) -> bool) {
    to::pass(data, rows);
    for (id, row) in rows {
        let q = &row["queue"];
        if q.is_null() {
            continue;
        }
        let state = row["state"].as_str().unwrap_or("");
        let cut = state == "interrupted";
        let Ok(q) = serde_json::from_value::<Queue>(q.clone()) else {
            continue;
        };
        if q.items.iter().any(|i| i.handed.is_some()) {
            step::settle(data, id);
        }
        // An agent with an inbox of its own holds what waits there from when it's added, while
        // its turn runs: Enter means after this turn, on the agent's own timing [D65 Q19, D34].
        let inbox =
            core::adapters::get(row["backend"].as_str().unwrap_or("")).is_some_and(|a| a.inbox());
        if inbox
            && matches!(state, "working" | "silent")
            && row["picked"].is_null()
            && !q.paused
            && !q.stopping
            && !q.ready().is_empty()
            && let Some(going) = enter(&HANDING, id.clone())
        {
            // One hand-over at a time each, so its inbox takes them in the strip's order.
            let dir = core::session_dir(data, id);
            thread::spawn(move || {
                let _going = going;
                if let Err(e) = step::hand(&dir, "queue") {
                    eprintln!("brigadierd: queue: {e}");
                }
            });
        }
        let held = (row["holding"] == true).then(|| row["dealt"].as_u64().unwrap_or(0));
        let first = (q.items.iter().enumerate()).find(|(at, i)| {
            q.goes(*at, held)
                && (!cut || cut::parents(&core::session_dir(data, id), i.origin.as_deref()))
        });
        let worker = !row["worker"].is_null();
        if worker
            && matches!(state, "limited" | "waiting_answer")
            && row["resets"].is_null()
            && first.is_some_and(|(_, i)| i.error.is_none())
            && !q.paused
            && !switching(id)
        {
            ask(data, id, &row["finished"]);
        }
        if first.is_none_or(|(_, i)| i.error.is_some())
            || q.paused
            || !(cut
                || DRAINS.contains(&state)
                || past_limit(worker, state, row["resets"].as_u64())
                    && !switching(id))
            // A rebirth due goes first: what's queued lands in its fresh conversation [D88]. One
            // after a turn's end waits for it instead: it starts that conversation itself [D10].
            || !row["rebirth"].is_null() && row["rebirth"] != "renew"
            // A compaction under way: it goes in after its boundary [D31].
            || row["compacting"] == true
            // A queued command (/compact) waits while an outliving card still waits on the user.
            // One that only waits on a drawing's answer holds nothing: the fold says which.
            || first.is_some_and(|(_, i)| i.command.is_some())
                && row["mark"] == "needs"
                && core::fold(&core::session_dir(data, id), true)
                    .is_ok_and(|f| fold::open_card(&f.fold))
        {
            continue;
        }
        let Some(going) = enter(&DRAINING, id.clone()) else {
            continue;
        };
        let (data, id) = (data.to_path_buf(), id.clone());
        thread::spawn(move || {
            let _going = going;
            if let Err(e) = send_first(&data, &id, switching) {
                eprintln!("brigadierd: queue {id}: {e}");
            }
        });
    }
}

/// Whether session `dir` takes a message from its queue as its next turn: what's first may go,
/// its block `held` open or not. Brigadier's own words ask as if it isn't: they go after one that
/// waits for that.
pub fn takes(dir: &Path, held: Option<u64>) -> bool {
    let q = read(dir).unwrap_or_default();
    let first = (0..q.items.len()).find(|at| q.goes(*at, held));
    !q.paused && first.is_some_and(|at| q.items[at].error.is_none())
}

/// Sends the first queued message, judged and sent under the queue's lock (another pass that finds
/// it held leaves it). The host takes it only if nothing reached the log since the session was
/// judged between turns; a changed session keeps it queued. It leaves the queue only once the log
/// has it; a refusal stays on it, and the queue waits there. A call to its host that
/// failed is no refusal: it's tried again under its id, which the log takes once.
fn send_first(data: &Path, id: &str, switching: fn(&str) -> bool) -> io::Result<()> {
    let dir = core::session_dir(data, id);
    // Warmed already by an earlier pass's, which sends after it.
    if !crate::rewind::warm(data, id) {
        return Ok(());
    }
    let Some(_lock) = take_lock(&dir.join("queue.lock"))? else {
        return Ok(());
    };
    for last in [false, false, true] {
        if !try_first(data, id, last, switching)? {
            break;
        }
    }
    Ok(())
}

/// One try of it, the queue's lock held; says whether another is due. The `last` says why on it.
fn try_first(data: &Path, id: &str, last: bool, switching: fn(&str) -> bool) -> io::Result<bool> {
    // A worker takes nothing queued before its brief has gone (held before it started) [C32].
    if crate::routing::unbriefed(data, id) {
        return Ok(false);
    }
    let dir = core::session_dir(data, id);
    let spec = core::load(data, id)?;
    crate::rewind::settle_held(data, &spec)?;
    locked(&dir, |q| {
        let (f, state) = cut::now(data, id)?;
        let cut = state == "interrupted";
        let held = crate::workers::holding(data, id).then_some(f.dealt);
        let goes = |at: &usize| {
            let origin = q.items[*at].origin.as_deref();
            q.goes(*at, held) && (!cut || cut::carries(&dir, &f, origin))
        };
        let Some(at) = (0..q.items.len()).find(goes) else {
            return Ok(false);
        };
        let item = q.items[at].clone();
        if q.paused || item.error.is_some() {
            return Ok(false);
        }
        let cid = item.cid();
        if f.cids.contains_key(&cid) {
            peer::carry(data, id, &f, &item)?;
            q.items.remove(at);
            return Ok(false);
        }
        // A command picked mid-turn, now that it ended [D60].
        if let Some(name) = item.command {
            if brigadier_core::fold::open_card(&f) {
                return Ok(false);
            }
            let reply = crate::command::now(data, id, &name)?;
            // shortcut: one refused at the turn's end (its agent gone meanwhile) just leaves, as
            // `command` checked it was listed; show its refusal if that ever happens.
            if reply["ok"] != true {
                eprintln!("brigadierd: queue {id}: /{name}: {}", reply["error"]);
            }
            q.items.remove(at);
            return Ok(false);
        }
        if item.shell.as_deref() == Some("wait") {
            if f.turn.is_none() && DRAINS.contains(&state.as_str()) {
                match crate::tabs::terminal::shell::start(data, id, &item.id, &item.text) {
                    Ok(()) => {
                        q.items.remove(at);
                        q.running.push(item.id);
                    }
                    Err(e) => q.items[at].error = Some(e.to_string()),
                }
            }
            return Ok(false);
        }
        // Archived since it was queued, nothing under way: settled once, not tried for ever.
        if matches!(core::session::lifecycle(&dir), (Some(_), Value::Null)) {
            q.items[at].error = Some("This chat was archived".into());
            return Ok(false);
        }
        // A finished worker's freed worktree comes back before its next message, as a send's does [D143].
        if let Err(e) = crate::workers::bring_back(data, id) {
            q.items[at].error = Some(e.to_string());
            return Ok(false);
        }
        owner::ensure(data, &spec)?;
        let ping = owner::call(data, id, json!({"op": "ping"}))?;
        let Some(len) = ping["len"].as_u64() else {
            return Ok(false);
        };
        let f = core::fold(&dir, true)?;
        let live = fold::live(&f.fold, owner::state(data, id), &dir, &procs::all());
        let status = fold::status(&f.fold, &live);
        let state = status["state"].as_str().unwrap_or("");
        let worker = crate::workers::link(data, id).is_some();
        let limited = !cut && past_limit(worker, state, f.fold.resets) && !switching(id);
        let free = match cut {
            // A turn still open in the log is ended by its child's exit, on its way.
            true => state == "interrupted" && f.fold.turn.is_none(),
            false => DRAINS.contains(&state) || limited,
        };
        if live.owner != Owner::Alive || !free || core::rebirth::compacting(&f.fold) {
            return Ok(false);
        }
        if cut {
            core::sweep(&f.fold, &dir);
        }
        let child = ping["child"]
            .as_i64()
            .map(|_| ping["spawn"].as_u64().unwrap_or(0));
        let unanswered = Cell::new(false);
        let call = |mut req: Value| {
            // A replace judges idleness itself, later: its own guard stands.
            if req["if_len"].is_null() && matches!(req["op"].as_str(), Some("input" | "spawn")) {
                req["if_len"] = len.into();
            }
            let reply = owner::call(data, id, req);
            unanswered.set(reply.is_err());
            reply
        };
        let parts = item.parts.clone();
        let mut msg = core::message::compose(&spec, &item.text, parts, None)?;
        if item.shell.is_some() {
            msg.agent += REPLY;
        }
        // A turn its limit cut with no result: this message finishes it too, and reports for both.
        let short = limited
            .then(|| crate::workers::cut_short(data, id, &f.fold))
            .flatten();
        if let Some(turn) = &short {
            msg.agent.insert_str(0, CUT);
            crate::workers::carry_cut(data, id, &f.fold, turn, &cid)?;
        }
        // What's held for the parent's next message goes with it [D329].
        let held = crate::workers::with_next(data, id, Some(&cid), &mut msg);
        let reply = core::send(
            &crate::routing::told(data, &spec),
            &f.fold,
            child,
            &call,
            &cid,
            item.origin.as_deref().unwrap_or("user"),
            &msg,
            None,
            item.retry_of.as_deref(),
        );
        if went(&dir, &reply, &cid) {
            crate::workers::went_with(data, id, held);
            peer::carry(data, id, &f.fold, &item)?;
            q.items.remove(at);
        } else if unanswered.get() && !last {
            return Ok(true);
        } else if !passing(&reply) {
            // A turn that began meanwhile is no refusal: it's tried again once that one ends.
            let why = reply["message"]
                .as_str()
                .or(reply["error"].as_str())
                .unwrap_or("refused");
            q.items[at].error = Some(why.into());
        }
        Ok(false)
    })
}

/// Whether the drain sends `id` a queued message once it's between turns, as `drain` reads it
/// from the queue file, fresher than `row`: a `wait` just after a send isn't over yet. A paused
/// or stopping queue, or a first message that failed, never goes by itself [CL-2].
pub fn will_go(data: &Path, id: &str, row: &Value) -> bool {
    let Ok(q) = read(&core::session_dir(data, id)) else {
        return false;
    };
    let held = (row["holding"] == true).then(|| row["dealt"].as_u64().unwrap_or(0));
    let first = (q.items.iter().enumerate()).find(|(at, _)| q.goes(*at, held));
    let state = row["state"].as_str().unwrap_or("");
    !q.paused
        && !q.stopping
        && DRAINS.contains(&state)
        && first.is_some_and(|(_, i)| i.error.is_none())
}
