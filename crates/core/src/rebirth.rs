//! Rebirth [D88, D108, D113; repo-merge D86, D88]: once a conversation's context passes
//! its threshold Brigadier carries the session on in a fresh conversation of the same agent,
//! account, model and effort, started from the hand-off. A running turn is never cut for it: one
//! that ended past it rebirths right after, a message queued meanwhile its first input, and one
//! whose window refused it at once ("cut") [D7, D10]. Past a ceiling a bit above the line, the CLI's own compaction catches one
//! turn that keeps growing [D31]. With summaries on, the old conversation first writes one in a
//! tool-free turn, right after the turn ends, which the renewal carries [repo-merge D92; rev 3 §2.2].

use crate::fold::Fold;
use crate::{Spec, adapters, as_run};
use serde_json::{Value, json};

/// Whether agents get their CLI's to-do tool, whose list the hand-off carries [D104, D116];
/// `BRIGADIER_NO_TODO` turns it off for the drill's comparison.
pub fn todo() -> bool {
    std::env::var_os("BRIGADIER_NO_TODO").is_none()
}

/// A model's window and the price cliff its adapter declares, each where known: the lines' inputs.
pub type Fit = (Option<u64>, Option<u64>);

/// A window this large holds a heavy turn longer before renewing pays (bench/quota ceiling sweep).
const LARGE: u64 = 500_000;

/// The line a conversation is compacted or reborn at, after a turn ends: 120k tokens (or 60% of a
/// smaller window), 160k on a large one, for skeleton renewal; 200k / 70% for the legacy note;
/// never past 85% of a price cliff. `BRIGADIER_REBIRTH_AT` overrides it for drills.
pub fn threshold((window, cliff): Fit) -> u64 {
    let at = std::env::var("BRIGADIER_REBIRTH_AT").ok();
    if let Some(at) = at.and_then(|v| v.parse().ok()) {
        return at;
    }
    let t = match window {
        _ if !crate::handoff::skeleton::on() => {
            window.map_or(200_000, |w| (w / 10 * 7).min(200_000))
        }
        Some(LARGE..) => 160_000,
        w => w.map_or(120_000, |w| (w / 10 * 6).min(120_000)),
    };
    cliff.map_or(t, |c| t.min(c * 85 / 100))
}

/// The ceiling each CLI's own compaction waits for on a model of unknown price cliff.
pub fn ceiling(window: Option<u64>) -> u64 {
    ceiling_at((window, None))
}

/// The ceiling each CLI's own compaction waits for, the safety net for one turn that keeps growing
/// past the line: the line plus 45k (never above 85% of a smaller window) for skeleton renewal, or
/// 1.2 × line (never above 90%) for legacy mode; always under 95% of a price cliff.
pub fn ceiling_at(fit: Fit) -> u64 {
    let (t, (window, cliff)) = (threshold(fit), fit);
    let (c, most) = match crate::handoff::skeleton::on() {
        true => ((t + 45_000).max(t / 5 * 6), window.map(|w| w / 20 * 17)),
        false => (t / 5 * 6, window.map(|w| w / 10 * 9)),
    };
    let caps = most.into_iter().chain(cliff.map(|c| c / 20 * 19));
    caps.fold(c, u64::min)
}

/// The ceiling a launch of `spec` on `b` gets, by its model's (or the list's default's) window and cliff.
pub fn net(spec: &Spec, b: &str) -> u64 {
    let model = adapters::get(b).and_then(|a| a.runs(spec));
    let row = listed(spec, b, model.as_deref()).unwrap_or_default();
    let m = model.as_deref().or(row["id"].as_str()).unwrap_or_default();
    ceiling_at((row["window"].as_u64(), adapters::cliff(b, m)))
}

/// Idle time before opportunistic cache-expiry renewal: 55 minutes, matching the ~1h cache TTL;
/// `BRIGADIER_IDLE_RENEW_MS` sets it.
fn idle_renew_ms() -> u64 {
    let set = std::env::var("BRIGADIER_IDLE_RENEW_MS").ok();
    set.and_then(|v| v.parse().ok()).unwrap_or(55 * 60_000)
}

