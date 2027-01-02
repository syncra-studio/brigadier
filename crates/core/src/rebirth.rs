//! Rebirth [D88, D108, D113; repo-merge D86, D88]: once a conversation's context passes
//! its threshold Brigadier carries the session on in a fresh conversation of the same agent,
//! account, model and effort, started from the hand-off. A running turn is never cut for it: one
//! that ended past it rebirths with the next input, and one whose window refused it at once
//! ("cut") [D7, D10]. Past a ceiling a bit above the line, the CLI's own compaction catches one
//! turn that keeps growing [D31].

mod fit;

use crate::fold::Fold;
use crate::{Spec, adapters, as_run};
use brigadier_frames::log::now_ms;
pub use fit::{ceiling, line, line_to, net, room_line, threshold, window};
use fit::{lull_base, window_to};
use serde_json::{Value, json};

/// Whether agents get their CLI's to-do tool, whose list the hand-off carries [D104, D116];
/// `BRIGADIER_NO_TODO` turns it off.
pub fn todo() -> bool {
    std::env::var_os("BRIGADIER_NO_TODO").is_none()
}

/// Idle time before opportunistic cache-expiry renewal: 55 minutes, matching the ~1h cache TTL;
/// `BRIGADIER_IDLE_RENEW_MS` sets it.
fn idle_renew_ms() -> u64 {
    let set = std::env::var("BRIGADIER_IDLE_RENEW_MS").ok();
    set.and_then(|v| v.parse().ok()).unwrap_or(55 * 60_000)
}

/// Soft ceiling for lull renewal, raised after a renewal to keep headroom up to the hard line: the
/// least it grows first, so CLI overhead or a fuller packet never renews again and again, is 60k.
fn lull_line(spec: &Spec, f: &Fold) -> Option<u64> {
    let w = window_to(spec, f, backend(spec, f), None);
    let c = f.context.clone().unwrap_or_default();
    let base = lull_base(w)?;
    let floor = c["sent"]
        .as_u64()
        .and_then(|_| c["start"].as_u64())
        .filter(|&s| s > 0)
        .map_or(base, |s| s.saturating_add(60_000).min(threshold(w)));
    Some(base.max(floor))
}

/// True when the session is at a clean quiescence point between tasks: no live subagents/wakes,
/// no active workers, no queued follow-ups, and the last turn finished cleanly with no open card.
fn at_lull(spec: &Spec, f: &Fold) -> bool {
    let unanswered = |l: &Value| {
        l["unanswered"] == true || l["unanswered"].as_array().is_some_and(|a| !a.is_empty())
    };
    let clean_last = f
        .last
        .as_ref()
        .is_some_and(|l| l["outcome"] == "done" && !unanswered(l));
    if !clean_last || busy(f) || crate::fold::open_card(f) || !f.waiting.is_empty() {
        return false;
    }
    !crate::handoff::workers(&spec.dir, &[])
        .iter()
        .any(|(_, _, s)| !matches!(s, crate::handoff::Standing::Back))
}

/// The size below which a fresh conversation saves too little: 52% of its line, at most 60k.
fn floor(spec: &Spec, f: &Fold) -> u64 {
    (line(spec, f) * 52 / 100).min(60_000)
}

/// True when the session has sat idle long enough for prompt cache expiry (`>= 55 min` default)
/// with context already at or above its `floor`.
fn idle_expired(spec: &Spec, f: &Fold) -> bool {
    if began_past(spec, f) || compacting(f) || busy(f) || crate::fold::open_card(f) {
        return false;
    }
    let (ms, floor) = (idle_renew_ms(), floor(spec, f));
    let used = f.context.as_ref().and_then(|c| c["used"].as_u64());
    let last_ts = f.last.as_ref().and_then(|l| l["ts"].as_u64()).unwrap_or(0);
    let idle = now_ms().saturating_sub(last_ts);
    ms > 0 && used.is_some_and(|u| u >= floor) && last_ts > 0 && idle >= ms
}

