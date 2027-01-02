//! Carrying a cut turn on by itself: after a passing failure [D339] or a death nobody chose [D58].

use super::super::Fold;
use crate::adapters;
use crate::fold::Turn;
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};

/// How many times Brigadier resumes a turn the network cut, by itself, before Try again [D339].
pub const RECONNECTS: u64 = 3;

/// How long after it was sent an unproven message still goes again by itself; an older one waits
/// for the user, so an update or a long-shut Mac wakes no old chat (proposed).
const FRESH_MS: u64 = 24 * 60 * 60 * 1000;

/// The resume due for a last turn a passing failure ended (no connection, busy servers, a timeout)
/// [D339], or a death nobody chose cut after its input was taken [D58]: its command id, one per
/// try, so a repeat or a racing pass finds it logged; which try; the turn it carries on. `now`:
/// the user's Try again, past the tries or a Stop. A message a crash left unproven is due too, once.
pub fn reconnect(fold: &Fold, now: bool) -> Option<Value> {
    if let Some(t) = fold.turn.as_ref().filter(|t| t.died) {
        return unread(t);
    }
    let last = fold.last.as_ref().filter(|_| fold.turn.is_none())?;
    // A summary turn's failure isn't carried on: its renewal goes ahead without it [rev 3 §4].
    // Another agent or login picked by the user halts automatic reconnect on the old one.
    if last["origin"] == "summary" || (!now && (last["halted"] == true || fold.picked.is_some())) {
        return None;
    }
    let backend = last["backend"].as_str().unwrap_or("");
    let died = last["outcome"] == "interrupted"
        && unchosen(&last["reason"])
        && fold.resume.contains_key(backend);
    let has_prompt = last["origin"] == "user"
        || last["origin"]
            .as_str()
            .is_some_and(|o| o.starts_with("peer:"))
        || last["parts"]["parts"].is_array();
    let passing = last["outcome"] == "failed"
        && last["why"].as_str().is_some_and(adapters::temporary)
        && (fold.resume.contains_key(backend) || has_prompt);
    if !died && !passing {
        return stranded(fold, last);
    }
    let cid = last["cid"].as_str().or(last["id"].as_str())?;
    due(cid, &last["id"], backend, died, now)
}

/// The carry-on due for a delivered turn whose host died with no signal it logged (a crash, an
/// unsent KILL): the same due its new host's start leaves once it ends that turn [D58].
pub fn host_died(fold: &Fold) -> Option<Value> {
    let t = fold.turn.as_ref()?;
    if t.delivered.is_none() {
        let died = t.died || !t.orphaned && !t.stopping && fold.signal.is_null();
        return died.then(|| unread(t))?;
    }
    let t = Some(t).filter(|t| {
        t.origin != "summary" && fold.signal.is_null() && fold.resume.contains_key(&t.backend)
    })?;
    due(
        t.cid.as_deref().unwrap_or(&t.id),
        &t.id.as_str().into(),
        &t.backend,
        true,
        false,
    )
}

/// The resend due for a message no agent confirmed before a crash: once, as its resend's own id
/// (`.r<ms>`) and every one after it says it went again. A rebirth's own input goes with that.
fn unread(t: &Turn) -> Option<Value> {
    let cid = t.cid.as_deref()?;
    let resent = |part: &str| {
        part.strip_prefix('r')
            .is_some_and(|n| n.parse::<u64>().is_ok())
    };
    let own = matches!(t.origin.as_str(), "summary" | "compact")
        || t.switch["why"] == "cut"
        || t.switch["quiet"] == true;
    // One that carries steers given back is their one resend already.
    let went = cid.split('.').skip(1).any(resent) || t.parts["back"].is_array();
    let due = t.delivered.is_none() && !own && !went;
    (due && now_ms().saturating_sub(t.ts) < FRESH_MS).then(|| again(&t.id, cid, &t.backend))
}

/// The resend due for steers whose agent ended before it confirmed them, their turn over: a turn
/// cut off carries its own on, and after a Stop the user's Resume does [D66].
fn stranded(fold: &Fold, last: &Value) -> Option<Value> {
    let gone = |i: &Value| {
        let child = fold.child.as_ref().filter(|c| !c.exited);
        i["steer"] == true
            && child.is_none_or(|c| !i["child"].is_null() && i["child"] != c.start_us)
            && now_ms().saturating_sub(i["ts"].as_u64().unwrap_or(0)) < FRESH_MS
    };
    let over = matches!(last["outcome"].as_str(), Some("done" | "failed"));
    let (cid, input) = (fold.acking.iter()).find(|(_, i)| over && gone(i))?;
    let backend = input["backend"].as_str().unwrap_or("");
    Some(again(last["id"].as_str().unwrap_or(""), cid, backend))
}

fn again(turn: &str, cid: &str, backend: &str) -> Value {
    json!({"attempt": 1, "max": 1, "turn": turn, "of": cid, "backend": backend, "died": true, "unread": true})
}

fn due(cid: &str, turn: &Value, backend: &str, died: bool, now: bool) -> Option<Value> {
    let (root, n) = match cid.rsplit_once(".n").map(|(r, n)| (r, n.parse::<u64>())) {
        Some((root, Ok(n))) => (root, n),
        _ => (cid, 0),
    };
    (now || n < RECONNECTS).then(|| {
        json!({"cid": format!("{root}.n{}", n + 1), "attempt": n + 1, "max": RECONNECTS,
               "turn": turn, "of": cid, "backend": backend, "died": died})
    })
}

/// Whether a turn's agent or host died of what nobody chose [D58]: a crash (a non-zero exit, a
/// signal other than HUP, INT, QUIT or TERM, so a KILL with no sender too), or a host gone with no
/// signal it logged. HUP, INT, QUIT and TERM, or a shell's 128+ exit for them, are someone's stop.
pub fn unchosen(reason: &Value) -> bool {
    const STOPS: [i64; 4] = [1, 2, 3, 15];
    if reason["owner_restarted"] == true {
        return reason["signal"].is_null();
    }
    let exit = &reason["child_exited"];
    match (exit["signal"].as_i64(), exit["code"].as_i64()) {
        (Some(s), _) => !STOPS.contains(&s),
        (None, Some(c)) => c != 0 && !STOPS.iter().any(|s| c == 128 + s),
        _ => false,
    }
}

/// The last turn ended on the user's Stop and nothing ran since, background jobs or not: Resume
/// carries it on [D373, D2004]. Not a summary turn: its Stop ended its renewal too [D95, D102].
pub fn resumable(fold: &Fold, state: &str) -> bool {
    matches!(state, "stopped" | "idle_jobs")
        && fold.turn.is_none()
        && (fold.last.as_ref()).is_some_and(|l| {
            l["outcome"] == "stopped" && l["reason"] != "handoff" && l["origin"] != "summary"
        })
}
