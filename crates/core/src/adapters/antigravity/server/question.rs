//! Antigravity's own `ask_question` tool: a question card in place of its tool row and the list it
//! prints, its turn held open till the answer, which goes back as a text-only prompt; agy refuses
//! media while a question waits, so an answer's images follow it.

use super::{Pending, State, ask, emit, updates::flush_buffers};
use crate::adapters::guard::steer;
use serde_json::{Value, json};

/// An `ask_question` tool call: wait for agy's native form elicitation, falling back to a card only
/// if the call completes without one (older agy). True when the update was `ask_question`.
pub(super) fn asked(st: &mut State, id: &str, u: &Value) -> bool {
    if u["name"] != "ask_question" && !st.asks.contains(id) {
        return false;
    }
    if let Some(questions) = u["rawInput"]["questions"].as_array()
        && st.asks.insert(id.into())
        && st.elicit.is_none()
    {
        flush_buffers(st);
        st.pending_ask = Some((id.into(), questions.clone()));
    }
    match u["status"].as_str().unwrap_or("") {
        "completed" => {
            if let Some((call_id, questions)) = st.pending_ask.take()
                && call_id == id
                && st.elicit.is_none()
            {
                flush_buffers(st);
                st.asked = true;
                let card = format!("{}-{id}", st.nonce);
                emit(
                    "brigadier.question",
                    json!({"id": card, "questions": questions}),
                );
                st.ask_card = Some(card);
            }
            flush_held(st);
        }
        "failed" | "cancelled" => {
            if st.pending_ask.as_ref().is_some_and(|(c, _)| c == id) {
                st.pending_ask = None;
            }
            flush_held(st);
        }
        _ => {}
    }
    true
}

/// A turn's prompt to agy. With a question waiting, its words go first as the answer, and the rest
/// after them, along with any held for it. `retryable` marks steers and flushed held batches so a
/// transient `-32603` waiter-teardown race can re-hold and resend them instead of failing the turn.
/// False when agy couldn't be written to.
pub(super) fn send(st: &mut State, blocks: Vec<Value>, cid: String, retryable: bool) -> bool {
    let sid = st.session_id.clone();
    let mut prompts = vec![blocks];
    st.ask_card = None;
    let was_asked = std::mem::take(&mut st.asked);
    // Deny reasons go now, with what's held.
    st.held.append(&mut st.notes);
    if !was_asked {
        // What a question held past a Stop goes with the next prompt.
        prompts[0].append(&mut st.held);
    } else {
        let (words, rest): (Vec<Value>, Vec<Value>) = prompts
            .remove(0)
            .into_iter()
            .partition(|b| b["type"] == "text");
        st.held.extend(rest);
        let words = match words.is_empty() {
            true => {
                vec![json!({"type": "text", "text": "My answer is in the images I send next."})]
            }
            false => words,
        };
        prompts = vec![words, std::mem::take(&mut st.held)];
    }
    // Unsent steers go last, with the last prompt: their ids settle as agy reads them, and a
    // retry re-holds only what isn't theirs.
    let (steered, mut steers) = super::steer::take(st);
    let last = prompts.len() - 1;
    let own = prompts[last].len();
    prompts[last].extend(steered);
    let (mut cid, mut sent) = (Some(cid), true);
    for (idx, prompt) in prompts.into_iter().enumerate() {
        if prompt.is_empty() {
            continue;
        }
        st.prompts += 1;
        let cid = cid.take().unwrap_or_default();
        let keep = if idx == last { own } else { prompt.len() };
        let retry = (retryable || (was_asked && idx > 0)).then(|| prompt[..keep].to_vec());
        let steers = if idx == last {
            std::mem::take(&mut steers)
        } else {
            vec![]
        };
        let params = json!({"sessionId": sid, "prompt": prompt});
        let turn = st.turn;
        let id = ask(
            st,
            "session/prompt",
            params,
            Pending::Prompt {
                cid,
                compact: false,
                turn,
                retry,
                steers,
            },
        );
        // A failed write is answered at once, so its waiter is already gone.
        sent &= st.pending.contains_key(&id);
    }
    sent
}

/// A steer while a question, permission or answered waiter is clearing holds till agy resumes:
/// agy would take it for the answer, or reject it with `-32603` while the waiter tears down.
pub(super) fn held(st: &mut State, blocks: &Value) -> bool {
    let hold = holds(st);
    if hold {
        st.held
            .extend(blocks.as_array().into_iter().flatten().cloned());
    }
    hold
}

pub(super) fn holds(st: &State) -> bool {
    st.asked
        || st.pending_ask.is_some()
        || st.elicit.is_some()
        || !st.awaiting.is_empty()
        || st.flush_held
}

/// Sends held blocks (answer images, steers, deny reasons) once agy has moved past its waiter.
pub(super) fn flush_held(st: &mut State) {
    if !st.flush_held
        || st.stopped
        || !st.in_turn
        || st.asked
        || st.pending_ask.is_some()
        || st.elicit.is_some()
        || !st.awaiting.is_empty()
    {
        return;
    }
    st.flush_held = false;
    if !st.held.is_empty() || !st.notes.is_empty() || super::steer::unsent(st) {
        send(st, vec![], String::new(), true);
    }
}

/// A command as it starts: the hint for one a `brigadier` command covers, as every other agent's
/// shell hook gives it. It waits for the call's end, as a prompt before that could be taken for the
/// answer to its permission request.
pub(super) fn hint(st: &mut State, id: &str, raw: &Value) {
    let cmd = raw["CommandLine"].as_str().or(raw["command"].as_str());
    if st.summary || st.sealed || st.hints.contains_key(id) {
        return;
    }
    let data = st.session_dir.parent().and_then(|p| p.parent());
    let sims = || data.is_none_or(crate::mods::simulators_on);
    if let Some(h) = (cmd.and_then(steer::hint)).filter(|h| !steer::is_sim(h) || sims()) {
        st.hints.insert(id.into(), h);
    }
}

/// The call ended: its hint goes now, before agy's next step. Past the turn, it waits for one.
pub(super) fn hint_ended(st: &mut State, id: &str) {
    if st.in_turn
        && let Some(h) = st.hints.remove(id)
    {
        queue_hint(st, h);
        flush_held(st);
    }
}

/// agy's next step began with calls still running (a server in the background): their hints go now.
pub(super) fn hint_running(st: &mut State) {
    if !st.step_open {
        for (_, h) in std::mem::take(&mut st.hints) {
            queue_hint(st, h);
        }
    }
}

fn queue_hint(st: &mut State, hint: String) {
    if !hint.is_empty() {
        st.notes.push(json!({"type": "text", "text": hint}));
        st.flush_held = true;
    }
}