/// Base lull ceiling when skeleton lull renewal is active, else None: 85k (or 45% of a smaller
/// window), 120k on a large one, never past 65% of a price cliff.
fn lull_base((w, cliff): Fit) -> Option<u64> {
    if !crate::handoff::skeleton::on() {
        return None;
    }
    if let Ok(v) = std::env::var("BRIGADIER_LULL_AT")
        && let Ok(at) = v.parse()
    {
        return (at > 0).then_some(at);
    }
    if std::env::var_os("BRIGADIER_REBIRTH_AT").is_some() {
        return None;
    }
    let base = match w {
        Some(LARGE..) => 120_000,
        w => w.map_or(85_000, |w| (w * 45 / 100).min(85_000)),
    };
    Some(cliff.map_or(base, |c| base.min(c * 65 / 100)))
}

/// Soft ceiling for lull renewal, raised after a renewal to keep headroom up to the hard line: the
/// least it grows first, so CLI overhead or a fuller packet never renews again and again, is 60k,
/// 80k on a large window, 35% of a price cliff.
fn lull_line(spec: &Spec, f: &Fold) -> Option<u64> {
    let fit = fit_to(spec, f, backend(spec, f), None);
    let c = f.context.clone().unwrap_or_default();
    let base = lull_base(fit)?;
    let grow = if fit.0 >= Some(LARGE) { 80_000 } else { 60_000 };
    let grow = fit.1.map_or(grow, |c| grow.min(c * 35 / 100));
    let floor = c["sent"]
        .as_u64()
        .and_then(|_| c["start"].as_u64())
        .filter(|&s| s > 0)
        .map_or(base, |s| s.saturating_add(grow).min(threshold(fit)));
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

/// True when the session has sat idle long enough for prompt cache expiry (`>= 55 min` default)
/// with context already at or above the idle renewal floor (60k default, or 35% of smaller window).
fn idle_expired(spec: &Spec, f: &Fold) -> bool {
    if !crate::handoff::skeleton::on()
        || began_past(spec, f)
        || compacting(f)
        || busy(f)
        || crate::fold::open_card(f)
    {
        return false;
    }
    let (ms, floor) = (idle_renew_ms(), (line(spec, f) * 52 / 100).min(60_000));
    let used = f.context.as_ref().and_then(|c| c["used"].as_u64());
    let last_ts = f.last.as_ref().and_then(|l| l["ts"].as_u64()).unwrap_or(0);
    let idle = brigadier_frames::log::now_ms().saturating_sub(last_ts);
    ms > 0 && used.is_some_and(|u| u >= floor) && last_ts > 0 && idle >= ms
}

/// Compactions a conversation has before its rebirth, as its agent's adapter says [D11, D31,
/// D132]; `BRIGADIER_COMPACTIONS` sets it for the drill.
pub fn compactions(backend: &str) -> u64 {
    let set = std::env::var("BRIGADIER_COMPACTIONS").ok();
    let own = || crate::adapters::get(backend).map_or(3, |a| a.compactions());
    set.and_then(|v| v.parse().ok()).unwrap_or_else(own)
}

/// Below this a CLI may refuse to compact (Claude's `too_few_groups`): renewed instead (proposed).
const FLOOR: u64 = 50_000;
/// An ask whose compaction never started by then renews instead (proposed) [D31].
const SLOW_MS: u64 = 120_000;

/// The next step of the cycle for a conversation between turns [D11, D31]: none while a compaction
/// is asked or runs, or below the line; "rebirth" once one failed, never started, or left over 40%
/// of the line (proposed), or past the line with its compactions spent, or with one more than
/// them; else "compact".
pub fn step(spec: &Spec, f: &Fold) -> Option<&'static str> {
    let (c, most) = (&f.cycle, compactions(backend(spec, f)));
    if compacting(f) || began_past(spec, f) || crate::fold::open_card(f) {
        return None;
    }
    let little = c.after.is_some_and(|a| a * 10 > line(spec, f) * 4);
    // One past the cycle's, its CLI's own (in a summary turn too), leaves it spent: below the line
    // or not, the rebirth goes on [D31]. In skeleton mode (most == 0), one emergency mid-turn CLI
    // compaction that left under 40% of the line goes on, its cache kept; a second renews, so
    // lossy compactions never stack.
    let spent = c.done > most && !(most == 0 && c.done == 1 && c.after.is_some());
    if c.early.is_some() || c.asked.is_some() || little || spent {
        return Some("rebirth");
    }
    if !full(spec, f) {
        return None;
    }
    let used = f.context.as_ref().and_then(|c| c["used"].as_u64());
    let compact = c.done < most && used.is_some_and(|u| u >= FLOOR);
    Some(if compact { "compact" } else { "rebirth" })
}

