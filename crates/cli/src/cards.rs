//! Brigadier's own cards that wait on the user: a browser action's yes [D518], an app's on the Mac
//! [D31] and a mockup offer's pick [D2055]. The call that raises one waits a while, then says it
//! waits; the card stays up, and the answer comes to the agent as a message. `ask` is the one way
//! to put a card up and wait on it, `answered` the one place its answer lands: a surface gives what
//! it asks and what an answer means there.

use crate::owner;
use brigadier_core::{self as core, adapters, fold::outlives};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

/// How long a call waits on its card: inside the 30 s after which a Codex `exec` hands back what it
/// has and the 40 s and 120 s a Claude lead gave its shell, with room for the call around it. A
/// pipe into `tail` shows nothing till the call ends, so only its end tells the agent.
pub(crate) const WAIT: Duration = Duration::from_secs(20);
const TICK: Duration = Duration::from_millis(500);

/// What a card's id starts with: the surface that asks.
const EVENTS: [&str; 5] = ["browser", "computer", "simulator", "tool", "question"];

/// The answer on a card. `control` is the app's whole reply, with what else it carries.
#[derive(Clone)]
pub(crate) struct Answer {
    pub allow: bool,
    /// For the rest of the chat, on a card that offered it.
    pub always: bool,
    pub control: Value,
}

impl Answer {
    /// Whose it is: the user's, their lead's, or theirs the lead passed on [D69].
    pub fn who(&self) -> &'static str {
        adapters::who(&self.control)
    }

    /// What they wrote with it.
    pub fn reason(&self) -> &str {
        self.control["reason"].as_str().unwrap_or("").trim()
    }

    /// Their no in one sentence, unended.
    pub fn denied(&self) -> String {
        let said = adapters::denied(&self.control);
        said.trim_end_matches('.').into()
    }
}

/// Keeps an answer for the sessions that asked, and says what one no longer waiting hears of it.
/// It runs with the cards locked: it calls nothing here.
type Keep = Box<dyn Fn(&Answer, &[String]) -> String + Send>;

/// A card to put up.
pub(crate) struct Ask<'a> {
    /// One of `EVENTS`.
    pub event: &'a str,
    /// What it asks about: two calls with one key share one card, whichever sessions they are of.
    pub key: String,
    /// The surface's own words for it, for `withdraw`.
    pub about: Value,
    pub question: &'a str,
    /// The card's `body`, `input`, `grant` and the like; with `items`, a question's.
    pub request: Value,
    /// What a yes asks of a call that stopped waiting.
    pub then: &'a str,
    /// Waits this long, then the card goes; none waits `WAIT` and leaves it up till it's answered.
    pub within: Option<Duration>,
    pub keep: Keep,
}

/// What a call that asked heard.
pub(crate) enum Heard<T> {
    Said(Answer),
    /// `over` ended the wait: no answer is needed any more.
    Over(T),
    /// The card was withdrawn, or nobody answered it `within` its time.
    Gone,
    /// It's still up, in the words for the agent: the answer comes as a message.
    Waiting(Value),
}

/// A card waiting on the user, and the sessions that asked: each with the call that waits now.
struct Card {
    data: PathBuf,
    session: String,
    key: String,
    about: Value,
    hears: BTreeMap<String, Option<Sender<(Answer, String)>>>,
    /// The user answered: it's being recorded.
    answering: bool,
    keep: Keep,
}

static CARDS: Mutex<BTreeMap<String, Card>> = Mutex::new(BTreeMap::new());

fn lock() -> MutexGuard<'static, BTreeMap<String, Card>> {
    CARDS.lock().unwrap_or_else(|e| e.into_inner())
}