/// Whether the conversation is due a fresh one [D11, D31]: past its line, or its CLI compacted and
/// it's not known to be below its `floor` since, or its CLI tried to and failed; never while a
/// compaction runs, nor for one that began past its line.
fn spent(spec: &Spec, f: &Fold) -> bool {
    if compacting(f) || began_past(spec, f) || crate::fold::open_card(f) {
        return false;
    }
    let used = f.context.as_ref().and_then(|c| c["used"].as_u64());
    let compacted = f.cycle.done > 0 && used.is_none_or(|u| u >= floor(spec, f));
    f.cycle.early.is_some() || compacted || full(spec, f)
}

/// Whether its CLI compacts now: what's queued waits. A dead child with no open turn is no longer
/// compacting.
pub fn compacting(f: &Fold) -> bool {
    let dead = f.child.as_ref().is_some_and(|c| c.exited) && f.turn.is_none();
    !dead && f.cycle.running
}

/// Whether the conversation goes on in a fresh one now: `spent`, at a lull past the soft ceiling, or
/// idle past the floor; never while `busy` or its `jobs` run [D10].
pub fn renews(spec: &Spec, f: &Fold) -> bool {
    let used = f.context.as_ref().and_then(|c| c["used"].as_u64());
    let lull = || {
        !compacting(f)
            && !began_past(spec, f)
            && lull_line(spec, f).zip(used).is_some_and(|(l, u)| u >= l)
            && at_lull(spec, f)
    };
    !busy(f) && (spent(spec, f) || idle_expired(spec, f) || lull()) && !jobs(spec, f)
}

/// Whether its CLI's own record of the conversation is gone, so a resume would go on empty,
/// forgetting it all: it renews from the hand-off instead, as a rebirth does (D87, D119).
/// `to`: the agent launched, else the session's.
pub fn lost(spec: &Spec, f: &Fold, to: Option<&str>) -> bool {
    let b = to.unwrap_or(backend(spec, f));
    unheard(f, b)
        || (f.resume.get(b).zip(adapters::get(b)))
            .is_some_and(|(r, a)| a.lost(&as_run(spec, f, b, None), r))
}

/// Whether `b`'s fresh conversation never got the hand-off it was to begin from: the input that
/// carried it ended before the agent read it, so the next one carries it again.
pub fn unheard(f: &Fold, b: &str) -> bool {
    f.last.as_ref().is_some_and(|t| {
        t["switch"]["fresh"] == true
            && t["backend"] == b
            && t["delivered"] == false
            && (t["printed"] == false || !f.resume.contains_key(b))
    })
}

/// A lost conversation's record when no hand-off could be built: it starts fresh with `sent`
/// alone, its row saying it couldn't be resumed (D87).
pub fn unresumed(spec: &Spec, f: &Fold, label: &str, sent: &str) -> (Option<Value>, String) {
    let mut change = record(spec, f, "unresumable", sent);
    let note = format!("{label} couldn't resume this conversation · started a new one");
    (change["note"], change["from_label"], change["to_label"]) =
        (note.into(), label.into(), label.into());
    (Some(change), sent.into())
}

/// The agent its next turn goes to: the one picked, while no turn runs; else the session's [D90].
pub fn next<'a>(spec: &'a Spec, f: &'a Fold) -> &'a str {
    match f.picked.as_ref().filter(|_| f.turn.is_none()) {
        Some(p) => &p.backend,
        None => backend(spec, f),
    }
}

/// Another login of `backend` picked for that turn, "" the computer's [D226]; none while a turn runs.
pub fn next_login<'a>(f: &'a Fold, backend: &str) -> Option<&'a str> {
    let picked = f.picked.as_ref().filter(|_| f.turn.is_none());
    picked.filter(|p| p.backend == backend)?.account.as_deref()
}

/// `backend`, read from the session's log: as it started where that can't be.
pub fn agent(spec: &Spec) -> String {
    let f = crate::fold(&spec.dir, true).map(|f| f.fold);
    f.map_or_else(|_| spec.backend.clone(), |f| backend(spec, &f).to_string())
}

/// The backend the session runs on now.
pub fn backend<'a>(spec: &'a Spec, f: &'a Fold) -> &'a str {
    match f.backend.as_str() {
        "" => &spec.backend,
        b => b,
    }
}

