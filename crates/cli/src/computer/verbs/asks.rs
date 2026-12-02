//! Ask's yes for an app [D31]: at Ask, the first use of an app in a chat waits on one card in the
//! thread of the session that asks, and a yes holds for that app in that chat, its workers included.
//! Auto and Full never ask [D903]. An app is the bundle its process runs from, as the kernel says,
//! so a name, an id or a pid used again never stands for another one. Kept in memory only.

#[cfg(not(windows))]
use super::apps::{app_of, past_app};
#[cfg(windows)]
pub(super) use super::still::check;
#[cfg(windows)]
use super::still::windows_app;
#[cfg(not(windows))]
use super::{Sess, Words};
use super::{holder, lock, refuse, still};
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

/// A card in `session`'s thread: the app it is for, and the turns that wait on it. It stays up past
/// them till answered, its answer told as a message [D31].
struct Card {
    data: PathBuf,
    chat: String,
    app: PathBuf,
    session: String,
    waiters: Vec<(String, String)>,
    /// Its answer is being recorded.
    answering: bool,
}

#[derive(Default)]
struct Asks {
    cards: HashMap<String, Card>,
    /// The apps each chat may use; the chat's birth, so an id made again inherits nothing.
    yes: HashMap<(String, PathBuf), u64>,
    /// What a session was told no to, for that turn.
    no: HashMap<(String, PathBuf), (String, String)>,
    /// The calls waiting now, by session and app.
    calls: Vec<(String, PathBuf)>,
}

static ASKS: LazyLock<Mutex<Asks>> = LazyLock::new(Mutex::default);

