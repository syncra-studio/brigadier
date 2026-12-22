//! Ask's yes for a device, looser than the browser's (owner): at Ask the first action on a device
//! in a turn waits on one card, and the rest of that turn runs; Auto and Full never ask; reads
//! never ask. A device touches only a simulator, never the user's accounts. Kept in memory only.

use super::lock;
use crate::owner;
use brigadier_core::{self as core, adapters};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const TICK: Duration = Duration::from_millis(500);

struct Card {
    data: PathBuf,
    session: String,
    turn: String,
    udid: String,
    name: String,
    /// A call waits on it now, so its session needs no message when it's answered.
    waited: bool,
    answering: bool,
}

#[derive(Default)]
struct Asks {
    cards: HashMap<String, Card>,
    /// By session, turn and device: a yes, or a no with its words.
    said: HashMap<(String, String, String), Result<(), String>>,
}

static ASKS: LazyLock<Mutex<Asks>> = LazyLock::new(Mutex::default);

/// Whether `me` is at Ask now, and its running turn; what can't be read is Ask.
fn level(data: &Path, me: &str) -> (bool, Option<String>) {
    let Ok(spec) = core::load(data, me) else {
        return (true, None);
    };
    let Ok(f) = core::fold(&spec.dir, true) else {
        return (true, None);
    };
    let turn = f.fold.turn.as_ref();
    let backend = turn.map_or(f.fold.backend.as_str(), |t| t.backend.as_str());
    let backend = if backend.is_empty() {
        &spec.backend
    } else {
        backend
    };
    let held = core::projects::held(data, &spec);
    let level = adapters::get(backend).map(|a| core::level(&spec, a, held));
    let asks = !matches!(level, Some(Ok(Some("auto" | "full"))));
    (asks, turn.map(|t| t.id.clone()))
}

fn question(name: &str) -> String {
    format!("Use the {name} simulator?")
}

/// Waits for the user's yes to act on `udid` in this turn, where it still needs one.
pub(super) fn ask(
    data: &Path,
    me: &str,
    udid: &str,
    name: &str,
    here: &dyn Fn() -> bool,
) -> Result<(), Value> {
    let refuse = crate::agent::refuse;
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
    let said = || lock(&ASKS).said.get(&key).cloned();
    match said() {
        Some(Ok(())) => return Ok(()),
        Some(Err(why)) => return Err(refuse(&why)),
        None => {}
    }
    let up = |a: &Asks| {
        (a.cards.iter())
            .find(|(_, c)| (&c.session, &c.turn, &c.udid) == (&key.0, &key.1, &key.2))
            .map(|(id, _)| id.clone())
    };
    let id = match up(&lock(&ASKS)) {
        Some(_) => return Err(crate::cards::still(&question(name))),
        None => format!("simulator-{}", &adapters::uuid()[..8]),
    };
    let card = Card {
        data: data.into(),
        session: me.into(),
        turn: turn.clone(),
        udid: udid.into(),
        name: name.into(),
        waited: true,
        answering: false,
    };
    lock(&ASKS).cards.insert(id.clone(), card);
    let request = json!({"id": id, "action": "simulator", "outlives": true, "reason": question(name),
        "body": "Taps, types, installs and launches on this simulator for the rest of this turn."});
    if let Err(e) = note(
        data,
        me,
        json!({"kind": "approval", "id": id, "request": request}),
    ) {
        lock(&ASKS).cards.remove(&id);
        return Err(refuse(&format!("The user couldn't be asked: {e}")));
    }
    let start = Instant::now();
    let out = loop {
        match said() {
            Some(Ok(())) => break Ok(()),
            Some(Err(why)) => break Err(refuse(&why)),
            None => {}
        }
        let (asks, now) = level(data, me);
        if !asks {
            break Ok(());
        }
        if now.as_ref() != Some(&turn) {
            break Err(refuse("Stopped."));
        }
        if !here() || start.elapsed() >= crate::cards::WAIT {
            break Err(crate::cards::waiting(
                &question(name),
                "on a yes, make this same call again.",
            ));
        }
        thread::sleep(TICK);
    };
    if let Some(c) = lock(&ASKS).cards.get_mut(&id) {
        c.waited = false;
    }
    out
}

fn note(data: &Path, session: &str, item: Value) -> io::Result<()> {
    let data_of = json!({"event": "simulator", "item": item});
    owner::call(data, session, json!({"op": "note", "data": data_of})).map(drop)
}

/// Whether card `id`, a device's or a fill's, is this daemon's.
pub fn live(id: &str) -> bool {
    lock(&ASKS).cards.contains_key(id) || super::act::secrets::live(id)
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
    let gone: Vec<(String, Card)> = {
        let mut a = lock(&ASKS);
        a.said
            .retain(|k, _| k.0 != session || Some(k.1.as_str()) == keep);
        let ids: Vec<String> = (a.cards.iter())
            .filter(|(_, c)| c.session == session && Some(c.turn.as_str()) != keep)
            .map(|(id, _)| id.clone())
            .collect();
        ids.into_iter()
            .filter_map(|id| a.cards.remove(&id).map(|c| (id, c)))
            .collect()
    };
    for (id, c) in gone {
        // Its host is asked, so not on the daemon's own pass.
        thread::spawn(move || note(&c.data, &c.session, json!({"kind": "resolved", "id": id})));
    }
}

/// The answer on card `request` of session `id`: a yes holds for its turn on that device, a no
/// for its turn too; with no call waiting, its session hears it as a message.
pub fn answered(data: &Path, id: &str, request: &str, control: &Value) -> io::Result<Value> {
    if super::act::secrets::ours(request) {
        return super::act::secrets::answered(data, id, request, control);
    }
    let allow = match control["decision"].as_str() {
        Some("allow") => true,
        Some("deny") => false,
        _ => return Ok(crate::control::refused("invalid", "decision".into())),
    };
    let first = (lock(&ASKS).cards.get_mut(request))
        .filter(|c| c.session == id)
        .map(|c| !std::mem::replace(&mut c.answering, true));
    let decision = match (first, allow) {
        (Some(true), true) => json!("approved"),
        (Some(true), false) => json!("denied"),
        (Some(false), _) => return Ok(crate::control::refused("not_pending", Value::Null)),
        // Left up by a daemon before this one, or its turn over: nothing is allowed.
        (None, _) => Value::Null,
    };
    if let Err(e) = note(
        data,
        id,
        json!({"kind": "resolved", "id": request, "decision": decision, "by": control["by"]}),
    ) {
        if let Some(c) = lock(&ASKS).cards.get_mut(request) {
            c.answering = false;
        }
        return Err(e);
    }
    let Some(card) = first.and_then(|_| lock(&ASKS).cards.remove(request)) else {
        return Ok(crate::control::refused("not_pending", Value::Null));
    };
    let name = &card.name;
    let said = match allow {
        true => Ok(()),
        false => Err(format!(
            "{}. Nothing was done on the {name} simulator; don't reach it another way.",
            adapters::denied(control).trim_end_matches('.')
        )),
    };
    let key = (card.session.clone(), card.turn.clone(), card.udid.clone());
    lock(&ASKS).said.insert(key, said.clone());
    if !card.waited {
        let text = match said {
            Ok(()) => format!(
                "[decision] The user said yes: you may use the {name} simulator for the rest of this turn. Make the same call again now."
            ),
            Err(why) => format!("[decision] {why}"),
        };
        crate::control::tell(data, &card.session, &format!("{request}.{id}"), &text, true);
    }
    Ok(json!({"ok": true}))
}
