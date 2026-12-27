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
    // A note's side chat is told each time which note it's beside, as the old app's page chat was [D281].
    let note = spec.opts.get("note").filter(|_| origin == "user");
    let led = note.map(|note| {
        let reads = spec.opts.get("reads").map(String::as_str);
        join(&crate::message::notes::lead(note, reads), text)
    });
    // A worker's result too: it may be the first thing its lead hears after Start night.
    let night = crate::overnight::line(&spec.dir, origin);
    let led = match (&night, led.as_deref().unwrap_or(text)) {
        (Some(line), all) if !all.is_empty() => Some(join(line, all)),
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

/// Overnight's line counts as told once a message that carried it went through: a refused or
/// failed one leaves the reminder and the next message to carry it.
pub(super) fn told(spec: &Spec, origin: &str, reply: &serde_json::Value) {
    // Only the user's messages carry the screen's note: another's never settles it.
    if origin == "user" {
        crate::message::context::told(&spec.dir, reply["ok"] == true, None);
    }
    if reply["ok"] == true && crate::overnight::line(&spec.dir, origin).is_some() {
        crate::overnight::told(&spec.dir);
    }
}
