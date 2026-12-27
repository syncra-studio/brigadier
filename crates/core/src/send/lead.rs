//! What a turn's message starts with, for its agent only: the record keeps what the user wrote
//! [D109, D127].

use crate::{
    Spec,
    fold::{Fold, WAKE},
    message::context::command,
};

/// The message as led, if it is, and Overnight's line alone, for a fresh conversation's hand-off.
pub(super) fn led(
    spec: &Spec,
    f: &Fold,
    origin: &str,
    text: &str,
) -> (Option<String>, Option<String>) {
    // A command stays its message's first words, the lead after it, or the agent never runs it [D54].
    let join = |lead: &str, text: &str| match command(text) {
        true => format!("{text}\n\n{lead}"),
        false => format!("{lead}\n\n{text}"),
    };
    // A note's side chat is told which note it's beside once per conversation, and again after a
    // compaction [D281].
    let note = spec.opts.get("note").filter(|_| origin == "user");
    let led = note.and_then(|note| {
        let reads = spec.opts.get("reads").map(String::as_str);
        let lead = crate::message::notes::lead(note, reads);
        crate::message::context::marks::due(spec, f, "note-told.json", &lead)
            .then(|| join(&lead, text))
    });
    // A worker's result too: it may be the first thing its lead hears after Start night. Only news
    // goes in; a cut's empty message carries it in its hand-off, unmarked, so the next says it again.
    let night = crate::overnight::line(&spec.dir, origin);
    let led = match (&night, led.as_deref().unwrap_or(text)) {
        (Some(line), all) if !all.is_empty() && crate::overnight::due(spec, f, line) => {
            Some(join(line, all))
        }
        _ => led,
    };
    // Another session's message, or Brigadier's own notice, may leave a lead nothing to tell its
    // user, as a worker's result does; the first one is its task.
    let wakes = (origin.starts_with("peer:") && f.last.is_some())
        || (origin == "system" && text.starts_with("[Brigadier]"));
    let led = match wakes && !spec.naked && f.turn.is_none() {
        true => Some(format!("{}\n\n{WAKE}", led.as_deref().unwrap_or(text))),
        false => led,
    };
    // What the user sees in the app, at the end only, so all before it stays cached.
    match crate::message::context::tail(spec, f, origin, text, None) {
        Some(tail) => (
            Some(format!("{}\n\n{tail}", led.as_deref().unwrap_or(text))),
            night,
        ),
        None => (led, night),
    }
}

/// The leads and the screen's note count as told once the message that carried them went through: a
/// refused or failed one leaves the reminder and the next message to carry them.
pub(super) fn told(spec: &Spec, origin: &str, reply: &serde_json::Value) {
    // Only the user's messages carry the screen's note: another's never settles it.
    if origin == "user" {
        crate::message::context::told(&spec.dir, reply["ok"] == true, None);
    }
    crate::message::context::marks::told(&spec.dir, reply);
    if reply["ok"] == true && crate::overnight::line(&spec.dir, origin).is_some() {
        crate::overnight::told(&spec.dir);
    }
}
