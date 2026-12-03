//! What a turn's message starts with, for its agent only: the record keeps what the user wrote
//! [D109, D127].

use crate::Spec;

/// The message as led, if it is, and Overnight's line alone, for a fresh conversation's hand-off.
pub(super) fn led(spec: &Spec, origin: &str, text: &str) -> (Option<String>, Option<String>) {
    // A note's side chat is told each time which note it's beside, as the old app's page chat was [D281].
    let note = spec.opts.get("note").filter(|_| origin == "user");
    let led = note.map(|note| {
        let reads = spec.opts.get("reads").map(String::as_str);
        format!("{}\n\n{text}", crate::message::notes::lead(note, reads))
    });
    // A worker's result too: it may be the first thing its lead hears after Start night.
    let night = crate::overnight::line(&spec.dir, origin);
    match (&night, led.as_deref().unwrap_or(text)) {
        (Some(line), all) if !all.is_empty() => (Some(format!("{line}\n\n{all}")), night),
        _ => (led, night),
    }
}

/// Overnight's line counts as told once a message that carried it went through: a refused or
/// failed one leaves the reminder and the next message to carry it.
pub(super) fn told(spec: &Spec, origin: &str, reply: &serde_json::Value) {
    if reply["ok"] == true && crate::overnight::line(&spec.dir, origin).is_some() {
        crate::overnight::told(&spec.dir);
    }
}