/// Puts `ask`'s card up in session `me`'s thread, or joins the one up for its key, and waits for
/// the answer while `here()` and until `over` says it isn't needed. A session whose earlier call
/// asked is told at once that it still waits. Hold no lock another call needs across it.
pub(crate) fn ask<T>(
    data: &Path,
    me: &str,
    ask: Ask,
    over: &dyn Fn() -> Option<T>,
    here: &dyn Fn() -> bool,
) -> Result<Heard<T>, String> {
    let (to, answer) = mpsc::channel();
    let mut cards = lock();
    let up = cards.iter_mut().find(|(_, c)| c.key == ask.key);
    let id = match up {
        Some((_, c)) if c.hears.contains_key(me) => return Ok(Heard::Waiting(still(ask.question))),
        Some((id, c)) => {
            c.hears.insert(me.into(), Some(to));
            let id = id.clone();
            drop(cards);
            id
        }
        None => {
            let id = format!("{}-{}", ask.event, &brigadier_frames::system::uuid()[..8]);
            let card = Card {
                data: data.into(),
                session: me.into(),
                key: ask.key,
                about: ask.about,
                hears: [(me.to_string(), Some(to))].into(),
                answering: false,
                keep: ask.keep,
            };
            cards.insert(id.clone(), card);
            drop(cards);
            // Answered since the caller looked: no card again.
            if let Some(over) = over() {
                lock().remove(&id);
                return Ok(Heard::Over(over));
            }
            let request = with(json!({"reason": ask.question}), ask.request);
            if let Err(e) = raise(data, me, &id, request) {
                lock().remove(&id);
                return Err(format!("The user couldn't be asked: {e}"));
            }
            id
        }
    };
    let until = Instant::now() + ask.within.unwrap_or(WAIT);
    loop {
        match answer.recv_timeout(TICK) {
            Ok((said, _)) if here() => return Ok(Heard::Said(said)),
            // The call went as the answer came: its session hears it as a message.
            Ok((_, text)) => {
                tell(data, me, &id, &text);
                return Ok(Heard::Waiting(waiting(ask.question, ask.then)));
            }
            Err(RecvTimeoutError::Disconnected) => return Ok(Heard::Gone),
            Err(RecvTimeoutError::Timeout) => {}
        }
        let over = over();
        if over.is_none() && here() && Instant::now() < until {
            continue;
        }
        let mut cards = lock();
        // Answered just now: the answer is on its way here.
        let Some(card) = cards.get_mut(&id).filter(|c| !c.answering) else {
            continue;
        };
        if over.is_none() && ask.within.is_none() {
            card.hears.insert(me.into(), None);
            return Ok(Heard::Waiting(waiting(ask.question, ask.then)));
        }
        card.hears.remove(me);
        let left = card.hears.is_empty().then(|| cards.remove(&id)).flatten();
        drop(cards);
        if let Some(c) = left {
            let _ = settle(&c.data, &c.session, &id, json!({"decision": null}));
        }
        return Ok(over.map_or(Heard::Gone, Heard::Over));
    }
}

fn tell(data: &Path, session: &str, card: &str, text: &str) {
    crate::control::tell(data, session, &format!("{card}.{session}"), text, true);
}

/// Answers the card up for `key` with a yes that came another way, as a level raised past Ask.
pub(crate) fn passed(data: &Path, key: &str) {
    let card = (lock().iter())
        .find(|(_, c)| c.key == key)
        .map(|(id, c)| (id.clone(), c.session.clone()));
    if let Some((id, session)) = card {
        let _ = answered(data, &session, &id, &json!({"decision": "allow"}));
    }
}

/// Takes down `event`'s cards that `gone` says let nothing through any more, by the session each is
/// in and what it's about: what waits on one hears so.
pub(crate) fn withdraw(event: &str, gone: &dyn Fn(&str, &Value) -> bool) {
    let out =
        |id: &str, c: &Card| self::event(id) == event && !c.answering && gone(&c.session, &c.about);
    take(&mut lock(), &out);
}

/// Session `id` was deleted or rewound: its cards go, and it waits on no other's.
pub fn gone(id: &str) {
    let mut cards = lock();
    for c in cards.values_mut() {
        c.hears.remove(id);
    }
    take(&mut cards, &|_, c| c.session == id || c.hears.is_empty());
}

fn take(cards: &mut BTreeMap<String, Card>, out: &dyn Fn(&str, &Card) -> bool) {
    let ids: Vec<String> = (cards.iter())
        .filter(|(id, c)| out(id, c))
        .map(|(id, _)| id.clone())
        .collect();
    for id in ids {
        if let Some(c) = cards.remove(&id) {
            // Its host is asked, so not on the daemon's own pass.
            thread::spawn(move || settle(&c.data, &c.session, &id, json!({"decision": null})));
        }
    }
}

