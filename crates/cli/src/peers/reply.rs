//! A worker's message to its own lead waits for nothing: it's a note into the lead's turn, and
//! questions go by its question tool [N1, D65 Q2].

use super::{Out, refuse, settle_out};
use crate::workers;
use serde_json::{Value, json};
use std::path::Path;

/// The states an older Brigadier left a worker's question to its lead in: done with.
pub(super) const ASKS: [&str; 3] = ["asking", "asked", "answered"];

/// What a worker hears when its note to its lead is sent.
const NOTED: &str =
    "Sent. To ask your lead something, use your question tool: it waits for the answer.";

/// A worker's message to its own lead: written for the lead as its asks are, so it reaches the
/// lead's turn on the results' channel [D48, D131], then settled. It waits for no answer.
pub(super) fn to_lead(data: &Path, me: &str, out: &mut Out) -> Value {
    if let Err(e) = workers::tell_lead(data, me, &out.mid, &out.text) {
        return refuse(&format!("Couldn't send it: {e}"));
    }
    settle_out(data, me, out, "delivered", None);
    json!({"ok": true, "mid": out.mid, "text": NOTED})
}

/// A send cut short, tried again. A worker's note to its lead goes as a note still, never as a
/// message in its lead's thread.
pub(super) fn again(data: &Path, from: &str, out: &mut Out, fresh: bool) -> std::io::Result<()> {
    if fresh && workers::link(data, from).is_some_and(|l| l.parent == out.to) {
        to_lead(data, from, out);
        return Ok(());
    }
    super::held::hand(data, from, out).map(|_| ())
}
