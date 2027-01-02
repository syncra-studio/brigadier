//! Ask's yes for a device, looser than the browser's (owner): at Ask the first action on a device
//! in a turn waits on one card, and the rest of that turn runs; Auto and Full never ask; reads
//! never ask. A device touches only a simulator, never the user's accounts. Kept in memory only.

use super::lock;
use crate::agent::refuse;
use crate::cards::{Ask, Heard, level, withdraw};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex};

/// By session, turn and device: a yes, or a no with its words.
type Said = HashMap<(String, String, String), Result<(), String>>;

static SAID: LazyLock<Mutex<Said>> = LazyLock::new(Mutex::default);

/// Waits for the user's yes to act on `udid` in this turn, where it still needs one.
pub(super) fn ask(
    data: &Path,
    me: &str,
    udid: &str,
    name: &str,
    here: &dyn Fn() -> bool,
) -> Result<(), Value> {
    let (asks, turn) = level(data, me);
    if !asks {
        return Ok(());
    }
    let Some(turn) = turn else {
        return Err(refuse(
            "At Ask the user is asked first, which needs a running turn.",
        ));
    };
    let key = (me.to_string(), turn.clone(), udid.to_string());
    let said = || {
        let said = lock(&SAID).get(&key).cloned();
        said.map(|said| said.map_err(|why| refuse(&why)))
    };
    if let Some(said) = said() {
        return said;
    }
    let ask = Ask {
        event: "simulator",
        key: json!(["use", me, turn, udid]).to_string(),
        about: json!({"turn": turn}),
        question: &format!("Use the {name} simulator?"),
        request: json!({"body": "Taps, types, installs and launches on this simulator for the rest of this turn."}),
        then: "on a yes, make this same call again.",
        within: None,
        keep: {
            let (key, name) = (key.clone(), name.to_string());
            Box::new(move |a, _| {
                let why = format!(
                    "{}. Nothing was done on the {name} simulator; don't reach it another way.",
                    a.denied()
                );
                let said = if a.allow { Ok(()) } else { Err(why.clone()) };
                lock(&SAID).insert(key.clone(), said);
                let who = a.who();
                match a.allow {
                    true => format!(
                        "{who} said yes: you may use the {name} simulator for the rest of this turn. Make the same call again now."
                    ),
                    false => why,
                }
            })
        },
    };
    let over = || said().or_else(|| (!level(data, me).0).then_some(Ok(())));
    match crate::cards::ask(data, me, ask, &over, here).map_err(|e| refuse(&e))? {
        Heard::Over(said) => said,
        Heard::Waiting(text) => Err(text),
        Heard::Said(_) | Heard::Gone => said().unwrap_or_else(|| Err(refuse("Stopped."))),
    }
}

/// Whether `me` is at Ask now.
pub(super) fn asks(data: &Path, me: &str) -> bool {
    level(data, me).0
}

/// `me`'s running turn, if one runs.
pub(super) fn turn(data: &Path, me: &str) -> Option<String> {
    level(data, me).1
}

/// A turn of `session`'s ended: its yes and no go, and its cards, which asked for that turn only;
/// those of `keep`, a turn begun since, stay.
pub(super) fn ended(session: &str, keep: Option<&str>) {
    lock(&SAID).retain(|k, _| k.0 != session || Some(k.1.as_str()) == keep);
    withdraw("simulator", &|of, about| {
        let turn = about["turn"].as_str();
        of == session && turn.is_some() && turn != keep
    });
}