/// Whether `request` is a card `answered` takes.
pub(crate) fn asks(request: &str) -> bool {
    EVENTS.contains(&event(request))
}

/// The answer on card `request` of session `id`, the user's or a worker's parent's: it settles, the
/// surface keeps it, and each session that asked goes on, or hears it as a message.
pub(crate) fn answered(data: &Path, id: &str, request: &str, control: &Value) -> io::Result<Value> {
    let decision = control["decision"].as_str();
    let allow = match decision {
        Some("allow" | "allowSession") => true,
        Some("deny") => false,
        // A question's: what they picked or wrote is the yes, all of it skipped the no.
        None if control["reply"].is_string() => true,
        None if let Some(given) = control["answers"].as_array() => {
            given.iter().any(|a| !a.is_null())
        }
        _ => return Ok(crate::control::refused("invalid", "decision".into())),
    };
    let not_pending = || Ok(crate::control::refused("not_pending", Value::Null));
    let ours = match lock().get_mut(request) {
        Some(c) if c.session != id || c.answering => return not_pending(),
        Some(c) => {
            c.answering = true;
            true
        }
        None => false,
    };
    // One a daemon before this one left up has no call: nothing is allowed, and the agent hears so.
    let lost = match ours {
        true => None,
        false => {
            let f = core::fold(&core::session_dir(data, id), true)?.fold;
            let asked = (f.turn.as_ref()).and_then(|t| t.asks.get(request));
            match asked.or(f.kept.get(request)) {
                Some(r) => {
                    let said = r["items"].is_array();
                    let (did, lost) = if said {
                        ("answered", "answer")
                    } else {
                        ("said yes on", "yes")
                    };
                    let question = r["reason"].as_str().unwrap_or("");
                    Some(format!(
                        "[decision] The user {did} your card (\u{201c}{question}\u{201d}), but Brigadier restarted after you asked, so the {lost} was lost and nothing was done. Make that call again if you still need it: it asks them once more."
                    ))
                }
                None => return not_pending(),
            }
        }
    };
    let how = ours.then_some(if allow { "approved" } else { "denied" });
    let how = match ours && decision.is_none() {
        // Its row shows what they answered.
        true => {
            json!({"decision": "answered", "cid": brigadier_frames::system::uuid(), "control": control})
        }
        false => json!({"decision": how, "by": control["by"]}),
    };
    if let Err(e) = settle(data, id, request, how) {
        if let Some(c) = lock().get_mut(request) {
            c.answering = false;
        }
        return Err(e);
    }
    if let Some(text) = lost {
        if allow {
            crate::control::tell(data, id, &format!("{request}.lost"), &text, false);
        }
        return Ok(json!({"ok": true}));
    }
    let answer = Answer {
        allow,
        always: decision == Some("allowSession"),
        control: control.clone(),
    };
    let mut cards = lock();
    let Some(card) = cards.get(request) else {
        return not_pending();
    };
    let asked: Vec<String> = card.hears.keys().cloned().collect();
    // Kept before the card goes, so a call that finds no card up finds its answer.
    let text = format!("[decision] {}", (card.keep)(&answer, &asked));
    let hears = cards.remove(request).map(|c| c.hears).unwrap_or_default();
    drop(cards);
    for (session, waits) in hears {
        let took = waits.is_some_and(|to| to.send((answer.clone(), text.clone())).is_ok());
        if !took {
            // Into the turn that runs, else one of its own [D518].
            tell(data, &session, request, &text);
        }
    }
    Ok(json!({"ok": true}))
}

/// What a call hears while its card is still up, `then` what a yes asks of it: one line, so a
/// `tail` shows it whole.
fn waiting(question: &str, then: &str) -> Value {
    json!({"ok": true, "text": format!("Waiting for the user's yes: {question} Nothing was done. Don't repeat or stop this call; go on with other work or end your turn. Their answer comes to you as a message, even after your turn ends, and may be in before your reply is: don't write that it waits on them; {then}")})
}

/// What a call hears at once when its card is still up from before it.
fn still(question: &str) -> Value {
    json!({"ok": true, "text": format!("Still waiting for the user's yes: {question} Nothing was done. Don't call again: their answer comes to you as a message, and may be in before your reply is: don't write that it waits on them.")})
}

