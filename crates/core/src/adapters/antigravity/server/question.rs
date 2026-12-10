//! Antigravity's own `ask_question` tool: a question card in place of its tool row and the list it
//! prints, its turn held open till the answer, which goes back as a text-only prompt; agy refuses
//! media while a question waits, so an answer's images follow it.

use super::{Pending, State, ask, emit, updates::flush_buffers};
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
        }
        "failed" | "cancelled" if st.pending_ask.as_ref().is_some_and(|(c, _)| c == id) => {
            st.pending_ask = None;
        }
        _ => {}
    }
    true
}

/// A turn's prompt to agy. With a question waiting, its words go first as the answer, and the rest
/// after them, along with any held for it. False when agy couldn't be written to.
pub(super) fn send(st: &mut State, blocks: Vec<Value>, cid: String) -> bool {
    let sid = st.session_id.clone();
    let mut prompts = vec![blocks];
    st.ask_card = None;
    if !std::mem::take(&mut st.asked) {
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
    let (mut cid, mut sent) = (Some(cid), true);
    for prompt in prompts.into_iter().filter(|p| !p.is_empty()) {
        st.prompts += 1;
        let cid = cid.take().unwrap_or_default();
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
            },
        );
        // A failed write is answered at once, so its waiter is already gone.
        sent &= st.pending.contains_key(&id);
    }
    sent
}

/// A steer while a question or form waits holds till the answer: agy would take it for the
/// answer, or refuse its media.
pub(super) fn held(st: &mut State, blocks: &Value) -> bool {
    let hold = st.asked || st.elicit.is_some();
    if hold {
        st.held
            .extend(blocks.as_array().into_iter().flatten().cloned());
    }
    hold
}