/// A context reading, `{used, window, of, start}`: the window of the model `of` it, kept from an
/// earlier one where its CLI leaves it out, and `start` its conversation's first reading, so one
/// that began past its threshold isn't reborn again and again. A renewal's conversation also keeps
/// `sent` so `lull_line` applies its growth floor.
pub fn reading(was: Option<&Value>, item: &Value, model: &Value) -> Value {
    let was = was.cloned().unwrap_or_default();
    let used = item["used"].as_u64().unwrap_or(0);
    // Ignore pre-turn zero readings (e.g. an agent's session-open frame) so start stays accurate.
    let first = was["start"].is_null() && used > 0;
    let start = if first { &item["used"] } else { &was["start"] };
    // The first window after a model changed in a turn may be the step's before it: not taken.
    let moved = was["moved"] == true;
    let (window, of) = match item["window"].as_u64().filter(|_| !moved) {
        Some(w) => (w.into(), model.clone()),
        None => (was["window"].clone(), was["of"].clone()),
    };
    let mut c = json!({"used": item["used"], "window": window, "of": of, "start": start,
        "sent": was["sent"]});
    if moved && item["window"].is_null() {
        c["moved"] = true.into();
    }
    c
}

/// Whether the conversation has passed its threshold, having begun below it.
pub fn full(spec: &Spec, f: &Fold) -> bool {
    let Some(c) = &f.context else {
        return false;
    };
    c["used"].as_u64().is_some_and(|u| u >= line(spec, f)) && !began_past(spec, f)
}

/// A conversation Brigadier itself started with a hand-off (`sent` recorded) that already began
/// at or past its line: starting over again can't make it smaller [D88], so it isn't renewed in a
/// loop; its CLI's own compaction at the ceiling is the net. Native forks, imported chats, and
/// resumed conversations have no `sent` and still renew once.
fn began_past(spec: &Spec, f: &Fold) -> bool {
    f.context
        .as_ref()
        .filter(|c| c["sent"].is_u64())
        .and_then(|c| c["start"].as_u64())
        .is_some_and(|s| s >= line(spec, f))
}

/// Whether it can go on after `last`: not at a usage limit, a sign-in or a refused resume, nor past
/// a window that refused it, the loop guard's stop or the user's Stop or Pause or a lead's stop
/// [C76].
fn runs(f: &Fold, last: &Value) -> bool {
    let blocked = f.limit.is_some() || f.sign_in.is_some() || f.refused.is_some();
    let window = last["outcome"] == "failed" && last["why"] == "context";
    // A turn the user stopped or paused, or a lead stopped, stays as they left it, a pick waiting
    // or not [D95].
    let left = matches!(last["reason"].as_str(), Some("user" | "pause" | "lead"));
    !blocked && !window && !left && last["reason"] != "stall"
}

/// The id of Brigadier's ask that turn `id` hands over to the agent picked while it ran: in the
/// log, it says the turn was asked, once and past a restart.
pub fn ask_id(id: &str) -> String {
    format!("{ASK}{id}")
}
pub(crate) const ASK: &str = "hand-";

/// Whether turn `id` was asked to hand over, or is one its CLI started from that ask.
fn asked(f: &Fold, id: &Value) -> bool {
    let id = id.as_str().filter(|id| !id.is_empty());
    id.is_some_and(|id| id.starts_with(ASK) || f.cids.contains_key(&ask_id(id)))
}

/// Whether the last turn ended as asked, for the agent picked, and nothing carried it on yet:
/// never past the user's Stop, nor at a limit. One that never read the ask ended on its own.
pub fn handed(f: &Fold) -> bool {
    let last = f.last.as_ref().filter(|_| f.turn.is_none());
    last.is_some_and(|l| {
        let ids = [&l["id"], &l["of"]];
        let carried = |id: &&Value| id.as_str().is_some_and(|id| f.carried.contains_key(id));
        let unread = |id: &Value| id.as_str().is_some_and(|id| f.unread(&ask_id(id)));
        l["outcome"] == "done"
            && l["left"] != true
            && runs(f, l)
            && ids.iter().any(|id| asked(f, id) && !unread(id))
            && !ids.iter().any(carried)
    })
}

/// How long the agent picked waits for commands the one before it left running: most builds and
/// tests end in it, a server never does.
const LEFT_MS: u64 = 5 * 60_000;

/// Whether the user may still be picking: several picks close together are one switch.
pub fn settling(f: &Fold, due: &str) -> bool {
    let at = f.picked.as_ref().map_or(0, |p| p.at);
    (due == "hand_over" || handed(f)) && now_ms().abs_diff(at) < 5_000
}