/// Whether session `me` is at Ask now, and its running turn: its saved level, held to Ask in a
/// folder that isn't trusted. What can't be read is Ask.
pub(crate) fn level(data: &Path, me: &str) -> (bool, Option<String>) {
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
    let level = core::adapters::get(backend).map(|a| core::level(&spec, a, held));
    let asks = !matches!(level, Some(Ok(Some("auto" | "full"))));
    (asks, turn.map(|t| t.id.clone()))
}

/// Puts card `card` up in `session`'s thread, `request` what it asks. Its id starts with its event.
fn raise(data: &Path, session: &str, card: &str, request: Value) -> io::Result<()> {
    let base = json!({"id": card, "action": event(card), "outlives": true});
    let request = with(base, request);
    let mut item = json!({"kind": "approval", "id": card, "request": request});
    if let Some(first) = item["request"]["items"].get(0).cloned() {
        let options = first["options"].as_array().into_iter().flatten();
        item["options"] = options.map(|o| o["label"].clone()).collect();
        (item["kind"], item["text"]) = ("question".into(), first["text"].clone());
    }
    note(data, session, card, item)
}

/// Takes card `card` down in `session`'s thread, `how` its decision and whose; none withdraws it.
fn settle(data: &Path, session: &str, card: &str, how: Value) -> io::Result<()> {
    let item = with(json!({"kind": "resolved", "id": card}), how);
    note(data, session, card, item)
}

fn event(card: &str) -> &str {
    card.split('-').next().unwrap_or("")
}

fn with(mut base: Value, rest: Value) -> Value {
    if let (Some(base), Value::Object(rest)) = (base.as_object_mut(), rest) {
        base.extend(rest);
    }
    base
}

fn note(data: &Path, session: &str, card: &str, item: Value) -> io::Result<()> {
    let data_of = json!({"event": event(card), "item": item});
    owner::call(data, session, json!({"op": "note", "data": data_of})).map(drop)
}

/// A daemon's first look at each session that needs the user or works: a card the daemon before it
/// left up has no call to let through, so it's withdrawn, and an agent mid-turn hears so.
pub fn left_up(data: &Path, rows: &BTreeMap<String, Value>) {
    static LOOKED: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
    for (id, row) in rows {
        let first = LOOKED.lock().unwrap().insert(id.clone());
        // A worker's card its lead answers doesn't mark it; a failed turn's amber hides a tab left
        // to the user.
        let up = matches!(row["mark"].as_str(), Some("needs" | "working" | "amber"))
            || row["worker"]["asks"] == true;
        if first && up {
            let (data, id) = (data.to_path_buf(), id.clone());
            thread::spawn(move || clear(&data, &id));
        }
    }
}

fn clear(data: &Path, id: &str) {
    let Ok(f) = core::fold(&core::session_dir(data, id), true).map(|f| f.fold) else {
        return;
    };
    let asked = (f.turn.as_ref().map(|t| &t.asks).into_iter().flatten()).chain(&f.kept);
    let ours = |c: &str| lock().contains_key(c) || crate::mcp::app::live(c);
    let left: Vec<_> = asked.filter(|(c, r)| outlives(r) && !ours(c)).collect();
    // Its host may have gone meanwhile: it writes what's withdrawn.
    let host = || core::load(data, id).and_then(|spec| owner::ensure(data, &spec));
    // A tab handed to the user in a window the daemon before it knew.
    let lost = (f.handoffs.keys()).filter(|tab| !crate::browser::handoff::waits(tab));
    for tab in lost {
        let item = json!({"kind": "browser_handoff_done", "tab": tab, "status": "ended"});
        crate::browser::handoff::tell(data, id, item);
    }
    if left.is_empty() || host().is_err() {
        return;
    }
    for (card, r) in left {
        if let Err(e) = settle(data, id, card, json!({"decision": null})) {
            eprintln!("brigadierd: {id} keeps {card} up: {e}");
            continue;
        }
        // A page asked, not the agent.
        if event(card) == "app" {
            continue;
        }
        let text = format!(
            "[decision] Brigadier restarted while your card was up (\u{201c}{}\u{201d}), so it was withdrawn and nothing was done. Make that call again if you still need it: it asks the user once more.",
            r["reason"].as_str().unwrap_or("")
        );
        crate::control::tell(data, id, &format!("{card}.gone"), &text, false);
    }
}
