//! Ask's yes for an app [D31]: at Ask, the first use of an app in a chat waits on one card in the
//! thread of the session that asks, and a yes holds for that app in that chat, its workers included.
//! Auto and Full never ask, whatever Auto's check said of a turn [D903, D70]. An app is the bundle
//! its process runs from, as the kernel says,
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
pub(super) use crate::cards::level;
use crate::cards::{self, Answer, Ask, Heard};
use brigadier_core as core;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

#[derive(Default)]
struct Asks {
    /// The apps each chat may use; the chat's birth, so an id made again inherits nothing.
    yes: HashMap<(String, PathBuf), u64>,
    /// What a session was told no to, for that turn.
    no: HashMap<(String, PathBuf), (String, String)>,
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
    // A worker's chat saved at Ask: raised while it waits, the worker's own level stays [D46].
    let chat_asked = chat != me && level(data, &chat).0;
    // One card for the app in the chat, whichever of its sessions ask.
    let key = json!(["use", chat, app]).to_string();
    let (of, path) = (name(app), shown(&app.to_string_lossy()));
    let device = if cfg!(windows) { "computer" } else { "Mac" };
    let ask = Ask {
        event: "computer",
        key: key.clone(),
        about: Value::Null,
        question: &format!("Use {of} on your {device}?"),
        request: json!({"body": format!("Reads, clicks and types in it for the rest of this chat.\n{path}"), "input": path}),
        then: "on a yes, make this same call again.",
        within: None,
        keep: {
            let (data, chat, app) = (data.to_path_buf(), chat.clone(), app.to_path_buf());
            Box::new(move |a, asked| kept(&data, &chat, &app, a, asked))
        },
    };
    // Whether it still asks, once no answer is needed.
    let over = || {
        if chat_asked && !level(data, &chat).0 {
            cards::passed(data, &key);
        }
        match () {
            _ if allowed(data, &chat, app) => Some(Ok(true)),
            _ if !super::super::on(data) => Some(Err(refuse(super::OFF))),
            _ => (!level(data, me).0).then_some(Ok(false)),
        }
    };
    let here = || here() && level(data, me).1.as_ref() == Some(turn);
    // The line moves on while the card is up [D907].
    holder::put_down(me);
    let asks = match cards::ask(data, me, ask, &over, &here).map_err(|e| refuse(&e))? {
        Heard::Said(a) if a.allow => true,
        Heard::Said(_) => {
            denied()?;
            return Err(refuse("Stopped."));
        }
        Heard::Over(asks) => asks?,
        Heard::Waiting(text) => return Err(text),
        Heard::Gone => return Err(refuse("Stopped.")),
    };
    // The caller may have gone while the card was up; else it takes its turn in line again.
    if !here() {
        return Err(refuse("Stopped."));
    }
    holder::pick_up(data, me, rows, &here)?;
    Ok(asks)
}

/// Keeps the user's answer for `app`: a yes for the chat, a no for the running turn of each session
/// that asked. What one hears of it.
fn kept(data: &Path, chat: &str, app: &Path, a: &Answer, asked: &[String]) -> String {
    let of = name(app);
    if a.allow {
        if let Some(born) = born(data, chat) {
            lock(&ASKS).yes.insert((chat.into(), app.into()), born);
        }
        let who = a.who();
        return format!(
            "{who} said yes: you may use {of} in this chat. Make the same call again now."
        );
    }
    let why = format!(
        "{}. Nothing was done in {of}; don't reach it another way.",
        a.denied()
    );
    for me in asked {
        if let Some(turn) = level(data, me).1 {
            let mut asks = lock(&ASKS);
            asks.no.retain(|k, v| k.0 != *me || v.0 == turn);
            asks.no
                .insert((me.clone(), app.into()), (turn, why.clone()));
        }
    }
    why
}

/// Computer use was turned off: every yes goes, and every card.
pub(in crate::computer) fn forget() {
    super::front::forget();
    lock(&ASKS).yes.clear();
    cards::withdraw("computer", &|_, _| true);
}