/// An app as its card names it: its file's own name, nothing in it that changes how it reads.
pub(super) fn shown(text: &str) -> String {
    let plain = |c: &char| {
        !c.is_control()
            && !matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}' | '`')
    };
    text.chars().filter(plain).collect()
}

pub(super) fn name(app: &Path) -> String {
    shown(&app.file_stem().unwrap_or_default().to_string_lossy())
}

/// Whether session `me` is at Ask now, and its running turn. Its saved level, held to Ask in a
/// folder that isn't trusted, and Auto asking for a turn its own check gave no verdict in [D455].
/// What can't be read is Ask.
pub(super) fn level(data: &Path, me: &str) -> (bool, Option<String>) {
    at(data, me, true)
}

/// The same; without `checks`, the level as saved, whatever Auto's check said of a turn.
fn at(data: &Path, me: &str, checks: bool) -> (bool, Option<String>) {
    let Ok(spec) = core::load(data, me) else {
        return (true, None);
    };
    let Ok(f) = core::fold(&spec.dir, true) else {
        return (true, None);
    };
    let turn = f.fold.turns.first();
    let backend = turn.map_or(f.fold.backend.as_str(), |t| t.backend.as_str());
    let backend = if backend.is_empty() {
        &spec.backend
    } else {
        backend
    };
    let held = core::projects::held(data, &spec);
    let level = adapters::get(backend).map(|a| core::level(&spec, a, held));
    let asks = match level {
        Some(Ok(Some("full"))) => false,
        Some(Ok(Some("auto"))) => checks && turn.is_some_and(|t| t.unchecked),
        _ => true,
    };
    (asks, turn.map(|t| t.id.clone()))
}

pub(super) fn born(data: &Path, chat: &str) -> Option<u64> {
    core::load(data, chat).ok().map(|s| s.created)
}

pub(super) fn allowed(data: &Path, chat: &str, app: &Path) -> bool {
    let yes = (lock(&ASKS).yes.get(&(chat.into(), app.into()))).copied();
    yes.is_some() && yes == born(data, chat)
}

/// Whether `me` may not use the app with `pid` now.
pub(super) fn shut(data: &Path, me: &str, pid: i64) -> bool {
    let chat = crate::workers::place(data, me).0;
    #[cfg(windows)]
    let app = || windows_app(data, me, pid).is_ok_and(|app| allowed(data, &chat, &app));
    #[cfg(not(windows))]
    let app = || app_of(pid).is_ok_and(|app| allowed(data, &chat, &app));
    level(data, me).0 && !app()
}

/// The verbs on the app a session is in, before anything of it is read or done. `open` and a
/// `read` that names its app ask once they've found it; `apps` gives names only.
#[cfg(not(windows))]
pub(super) fn check(
    data: &Path,
    me: &str,
    w: &Words,
    s: &Sess,
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Result<(), Value> {
    let names = w.verb == "read" && !w.rest.is_empty();
    if ["apps", "open"].contains(&w.verb) || names || s.pid == 0 {
        return Ok(());
    }
    // Its pid again, each time: a test copy's can be the user's Brigadier's by now.
    super::apps::blocked_path(data, &app_of(s.pid)?, Some(s.pid))?;
    if !gate(data, me, s.pid, rows, here)? {
        return Ok(());
    }
    match past_app(w, s) {
        true => Err(refuse(&format!(
            "The Apple menu and Services reach past {}: ask the user.",
            s.app
        ))),
        false => Ok(()),
    }
}

/// Ask's yes for the app with `pid`; whether `me` is at Ask.
pub(super) fn gate(
    data: &Path,
    me: &str,
    pid: i64,
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Result<bool, Value> {
    #[cfg(windows)]
    let asks = {
        let app = windows_app(data, me, pid).map_err(refuse)?;
        still::select(pid, app.clone());
        level(data, me).0 && asked(data, me, &app, rows, here)?
    };
    #[cfg(not(windows))]
    let asks = level(data, me).0 && asked(data, me, &app_of(pid)?, rows, here)?;
    still::checked(!asks);
    Ok(asks)
}

/// Waits for the user's yes to `app`, where it still needs one; false once `me` is past Ask.
pub(super) fn asked(
    data: &Path,
    me: &str,
    app: &Path,
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Result<bool, Value> {
    let chat = crate::workers::place(data, me).0;
    let (_, turn) = level(data, me);
    // A no holds for its turn, whatever another worker of the chat was allowed since [D46].
    let denied = || {
        let no = lock(&ASKS).no.get(&(me.into(), app.into())).cloned();
        no.filter(|(t, _)| Some(t) == turn.as_ref())
            .map_or(Ok(()), |(_, why)| Err(refuse(&why)))
    };
    denied()?;
    if allowed(data, &chat, app) {
        return Ok(true);
    }
    let Some(turn) = &turn else {
        return Err(refuse(
            "At Ask the user is asked first, which needs a running turn.",
        ));
    };
    // Its card still up from before this call: told at once, its answer coming as a message.
    let mine = |c: &Card| c.session == me || c.waiters.iter().any(|w| w.0 == me);
    let up = |a: &Asks| (a.cards.values()).any(|c| c.chat == chat && c.app == app && mine(c));
    if up(&lock(&ASKS)) {
        join(data, me, turn, &chat, app)?;
        return Err(crate::cards::still(&format!(
            "Use {} on your Mac?",
            name(app)
        )));
    }
    // A worker's chat saved at Ask: raised while it waits, the worker's own level stays [D46].
    let chat_asked = chat != me && at(data, &chat, false).0;
    // The line moves on while the card is up [D907].
    holder::put_down(me);
    let call = Call::new(me, app);
    let start = Instant::now();
    let past = loop {
        denied()?;
        if chat_asked && !at(data, &chat, false).0 {
            raised(data, &chat, app);
        }
        if allowed(data, &chat, app) {
            break false;
        }
        if !super::super::on(data) {
            left(me, &|_| true, Some(app));
            return Err(refuse(super::OFF));
        }
        let (asks, now) = level(data, me);
        if !asks {
            left(me, &|_| true, Some(app));
            break true;
        }
        if now.as_ref() != Some(turn) {
            left(me, &|t| t == turn, Some(app));
            return Err(refuse("Stopped."));
        }
        if !here() || start.elapsed() >= crate::cards::WAIT {
            let question = format!("Use {} on your Mac?", name(app));
            return Err(crate::cards::waiting(
                &question,
                "on a yes, make this same call again.",
            ));
        }
        join(data, me, turn, &chat, app)?;
        thread::sleep(TICK);
    };
    drop(call);
    // The caller may have gone while the card was up; else it takes its turn in line again.
    if !here() {
        return Err(refuse("Stopped."));
    }
    holder::pick_up(data, me, rows, here)?;
    Ok(!past)
}

/// A call that waits: its session needs no message when the answer comes.
struct Call(String, PathBuf);

impl Call {
    fn new(me: &str, app: &Path) -> Call {
        lock(&ASKS).calls.push((me.into(), app.into()));
        Call(me.into(), app.into())
    }
}

impl Drop for Call {
    fn drop(&mut self) {
        let mut a = lock(&ASKS);
        if let Some(at) = a
            .calls
            .iter()
            .position(|c| (&c.0, &c.1) == (&self.0, &self.1))
        {
            a.calls.remove(at);
        }
    }
}

/// `me`'s turn waits on the chat's one card for `app`, raised in its thread if none is up.
fn join(data: &Path, me: &str, turn: &str, chat: &str, app: &Path) -> Result<(), Value> {
    // An earlier turn of its own waits on it no more.
    left(me, &|t| t != turn, Some(app));
    let waiter = (me.to_string(), turn.to_string());
    let born = born(data, chat);
    let id = {
        let mut a = lock(&ASKS);
        // Answered since this call last looked.
        let yes = a.yes.get(&(chat.into(), app.into())).copied();
        let no = a.no.get(&(me.into(), app.into()));
        if (yes.is_some() && yes == born) || no.is_some_and(|n| n.0 == turn) {
            return Ok(());
        }
        let mut cards = a.cards.values_mut();
        if let Some(card) = cards.find(|c| c.chat == chat && c.app == app) {
            if !card.waiters.contains(&waiter) {
                card.waiters.push(waiter);
            }
            return Ok(());
        }
        let id = new_id();
        let card = Card {
            data: data.into(),
            chat: chat.into(),
            app: app.into(),
            session: me.into(),
            waiters: vec![waiter],
            answering: false,
        };
        a.cards.insert(id.clone(), card);
        id
    };
    show(&id).map_err(|e| refuse(&format!("The user couldn't be asked: {e}")))
}

/// Whether card `id` is this daemon's.
pub(crate) fn ours(id: &str) -> bool {
    lock(&ASKS).cards.contains_key(id) || super::front::ours(id)
}

pub(super) fn new_id() -> String {
    format!("computer-{}", &adapters::uuid()[..8])
}

pub(super) fn note(data: &Path, session: &str, item: Value) -> io::Result<()> {
    let data_of = json!({"event": "computer", "item": item});
    owner::call(data, session, json!({"op": "note", "data": data_of})).map(drop)
}

/// The card, in its session's thread; gone again if it can't be.
fn show(id: &str) -> io::Result<()> {
    let (data, session, app) = match lock(&ASKS).cards.get(id) {
        Some(c) => (c.data.clone(), c.session.clone(), c.app.clone()),
        None => return Ok(()),
    };
    let path = shown(&app.to_string_lossy());
    #[cfg(windows)]
    let reason = format!("Use {} on your computer?", name(&app));
    #[cfg(not(windows))]
    let reason = format!("Use {} on your Mac?", name(&app));
    let request = json!({"id": id, "action": "computer", "outlives": true, "reason": reason,
        "body": format!("Reads, clicks and types in it for the rest of this chat.\n{path}"), "input": path});
    let shown = note(
        &data,
        &session,
        json!({"kind": "approval", "id": id, "request": request}),
    );
    if shown.is_err() {
        lock(&ASKS).cards.remove(id);
    }
    shown
}

/// `session`'s turns that `gone` says left wait no more, on `app`'s card or any; the card stays up.
fn left(session: &str, gone: &dyn Fn(&str) -> bool, app: Option<&Path>) {
    let mut a = lock(&ASKS);
    for c in (a.cards.values_mut()).filter(|c| app.is_none_or(|app| c.app == app)) {
        c.waiters.retain(|w| w.0 != session || !gone(&w.1));
    }
}

/// A turn of `session`'s ended: what it waited on goes, its no with it.
pub(super) fn ended(session: &str) {
    let data = {
        let a = lock(&ASKS);
        let waits = (a.cards.values())
            .find(|c| c.session == session || c.waiters.iter().any(|w| w.0 == session));
        waits.map(|c| c.data.clone())
    };
    let Some(data) = data else {
        return;
    };
    let session = session.to_string();
    // Its host is asked, so not on the daemon's own pass.
    thread::spawn(move || {
        let turn = level(&data, &session).1;
        left(&session, &|t| Some(t) != turn.as_deref(), None);
    });
}

/// Computer use was turned off: every yes goes, and every card.
pub(in crate::computer) fn forget() {
    super::front::forget();
    let cards = {
        let mut a = lock(&ASKS);
        a.yes.clear();
        std::mem::take(&mut a.cards)
    };
    for (id, c) in cards {
        let settled = json!({"kind": "resolved", "id": id});
        thread::spawn(move || note(&c.data, &c.session, settled));
    }
}

/// The chat went past Ask: its card for `app` is answered yes, for every turn that waits on it [C42].
fn raised(data: &Path, chat: &str, app: &Path) {
    let card = (lock(&ASKS).cards.iter())
        .find(|(_, c)| c.chat == chat && c.app == app)
        .map(|(id, c)| (id.clone(), c.session.clone()));
    if let Some((id, session)) = card {
        let _ = answered(data, &session, &id, &json!({"decision": "allow"}));
    }
}

/// The answer on card `request` of session `id`: a yes holds in its chat, a no for the turns that
/// waited, and a turn with no call waiting any more hears it as a message.
pub(crate) fn answered(data: &Path, id: &str, request: &str, control: &Value) -> io::Result<Value> {
    if super::front::ours(request) {
        return super::front::answered(data, id, request, control);
    }
    let allow = match control["decision"].as_str() {
        Some("allow") => true,
        Some("deny") => false,
        _ => return Ok(crate::control::refused("invalid", "decision".into())),
    };
    let pending = core::fold(&core::session_dir(data, id), true)?.fold;
    let pending = pending.kept.contains_key(request)
        || (pending.turns.first())
            .is_some_and(|t| t.asks.get(request).is_some_and(|r| r["to"].is_null()));
    let first = (lock(&ASKS).cards.get_mut(request))
        .filter(|c| pending && c.session == id)
        .map(|c| !std::mem::replace(&mut c.answering, true));
    let gone = || crate::control::refused("not_pending", Value::Null);
    let decision = match (first, allow) {
        (Some(true), true) => json!("approved"),
        (Some(true), false) => json!("denied"),
        (Some(false), _) => return Ok(gone()),
        // Left up by a daemon before this one, its call gone: nothing is allowed.
        (None, _) => Value::Null,
    };
    let settled = json!({"kind": "resolved", "id": request, "decision": decision});
    if let Err(e) = note(data, id, settled) {
        if let Some(c) = lock(&ASKS).cards.get_mut(request) {
            c.answering = false;
        }
        return Err(e);
    }
    let (app, why, heard) = {
        let mut a = lock(&ASKS);
        // Gone meanwhile, its turn over or computer use off: nothing is allowed.
        let Some(card) = first.and_then(|_| a.cards.remove(request)) else {
            return Ok(gone());
        };
        let app = name(&card.app);
        let why = format!(
            "{}. Nothing was done in {app}; don't reach it another way.",
            adapters::denied(control).trim_end_matches('.')
        );
        if allow && let Some(born) = born(data, &card.chat) {
            a.yes.insert((card.chat.clone(), card.app.clone()), born);
        }
        for (session, turn) in card.waiters.iter().filter(|_| !allow) {
            a.no.retain(|k, v| k.0 != *session || v.0 == *turn);
            let said = (turn.clone(), why.clone());
            a.no.insert((session.clone(), card.app.clone()), said);
        }
        let waits =
            |w: &&(String, String)| !(a.calls.iter()).any(|c| c.0 == w.0 && c.1 == card.app);
        let mut heard: Vec<(String, String)> = card.waiters.iter().filter(waits).cloned().collect();
        // No turn waits on it now: its own session hears it, as a turn of its own if need be.
        if card.waiters.is_empty() {
            heard.push((card.session.clone(), String::new()));
        }
        (app, why, heard)
    };
    let text = match allow {
        true => format!(
            "[decision] The user said yes: you may use {app} in this chat. Make the same call again now."
        ),
        false => format!("[decision] {why}"),
    };
    // Into the turn that runs, else one of its own.
    for (session, _) in heard {
        crate::control::tell(data, &session, &format!("{request}.{session}"), &text, true);
    }
    Ok(json!({"ok": true}))
}
