//! What a turn's message starts with, for its agent only: the record keeps what the user wrote
//! [D109, D127].

use crate::{Spec, fold::Fold};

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
    // What the user sees in the app, at the end only, so all before it stays cached; never after a
    // command, whose words are its arguments.
    let tail = (!command(text)).then(|| crate::message::context::tail(spec, f, origin));
    match tail.flatten() {
        Some(tail) => (
            Some(format!("{}\n\n{tail}", led.as_deref().unwrap_or(text))),
            night,
        ),
        None => (led, night),
    }
}

/// A slash command, not a path: its first word is `/name`, with no `/` after the first.
fn command(text: &str) -> bool {
    let word = text.trim_start().split_whitespace().next().unwrap_or("");
    word.strip_prefix('/')
        .is_some_and(|name| !name.is_empty() && !name.contains('/'))
}

/// Overnight's line counts as told once a message that carried it went through: a refused or
/// failed one leaves the reminder and the next message to carry it.
pub(super) fn told(spec: &Spec, origin: &str, reply: &serde_json::Value) {
    crate::message::context::told(&spec.dir, reply["ok"] == true);
    if reply["ok"] == true && crate::overnight::line(&spec.dir, origin).is_some() {
        crate::overnight::told(&spec.dir);
    }
}
