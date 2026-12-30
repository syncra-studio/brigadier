//! ACP form elicitation (`elicitation/create`, mode `form`): agy's `ask_question` as a native
//! question card, and the card's answers back as the form's content. agy sends each question as
//! field `qN` (keys in lexical order, so q10 before q2) with a write-in text field `qN_other`.

use super::{State, emit, write_rpc};
use crate::elicitation::parse;
use brigadier_frames::system::s;
use serde_json::{Value, json};

/// Shows a form as a question card, or declines one Brigadier can't ask.
pub(super) fn create(st: &mut State, rid: Value, p: &Value) {
    let Some((items, fields)) = (p["mode"] == "form")
        .then(|| parse(&p["requestedSchema"], s(p, &["message"])))
        .flatten()
    else {
        respond(st, rid, json!({"action": "decline"}));
        return;
    };
    super::updates::flush_buffers(st);
    st.pending_ask = None;
    // The same round as its `ask_question` card already up: this card replaces it.
    if let Some(card) = st.ask_card.take() {
        emit("brigadier.resolved", json!({"id": card}));
    }
    st.asked = false;
    let id = format!(
        "{}-{}",
        st.nonce,
        rid.as_str().map_or_else(|| rid.to_string(), String::from)
    );
    let cli = json!({"elicitation": true, "rid": rid, "fields": fields});
    emit(
        "brigadier.question",
        json!({"id": id, "items": items, "cli": cli}),
    );
    st.elicit = Some((rid, id));
}

/// A pending form dropped on Stop: agy hears it cancelled and its card closes.
pub(super) fn cancel(st: &mut State) {
    if let Some((rid, id)) = st.elicit.take() {
        respond(st, rid, json!({"action": "cancel"}));
        emit("brigadier.resolved", json!({"id": id}));
    }
}

fn respond(st: &mut State, rid: Value, result: Value) {
    let _ = write_rpc(st, json!({"jsonrpc": "2.0", "id": rid, "result": result}));
}