/// Why the session needs a rebirth on its own, now: "cut" for a last turn the window refused;
/// "hand_over" for a running turn to be asked to end for the agent or login picked; "switch" once
/// it did, for a running turn a stricter level stops, or the turn cut for that [D17]; "back" for
/// one that handed over to a pick since taken back; "late" for an old summary turn still open;
/// none otherwise: a turn past its threshold finishes, and the next input renews [D7, D10]. A
/// stopped or paused session is left as the user left it.
pub fn due(spec: &Spec, f: &Fold) -> Option<&'static str> {
    if let Some(t) = f.turn.as_ref() {
        // One a version before 0.2.0 left open: nothing reads its summary any more, so it's
        // stopped at once.
        if t.origin == "summary" {
            return Some("late");
        }
        // A safe point: no tool runs, nothing waits on the user, and no turn its CLI queued
        // behind it would be stopped with it. The strip's rows in its agent's own inbox aren't:
        // the stop gives them back to the strip, which hands them in again [D65 Q19, D75 T2].
        let calm = !t.stopping && t.question.is_none() && t.began;
        let calm = calm && t.asks.is_empty() && f.waiting.iter().all(|w| w.inbox);
        // Only a stricter level, picked, held or a night ended, stops it, not waiting for the
        // running tool [D17, D166, C39]. A model, an effort or a wider level goes on live [D17].
        if calm && stricter(spec, f, t) {
            return Some("switch");
        }
        // Another agent or login picked: asked once its subagents are back, as they can't move.
        let of = [&t.id, &t.of].map(|id| json!(id));
        let hands = (f.picked.as_ref()).is_some_and(|p| p.at > 0)
            && !of.iter().any(|id| asked(f, id))
            && f.agents.is_empty()
            && t.origin != "compact"
            && !compacting(f)
            && adapters::get(&t.backend).is_some_and(|a| a.can().steer);
        return (calm && hands).then_some("hand_over");
    }
    // The last turn: the window refused it, Brigadier stopped it for this, or this rebirth's own
    // input provably never reached a CLI; one that may have, isn't sent twice [D54]. The user's
    // Continue carries a stalled one on.
    let last = f.last.as_ref()?;
    if crate::fold::open_card(f) {
        return None;
    }
    // An old summary turn ended, however: the cut or switch it served goes on now; any other
    // renewal waits for the next input.
    if let Some(r) = f.renewing.as_ref().filter(|r| r["turn"] == last["id"]) {
        return ["cut", "switch"].into_iter().find(|w| r["why"] == *w);
    }
    // A switch's stop the turn beat by ending on its own is none [D108].
    let stopped = f.cut.as_deref() == last["id"].as_str() && last["outcome"] != "done";
    if stopped && f.switched {
        return Some("switch");
    }
    // It said where it stands: the one picked goes on, once what it left running ended. Commands
    // still running past `LEFT_MS` are stopped by the switch; subagents are always waited for.
    if handed(f) {
        let ended = last["ts"].as_u64().unwrap_or(0);
        let waited = f.agents.is_empty() && now_ms().saturating_sub(ended) >= LEFT_MS;
        return match f.picked.is_some() {
            true => (waited || !busy(f) && !jobs(spec, f)).then_some("switch"),
            false => Some("back"),
        };
    }
    let refused = last["outcome"] == "failed" && last["why"] == "context" && again_last(f, last);
    let lost = last["switch"]["why"] == "cut" && last["never_ran"] == true;
    let going = f.go_on.is_some() && f.go_on.as_deref() == last["id"].as_str();
    (refused || lost || going).then_some("cut")
}

/// Subagents or background tasks its live CLI still runs: a renewal's new child would stop them
/// and lose the wake their end brings, so it waits for them [D10].
fn busy(f: &Fold) -> bool {
    f.child.as_ref().is_some_and(|c| !c.exited) && (f.pending.wakes() || !f.agents.is_empty())
}

