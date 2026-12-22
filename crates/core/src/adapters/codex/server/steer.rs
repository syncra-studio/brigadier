//! A steer is taken in when Codex's `userMessage` item comes back under its id, not when
//! `turn/steer` answers: an accepted steer waits in Codex's memory, and a Stop before it's read
//! drops it [D6; research/codex-side/delivery]. One a done turn ended without goes again once, as
//! the next turn's first words, so it's never lost and never sent twice; a Stop or a failed turn
//! refuses it back to the strip, as on other agents [D75 T2].

use super::{Pending, State, ask, reply};
use serde_json::{Value, json};

/// Steers the thread's turn under command id `cid`; its reply waits for its `userMessage`.
pub(super) fn send(st: &mut State, cid: String, turn: &str, input: Value) {
    let params = json!({"threadId": st.thread, "expectedTurnId": turn, "input": input, "clientUserMessageId": cid});
    st.steers.push((cid.clone(), input));
    ask(st, "turn/steer", params, Pending::Steer(cid));
}

/// `turn/steer`'s answer. A refusal while its turn runs is the user's to see; one after the turn
/// ended was taken by that end (`ended`), and goes with the next turn.
pub(super) fn answered(st: &mut State, cid: &str, result: Result<Value, String>) {
    if let Err(e) = result
        && let Some(at) = st.steers.iter().position(|(c, _)| c == cid)
    {
        st.steers.remove(at);
        reply(cid, Some(e));
    }
}

/// A `userMessage` item of the thread: the steer it names is in the conversation now, or the
/// steers a start carried, with that start's own message.
pub(super) fn took(st: &mut State, item: &Value) {
    let id = item["clientId"].as_str().unwrap_or("");
    if let Some(at) = st.steers.iter().position(|(c, _)| c == id) {
        st.steers.remove(at);
        reply(id, None);
    }
    if let Some(at) = st.carrying.iter().position(|(c, _)| c == id) {
        for (cid, _) in st.carrying.remove(at).1 {
            reply(&cid, None);
        }
    }
}

/// Before the turn's end is said: what it never took in goes back to the strip when a switch is
/// picked (this thread has no next turn to carry it), the user stopped it, or it failed, so it
/// neither rides silently on the next prompt nor starts turn after failing turn.
pub(super) fn yielded(st: &mut State, status: &Value) {
    if st.steers.is_empty() && st.carrying.is_empty() && st.missed.is_empty() {
        return;
    }
    let dir = std::env::var_os(crate::agent::SESSION);
    let why = match () {
        _ if dir.is_some_and(|d| crate::send::setup::switching(d.as_ref())) => {
            "Codex didn't read it before the switch."
        }
        _ if st.stopped => "Stopped before Codex read it.",
        _ if status != "completed" => "The turn ended before Codex read it.",
        _ => return,
    };
    let carried = std::mem::take(&mut st.carrying);
    let mut left = std::mem::take(&mut st.missed);
    left.extend(carried.into_iter().flat_map(|(_, s)| s));
    left.append(&mut st.steers);
    for (cid, _) in left {
        reply(&cid, Some(why.into()));
    }
}

/// The turn's end is said: what it never took in waits for the next turn, which Brigadier starts
/// now unless the user (or Brigadier) stopped it.
pub(super) fn ended(st: &mut State) {
    let carried = std::mem::take(&mut st.carrying)
        .into_iter()
        .flat_map(|(_, s)| s);
    let left: Vec<_> = carried.chain(std::mem::take(&mut st.steers)).collect();
    st.missed.extend(left);
    if st.missed.is_empty() || st.stopped {
        return;
    }
    let first = st.missed[0].0.clone();
    let mut params = own_turn(st, json!([]));
    params["clientUserMessageId"] = first.into();
    let then = carry(st, &mut params, String::new());
    ask(st, "turn/start", params, then);
}

/// A turn Brigadier starts itself, on the last turn's settings (model, effort, tier, policy, cwd).
pub(super) fn own_turn(st: &State, input: Value) -> Value {
    let mut params = match st.last_turn.is_object() {
        true => st.last_turn.clone(),
        false => json!({}),
    };
    params["threadId"] = st.thread.clone().into();
    params["input"] = input;
    params
}

/// A turn's start takes the steers that missed theirs, ahead of its own words, in order. They're
/// taken in with its `userMessage`; a Stop before that leaves them missed again.
pub(super) fn carry(st: &mut State, params: &mut Value, cid: String) -> Pending {
    if st.missed.is_empty() {
        return Pending::Reply(cid);
    }
    let missed = std::mem::take(&mut st.missed);
    let by = params["clientUserMessageId"]
        .as_str()
        .unwrap_or("")
        .to_string();
    let own = params["input"].as_array().cloned().unwrap_or_default();
    let mut all: Vec<Value> = (missed.iter())
        .flat_map(|(_, i)| i.as_array().cloned().unwrap_or_default())
        .collect();
    all.extend(own);
    params["input"] = all.into();
    st.carrying.push((by.clone(), missed));
    Pending::Start(cid, by)
}

/// The start's answer settles its own message; refused, the steers it carried are refused with it.
pub(super) fn started(st: &mut State, cid: &str, by: &str, result: Result<Value, String>) {
    let error = result.err();
    if let Some(e) = &error
        && let Some(at) = st.carrying.iter().position(|(c, _)| c == by)
    {
        for (c, _) in st.carrying.remove(at).1 {
            reply(&c, Some(e.clone()));
        }
    }
    reply(cid, error);
}