/// Whether its CLI compacts: one started, or asked for under 2 minutes ago; what's queued waits.
pub fn compacting(f: &Fold) -> bool {
    let asked = (f.cycle.asked).map(|t| brigadier_frames::log::now_ms().saturating_sub(t));
    f.cycle.running || asked.is_some_and(|ms| ms < SLOW_MS)
}

/// Whether the conversation goes on in a fresh one now: past its line, early after compaction,
/// at a lull past the soft ceiling, or idle past the floor; never while `busy` [D10].
pub fn renews(spec: &Spec, f: &Fold) -> bool {
    let used = f.context.as_ref().and_then(|c| c["used"].as_u64());
    let lull = || {
        !compacting(f)
            && !began_past(spec, f)
            && lull_line(spec, f).zip(used).is_some_and(|(l, u)| u >= l)
            && at_lull(spec, f)
    };
    !busy(f) && (step(spec, f) == Some("rebirth") || idle_expired(spec, f) || lull())
}

/// Whether its CLI's own record of the conversation is gone, so a resume would go on empty,
/// forgetting it all: it renews from the hand-off instead, as a rebirth does (D87, D119).
/// `to`: the agent launched, else the session's.
pub fn lost(spec: &Spec, f: &Fold, to: Option<&str>) -> bool {
    let b = to.unwrap_or(backend(spec, f));
    (f.resume.get(b).zip(adapters::get(b)))
        .is_some_and(|(r, a)| a.lost(&as_run(spec, f, b, None), r))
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

/// The window `model` has in `b`'s list, as Brigadier last checked this folder's.
pub fn window(spec: &Spec, b: &str, model: &str) -> Option<u64> {
    listed(spec, b, Some(model))?["window"].as_u64()
}
/// `model`'s row (the default's where None) in the check this folder reads, as the pickers do (checked.rs) [C27].
fn listed(spec: &Spec, b: &str, model: Option<&str>) -> Option<Value> {
    let check = crate::checked::kept(&crate::data_of(spec), b, std::path::Path::new(&spec.cwd))?;
    let pick = |m: &&Value| model.map_or(m["default"] == true, |x| m["id"] == x);
    check["models"].as_array()?.iter().find(pick).cloned()
}

/// The agent its next turn goes to: the one picked, while no turn runs; else the session's [D90].
pub fn next<'a>(spec: &'a Spec, f: &'a Fold) -> &'a str {
    match f.picked.as_ref().filter(|_| f.turn.is_none()) {
        Some(p) => &p.backend,
        None => backend(spec, f),
    }
}

/// The backend the session runs on now.
pub fn backend<'a>(spec: &'a Spec, f: &'a Fold) -> &'a str {
    match f.backend.as_str() {
        "" => &spec.backend,
        b => b,
    }
}

/// A context reading, `{used, window, start}`: the window kept from an earlier one where its CLI
/// leaves it out, and `start` its conversation's first reading, so one that began past its
/// threshold isn't reborn again and again. A renewal's conversation also keeps what Brigadier sent
/// it, whether it's a redo, and its `overhead`: what its CLI added by itself [§2.6].
pub fn reading(was: Option<&Value>, item: &Value) -> Value {
    let was = was.cloned().unwrap_or_default();
    let used = item["used"].as_u64().unwrap_or(0);
    // Ignore pre-turn zero readings (e.g. an agent's session-open frame) so start & overhead stay accurate.
    let first = was["start"].is_null() && used > 0;
    let start = if first { &item["used"] } else { &was["start"] };
    let window = item["window"]
        .as_u64()
        .map_or(was["window"].clone(), Value::from);
    let mut c = json!({"used": item["used"], "window": window, "start": start,
        "sent": was["sent"], "redo": was["redo"], "overhead": was["overhead"]});
    if let Some(sent) = was["sent"].as_u64().filter(|_| first) {
        c["overhead"] = (used.saturating_sub(sent)).into();
    }
    c
}

/// The renewal line of the conversation's window, as the fold last read it.
pub fn line(spec: &Spec, f: &Fold) -> u64 {
    threshold(fit_to(spec, f, backend(spec, f), None))
}

/// The window and price cliff a fresh conversation on `to` runs under, on `model` where one was
/// picked: the window as the fold last read it on the same model, else its list's.
fn fit_to(spec: &Spec, f: &Fold, to: &str, model: Option<&str>) -> Fit {
    let runs = as_run(spec, f, to, None).model;
    let same = to == backend(spec, f) && model.is_none_or(|m| runs.as_deref() == Some(m));
    let read = (f.context.as_ref()).and_then(|c| c["window"].as_u64().filter(|_| same));
    let model = model.map(String::from).or(runs);
    let w = read.or_else(|| window(spec, to, model.as_deref()?));
    (w, model.and_then(|m| adapters::cliff(to, &m)))
}

/// The renewal line a fresh conversation on `to` starts under, on `model` where one was picked.
pub fn line_to(spec: &Spec, f: &Fold, to: &str, model: Option<&str>) -> u64 {
    threshold(fit_to(spec, f, to, model))
}

/// The line a fresh hand-off packet is sized against on `to`: the destination's base lull line
/// when lull renewal is active (so a packet never starts past its own lull line), else `line_to`.
pub fn room_line(spec: &Spec, f: &Fold, to: &str, model: Option<&str>) -> u64 {
    let fit = fit_to(spec, f, to, model);
    let hard = threshold(fit);
    lull_base(fit).map_or(hard, |l| l.min(hard))
}

/// Whether the conversation has passed its threshold, having begun below it.
pub fn full(spec: &Spec, f: &Fold) -> bool {
    let Some(c) = &f.context else {
        return false;
    };
    c["used"].as_u64().is_some_and(|u| u >= line(spec, f)) && !began_past(spec, f)
}

/// A redo that began past its line again: starting over can't make it smaller [D88], so it's
/// neither renewed nor compacted by Brigadier, however its cycle went; its CLI's own compaction
/// at the ceiling is the net. One that began past it gets one redo, with the overhead it measured [§2.6].
fn began_past(spec: &Spec, f: &Fold) -> bool {
    let c = f.context.as_ref();
    c.is_some_and(|c| c["redo"] == true && c["start"].as_u64().is_some_and(|s| s >= line(spec, f)))
}

/// Why the session needs a rebirth on its own, now: "cut" for a last turn the window refused;
/// "compact" for one ended done past its threshold with compactions left in its cycle [D11, D31];
/// "renew" for one ended done past its threshold, its cycle's compactions spent or one failed
/// [D10, D31]; "switch" for a running turn a stricter level stops, or the turn cut for that
/// [D17]; none otherwise: a running turn past its threshold finishes, and rebirths after [D7, D10];
/// another agent or login picked waits for the next input [session-design-research D99]. A
/// stopped or paused session is left as the user left it.
pub fn due(spec: &Spec, f: &Fold) -> Option<&'static str> {
    if let Some(t) = f.turn.as_ref() {
        // A summary turn is never cut: its own minutes bound it, then it's "late" [rev 3 §2.2]. A
        // tool it called got past the veto, open or done since the last look, or one that asks
        // (a question, an approval) and has no step of its own: it's stopped at once, as a
        // second line [§4].
        if t.origin == "summary" {
            let ran = brigadier_frames::log::now_ms().saturating_sub(t.ts);
            let tool = t.first_tool > 0 || t.asked_at > 0;
            let late = ran > crate::summary::LIMIT.as_millis() as u64 || tool;
            return late.then_some("late");
        }
        // A safe point: no tool runs, nothing waits on the user, and no turn its CLI queued
        // behind it would be stopped with it. The strip's rows in its agent's own inbox aren't:
        // the stop gives them back to the strip, which hands them in again [D65 Q19, D75 T2].
        let calm = !t.stopping && t.question.is_none() && t.began;
        let calm = calm && t.asks.is_empty() && f.waiting.iter().all(|w| w.inbox);
        // Only a stricter level, picked, held or a night ended, stops it, not waiting for the
        // running tool [D17, D166, C39]. A model, an effort or a wider level goes on live [D17];
        // another agent or login picked waits for the next input [session-design-research D99].
        return (calm && stricter(spec, f, t)).then_some("switch");
    }
    // The last turn: the window refused it, Brigadier stopped it for this, or this rebirth's own
    // input provably never reached a CLI; one that may have, isn't sent twice [D54]. The user's
    // Continue carries a stalled one on.
    let last = f.last.as_ref()?;
    if crate::fold::open_card(f) {
        return None;
    }
    // Its summary turn ended, however: a cut renews at once, said before it or while it ran, and
    // so does a turn ended done past its line or with an agent picked while it ran [D10, D98]; an
    // agent picked between turns at the next message.
    if let Some(r) = f.renewing.as_ref().filter(|r| r["turn"] == last["id"]) {
        let why = ["cut", "switch"].into_iter().find(|w| r["why"] == *w);
        // Judged by the turn it served, so a failed summary doesn't strand the pick; not one the
        // user stopped or paused.
        // Not one with an agent or login picked: that one waits for the next input
        // [D90; session-design-research D99].
        let due = f.picked.is_none() && renews(spec, f);
        let renew = (r["why"] == "rebirth" && due && !busy(f)).then_some("renew");
        return why.or(renew);
    }
    // A switch's stop the turn beat by ending on its own is none [D108].
    let stopped = f.cut.as_deref() == last["id"].as_str() && last["outcome"] != "done";
    if stopped && f.switched {
        return Some("switch");
    }
    // Past its line with compactions left in the cycle, its CLI compacts instead, while the user
    // reads; its child stays, so what it still runs goes on [D11, D31].
    if last["outcome"] == "done"
        && f.picked.is_none()
        && last["origin"] != "summary"
        && crate::summary::runs(f, last)
        && step(spec, f) == Some("compact")
    {
        return Some("compact");
    }
    // A turn ended done past its line writes its summary at once while the user reads; not one
    // a summary turn was, nor one whose renewal the user stopped [D92]. Another agent or login
    // picked starts no turn: the next input goes to it, with its hand-off [session-design-research D99].
    // A turn its compaction failed in renews all the same, Brigadier's `/compact` or the CLI's
    // own (Codex's is an agent turn) [D31].
    let compact = last["origin"] == "compact" || f.cycle.early.is_some();
    let done = last["outcome"] == "done" || compact && last["outcome"] == "failed";
    if done
        && f.picked.is_none()
        && renews(spec, f)
        && !busy(f)
        && last["origin"] != "summary"
        && crate::summary::runs(f, last)
        && crate::summary::applies(spec, f)
    {
        return Some("summary");
    }
    // With no summary, legacy mode renews at once while the user reads; skeleton renewal waits for
    // the next real input so no extra acknowledgement turn is spent.
    if done
        && !crate::handoff::skeleton::on()
        && f.picked.is_none()
        && renews(spec, f)
        && !busy(f)
        && last["origin"] != "summary"
        && crate::summary::runs(f, last)
    {
        return Some("renew");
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
/// fresh conversation [D88]; the estimate of the first message `sent`, and `redo` when the one it
/// ends began past its line [§2.6].
pub fn record(spec: &Spec, f: &Fold, why: &str, sent: &str) -> Value {
    let c = f.context.clone().unwrap_or_default();
    let redo = c["start"].as_u64().is_some_and(|s| s >= line(spec, f));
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
    // Routine skeleton renewals run invisibly on the next input; only cuts/legacy show a divider.
    let silent = why == "rebirth" && crate::handoff::skeleton::on();
    json!({"why": why, "fresh": true, "auto": true, "silent": silent, "empty": empty,
        "sent": crate::handoff::estimate::tokens(sent), "redo": redo,
        "to": {"backend": b, "account": f.accounts.get(b).map_or("", String::as_str),
               "model": run.model, "effort": run.effort, "fast": run.fast}})
}