/// Commands its turns left running that a new child would stop with the old one: under it, or in a
/// group its host ends. Its CLI may never have listed them, so `busy` can't see them. What
/// `brigadier preview` runs is in neither and goes on past a renewal, so it never holds one up (on
/// Windows it ends too if the old child has to be killed).
fn jobs(spec: &Spec, f: &Fold) -> bool {
    if f.child.as_ref().is_none_or(|c| c.exited) {
        return false;
    }
    let all = brigadier_frames::procs::all();
    let group = |pid: i32| all.iter().find(|p| p.pid == pid).map(|p| p.pgid);
    let ends = |pid: i32| f.groups.iter().any(|g| group(pid) == Some(g.0));
    let live = crate::fold::live(f, crate::fold::Owner::Alive, &spec.dir, &all);
    live.left.iter().any(|j| j.under || ends(j.pid))
}

/// Whether the session's level, its project's trust included, is stricter than the one the
/// running turn was given: the user's pick, an untrusted project and a night's end alike [C16, C39].
fn stricter(spec: &Spec, f: &Fold, t: &crate::fold::Turn) -> bool {
    let rank = |l: Option<&str>| ["ask", "auto", "full"].iter().position(|x| Some(*x) == l);
    let held = crate::projects::held(&crate::data_of(spec), spec);
    // A refused level still stops a running command; it cannot keep its previous Full access.
    let now = crate::adapters::get(&t.backend)
        .map(|a| crate::level(spec, a, held).unwrap_or(Some("ask")));
    // An unconfirmed retune's wider level counts too: the child may run with it.
    let given = |k: &str| rank(f.given.as_ref().and_then(|g| g[k].as_str()));
    let given = given("level").max(given("tried"));
    !t.unchecked && rank(now.flatten()).zip(given).is_some_and(|(o, g)| o < g)
}

/// The fresh conversations in a row, this turn's the last, that a cut began and that did nothing
/// new: no edit, nor a tool call or to-do list not made since the last message, nor a reply [D144].
/// The user's Continue starts it over.
fn empty(f: &Fold, id: &str, switch: &Value, moved: bool) -> u64 {
    let n = switch["empty"].as_u64().unwrap_or(0);
    let going = f.go_on.as_deref() == Some(id);
    if switch["why"] == "cut" && !moved && !going {
        n + 1
    } else {
        0
    }
}

/// Whether this turn may be cut for a rebirth: it isn't the second empty fresh conversation in a
/// row, which would only fill its context again [D144].
pub fn again(f: &Fold, id: &str, switch: &Value, moved: bool) -> bool {
    empty(f, id, switch, moved) < 2
}

/// The same, of the last turn.
pub fn again_last(f: &Fold, last: &Value) -> bool {
    let id = last["id"].as_str().unwrap_or("");
    again(f, id, &last["switch"], last["moved"] == true)
}

/// The guard stopped the last turn: Continue carries it on [D144].
pub fn stalled(f: &Fold) -> bool {
    let last = f.last.as_ref().filter(|_| f.turn.is_none());
    last.is_some_and(|l| !again_last(f, l))
}

/// Whether the running turn, its window full, goes on in a fresh conversation.
pub fn goes_on(f: &Fold) -> bool {
    f.turn
        .as_ref()
        .is_some_and(|t| again(f, &t.id, &t.switch, t.moved))
}

/// The switch a rebirth's input carries: the same agent, account, model, effort and speed, in a
/// fresh conversation [D88], and the estimate of the first message `sent`.
pub fn record(spec: &Spec, f: &Fold, why: &str, sent: &str) -> Value {
    let b = backend(spec, f);
    let run = as_run(spec, f, b, None);
    // A cut carries the guard's count on; the user's message starts it over. One whose input
    // never ran keeps the count it had.
    let last = (crate::summary::served(f).or(f.last.clone())).unwrap_or_default();
    let (id, moved) = (last["id"].as_str().unwrap_or(""), last["moved"] == true);
    let empty = match last["never_ran"] == true {
        true => last["switch"]["empty"].as_u64().unwrap_or(0),
        false => empty(f, id, &last["switch"], moved),
    };
    let empty = (why == "cut").then_some(empty);
    json!({"why": why, "fresh": true, "auto": true, "empty": empty,
        "sent": crate::handoff::estimate::tokens(sent),
        "to": {"backend": b, "account": f.accounts.get(b).map_or("", String::as_str),
               "model": run.model, "effort": run.effort, "fast": run.fast}})
}
