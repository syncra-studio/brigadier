//! What a turn's message starts with, for its agent only: the record keeps what the user wrote
//! [D109, D127].

use super::recover::{CONTINUE, DIED, RECONNECT};
use crate::{
    Spec,
    fold::{Fold, WAKE},
    message::{
        Message,
        context::{led as join, marks},
    },
    reset::LIMIT_RESET,
    switch::{BACK, STRICTER},
};

/// Whether this input carries on a turn cut off or stopped, whose own message says what it owes.
fn carries_on(msg: &Message, retry_of: Option<&str>) -> bool {
    retry_of.is_some()
        || !msg.parts.is_null()
        || ["", CONTINUE, RECONNECT, DIED, LIMIT_RESET, STRICTER, BACK].contains(&msg.text.as_str())
}

/// The message as led, if it is, and Overnight's line alone, for a fresh conversation's hand-off.
/// `marks`: what it tells, for `told`.
pub(super) fn led(
    spec: &Spec,
    f: &Fold,
    origin: &str,
    msg: &Message,
    retry_of: Option<&str>,
    marks: &mut Vec<marks::Mark>,
) -> (Option<String>, Option<String>) {
    let text = msg.agent.as_str();
    // A note's side chat is told which note it's beside once per conversation, and again after a
    // compaction [D281].
    let note = spec.opts.get("note").filter(|_| origin == "user");
    let led = note.and_then(|note| {
        let reads = spec.opts.get("reads").map(String::as_str);
        let lead = crate::message::notes::lead(note, reads);
        marks.push(marks::due(spec, f, "note-told.json", &lead)?);
        Some(join(&lead, text))
    });
    // A worker's result too: it may be the first thing its lead hears after Start night. Only news
    // goes in; a cut's empty message carries it in its hand-off, unmarked, so the next says it again.
    let night = crate::overnight::line(&spec.dir, origin);
    let all = led.as_deref().unwrap_or(text);
    let line = night.as_ref().filter(|_| !all.is_empty());
    let led = match line.and_then(|line| Some((line, crate::overnight::due(spec, f, line)?))) {
        Some((line, mark)) => {
            marks.push(mark);
            Some(join(line, all))
        }
        None => led,
    };
    // Another session's message, or Brigadier's own notice, may leave a lead nothing to tell its
    // user, as a worker's result does; the first one is its task.
    let wakes = origin.starts_with("peer:") || (origin == "system" && !carries_on(msg, retry_of));
    let led = match wakes && f.last.is_some() && !spec.naked && f.turn.is_none() {
        true => Some(format!("{}\n\n{WAKE}", led.as_deref().unwrap_or(text))),
        false => led,
    };
    (led, night)
}

/// The leads count as told once the message that carried them went through: a refused or failed one
/// leaves the reminder and the next message to carry them.
pub(super) fn told(spec: &Spec, origin: &str, marks: &[marks::Mark], reply: &serde_json::Value) {
    marks::told(&spec.dir, marks, reply);
    if reply["ok"] == true && crate::overnight::line(&spec.dir, origin).is_some() {
        crate::overnight::told(&spec.dir);
    }
}
