//! The front lane: a step the background refused before any input, because only an app in front
//! takes it, or a key the window showed nothing of in the background [D241], asks once per chat and app "Bring <app> to the front when a step needs it?" [D909].
//! A yes sends it with the driver's own foreground delivery while the user's keyboard and mouse are
//! still, then gives back the app the user had unless they chose another meanwhile; a no holds for
//! that chat and app. Only Ask asks [D70]; a night skips it only for Brigadier's test copies.
//! Never a drag: it would move the user's pointer. Kept in memory only. Keys, clicks or
//! scrolls of the user's while the app is in front would land in it, so the user's app is given
//! back at once, and the step isn't sent if it hadn't gone yet [D28].

use super::act::act;
#[cfg(not(windows))]
use super::act::{CLICK, MODIFIER};
#[cfg(not(windows))]
use super::apps::app_of;
use super::asks::{born, name, new_id, note, shown};
use super::open::{front, own};
use super::{BUSY, Sess, call, holder, lock, refuse};
use brigadier_core as core;
use serde_json::{Value, json};
use std::cell::Cell;
use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::thread;
use std::time::{Duration, Instant};
pub(super) use watch::{posting, untouched};

mod watch;

/// A card up in `session`'s thread for the chat's `app`, and how many calls wait on it.
struct Card {
    data: PathBuf,
    chat: String,
    app: PathBuf,
    session: String,
    waiting: u32,
}

#[derive(Default)]
struct Front {
    cards: HashMap<String, Card>,
    /// Each chat's answer for an app, with the chat's birth, so an id made again inherits nothing.
    said: HashMap<(String, PathBuf), (bool, u64)>,
}

static FRONT: LazyLock<Mutex<Front>> = LazyLock::new(Mutex::default);

thread_local! {
    /// A step is being sent in front now: a refusal of it goes back as it is.
    static IN_FRONT: Cell<bool> = const { Cell::new(false) };
    /// A paste is under way: no card, whose wait would keep the user's clipboard replaced.
    static NO_LANE: Cell<bool> = const { Cell::new(false) };
}

const TEST_COPY: &str = "sh.brigadier.dev";

/// Runs a Windows step in the front lane behind the chat's consent card and user-stillness watch.
#[cfg(windows)]
pub(super) fn run_in_front(
    data: &Path,
    me: &str,
    s: &mut Sess,
    no: Value,
    here: &dyn Fn() -> bool,
    send: &mut dyn FnMut(&mut Sess) -> Result<String, Value>,
) -> Result<String, Value> {
    lane(data, me, s, no, here, send)
}

/// A key the window showed nothing of in the background, sent again with the app in front.
pub(super) fn key(
    data: &Path,
    me: &str,
    s: &mut Sess,
    keys: &str,
    no: Value,
    here: &dyn Fn() -> bool,
) -> Result<String, Value> {
    let (tool, mut args) = super::act::key(s, me, keys)?;
    args["delivery_mode"] = "foreground".into();
    let line = format!("Pressed {keys}");
    lane(data, me, s, no, here, &mut |s| {
        act(data, me, s, &line, tool, args.clone(), here)
    })
}

/// A click on [n] its app refused in the background, nothing but the app over it: a real click
/// on its centre with the same `button`, with the app in front.
#[allow(clippy::too_many_arguments)]
pub(super) fn click(
    data: &Path,
    me: &str,
    s: &mut Sess,
    line: &str,
    n: u64,
    button: &Value,
    no: Value,
    here: &dyn Fn() -> bool,
) -> Result<String, Value> {
    lane(data, me, s, no, here, &mut |s| {
        let at = super::shot::drag(data, me, s, n, n, here)?;
        let mut args = json!({"pid": s.pid, "window_id": s.window, "x": at["from_x"], "y": at["from_y"],
            "session": me, "delivery_mode": "foreground"});
        if !button.is_null() {
            args["button"] = button.clone();
        }
        act(data, me, s, line, "click", args, here)
    })
}

/// A driver call the driver itself refused as impossible in the background, sent again in front.
#[allow(clippy::too_many_arguments)]
pub(super) fn again(
    data: &Path,
    me: &str,
    s: &mut Sess,
    line: &str,
    tool: &str,
    mut args: Value,
    no: Value,
    here: &dyn Fn() -> bool,
) -> Result<String, Value> {
    // Typing is never sent in front: its field was emptied first, and it'd stay so through a card.
    if ["drag", "type_text"].contains(&tool) || args.get("delivery_mode").is_some() {
        return Err(no);
    }
    args["delivery_mode"] = "foreground".into();
    lane(data, me, s, no, here, &mut |s| {
        // A menu is reached in front only once its window is.
        if tool == "invoke_menu" {
            raise(data, s, here)?;
        }
        act(data, me, s, line, tool, args.clone(), here)
    })
}

/// A menu item greyed while its app is behind, pressed again once its window is in front.
pub(super) fn menu(
    data: &Path,
    me: &str,
    s: &mut Sess,
    no: Value,
    here: &dyn Fn() -> bool,
    press: &mut dyn FnMut(&mut Sess) -> Result<String, Value>,
) -> Result<String, Value> {
    // Greyed with its app in front already is greyed for good: no card for it.
    if front(data, here) == Some(s.pid) {
        return Err(no);
    }
    lane(data, me, s, no, here, &mut |s| {
        raise(data, s, here)?;
        press(s)
    })
}

fn raise(data: &Path, s: &Sess, here: &dyn Fn() -> bool) -> Result<(), Value> {
    let args = json!({"pid": s.pid, "window_id": s.window});
    call(data, "bring_to_front", args, here).map(drop)
}

/// The step `send` does, once the chat said yes to `s`'s app in front and the user is still; `no`,
/// what the background said, where it can't be.
fn lane(
    data: &Path,
    me: &str,
    s: &mut Sess,
    no: Value,
    here: &dyn Fn() -> bool,
    send: &mut dyn FnMut(&mut Sess) -> Result<String, Value>,
) -> Result<String, Value> {
    if IN_FRONT.get() || NO_LANE.get() || s.window == 0 {
        return Err(no);
    }
    #[cfg(not(windows))]
    let app = app_of(s.pid)?;
    #[cfg(windows)]
    let app = super::still::windows_app(data, me, s.pid).map_err(refuse)?;
    let chat = crate::workers::place(data, me).0;
    let yes = match said(data, &chat, &app) {
        Some(yes) => yes,
        // Only Ask asks; Auto and Full bring it while the user is still [D70].
        None if !super::asks::level(data, me).0 || night_copy(data, &chat, &app) => true,
        None => {
            let was = covers(data, me, s, here);
            let yes = ask(data, me, &chat, &app, here)?;
            // A dialog that came up while the user was asked would take the step instead.
            if let Some((_, words)) = covers(data, me, s, here)
                .filter(|c| yes && Some(&c.0) != was.as_ref().map(|w| &w.0))
            {
                return Err(refuse(&format!(
                    "Not sent: the user said yes, but a dialog came up while they were asked, and the step would go to it.\n{words}"
                )));
            }
            // Its wait let the computer go: another chat may have acted there meanwhile.
            if yes && holder::stale(me, s.pid) {
                return Err(refuse(&format!(
                    "Not sent: the user said yes, but another chat acted in {} while they were asked, so your numbers may point elsewhere now: read it again, then make this call again.",
                    s.app
                )));
            }
            yes
        }
    };
    if !yes {
        let why = no["error"].as_str().unwrap_or("");
        return Err(refuse(&format!(
            "Not sent: {} would have to come to the front for this, and the user said no to that in this chat. {why}",
            s.app
        )));
    }
    // The user's app, looked up before their stillness is checked, not after; again if they moved.
    let (mut user, mut window) = watch::user_front(data, s.pid, here);
    // Only while the user's keyboard and mouse are still, anywhere.
    let start = Instant::now();
    while watch::idle_any(data, here) < BUSY {
        (user, window) = watch::user_front(data, s.pid, here);
        if start.elapsed() >= crate::cards::WAIT || !here() {
            return Err(refuse(&format!(
                "Not sent: {} would have to come to the front, and the user is typing or moving the mouse. Make this same call again in a moment.",
                s.app
            )));
        }
        thread::sleep(Duration::from_millis(250));
    }
    let since = Instant::now();
    IN_FRONT.set(true);
    let (done, early) = watch::sent(data, s, user, window.as_ref(), send);
    IN_FRONT.set(false);
    let back = match user {
        _ if !early.is_empty() => early,
        Some(p) => give_back(data, s, p, window, since),
        None => String::new(),
    };
    let with = |text: String| match text.split_once('\n') {
        _ if back.is_empty() => text,
        Some((first, rest)) => format!("{first} {back}\n{rest}"),
        None => format!("{text} {back}"),
    };
    match done {
        Ok(text) => Ok(with(text)),
        Err(mut e) => {
            if let Some(why) = e["error"].as_str() {
                e["error"] = with(why.to_string()).into();
            }
            Err(e)
        }
    }
}

/// What covers `s`'s window now, by what it is and in words with its controls: a native sheet or
/// dialog, else a dialog drawn in its page.
#[cfg(not(windows))]
fn covers(
    data: &Path,
    me: &str,
    s: &mut Sess,
    here: &dyn Fn() -> bool,
) -> Option<(String, String)> {
    let found = call(
        data,
        "get_window_state",
        super::window::state_args(s, me),
        here,
    )
    .ok();
    if let Some((cover, _)) = found.as_ref().and_then(super::page::sheet) {
        return Some((cover.lines().next().unwrap_or("").into(), cover));
    }
    s.page.as_ref()?;
    let snap = super::lane::snap(data, me, s, json!({}), here).ok()?;
    let key = snap.cover.clone()?;
    // Its controls are numbered as the caller may now use them, as a read would.
    super::lane::show(s, &snap);
    let secret = !s.secure.is_empty();
    let rows = (snap.ctls.iter().enumerate()).map(|(i, c)| c.row(i + 1, secret));
    Some((
        key.clone(),
        [key].into_iter().chain(rows).collect::<Vec<_>>().join("\n"),
    ))
}

#[cfg(windows)]
fn covers(_: &Path, _: &str, s: &mut Sess, _: &dyn Fn() -> bool) -> Option<(String, String)> {
    let popup = super::window::roles::popup(s.window)?;
    Some((
        popup.to_string(),
        "A dialog is covering the window. Answer it first, then read again.".into(),
    ))
}

/// The user's app `pid` back in front, unless they picked another since (a click, ⌘-Tab).
fn give_back(data: &Path, s: &Sess, pid: i64, window: Option<Value>, since: Instant) -> String {
    let always = || true;
    let came = format!("{} came to the front for it", s.app);
    let switched = watch::idle_switch(data) < since.elapsed().as_secs_f64();
    // shortcut: the driver puts back the app it found in front, which can undo a switch the user
    // made while it sent; upgrade if the driver reports the app the user picked meanwhile.
    match (front(data, &always) == Some(pid), switched) {
        (true, false) => return format!("({came}, and the user's app is back in front.)"),
        (true, true) => {
            return format!(
                "({came}; the user clicked or switched apps as it was sent, and their earlier app is in front again: tell the user, in case they meant another.)"
            );
        }
        (false, true) => {
            return format!(
                "({came}; the user switched apps meanwhile, so it stays as they have it.)"
            );
        }
        (false, false) => {}
    }
    match restore(data, pid, window.as_ref()) {
        true => format!("({came}, and the user's app is back in front.)"),
        false => format!("({came}, and the user's app couldn't be put back: tell the user.)"),
    }
}

/// The user's app `user` with its `window` back in front.
fn restore(data: &Path, user: i64, window: Option<&Value>) -> bool {
    window.is_some_and(|w| {
        let args = json!({"pid": user, "window": w});
        own(data, "restore", args, &|| true).is_ok_and(|b| b["restored"] == true)
    })
}

fn said(data: &Path, chat: &str, app: &Path) -> Option<bool> {
    let said = lock(&FRONT).said.get(&(chat.into(), app.into())).copied();
    said.filter(|s| Some(s.1) == born(data, chat)).map(|s| s.0)
}

/// A night skips the card only for what its user allowed: here Brigadier's test copies.
fn night_copy(data: &Path, chat: &str, app: &Path) -> bool {
    #[cfg(not(windows))]
    let copy = super::apps::bundle_id(app).as_deref() == Some(TEST_COPY);
    #[cfg(windows)]
    let copy = {
        let _ = (app, TEST_COPY);
        false
    };
    copy && core::overnight::load(&core::session_dir(data, chat)).night()
}

/// Waits on the chat's card for `app`, raised if none is up; the line moves on meanwhile.
fn ask(
    data: &Path,
    me: &str,
    chat: &str,
    app: &Path,
    here: &dyn Fn() -> bool,
) -> Result<bool, Value> {
    let question = format!("Bring {} to the front when a step needs it?", name(app));
    let born = born(data, chat);
    let up = {
        let mut f = lock(&FRONT);
        // Answered since the caller looked: under this lock, so no card goes up after its answer.
        let said = f.said.get(&(chat.into(), app.into())).copied();
        if let Some((yes, _)) = said.filter(|s| Some(s.1) == born) {
            return Ok(yes);
        }
        let card = (f.cards.iter_mut()).find(|(_, c)| c.chat == chat && c.app == app);
        match card {
            Some((_, c)) => {
                c.waiting += 1;
                None
            }
            None => {
                let id = new_id();
                let card = Card {
                    data: data.into(),
                    chat: chat.into(),
                    app: app.into(),
                    session: me.into(),
                    waiting: 1,
                };
                f.cards.insert(id.clone(), card);
                Some(id)
            }
        }
    };
    if let Some(id) = &up {
        let path = shown(&app.to_string_lossy());
        let request = json!({"id": id, "action": "computer", "outlives": true, "reason": question,
            "body": format!("A step it needs can't be done with {} behind your window. Yes brings it to the front for such steps in this chat, only while you aren't typing or moving the mouse, then gives back your app.\n{path}", name(app)), "input": path});
        if let Err(e) = note(
            data,
            me,
            json!({"kind": "approval", "id": id, "request": request}),
        ) {
            lock(&FRONT).cards.remove(id);
            return Err(refuse(&format!("The user couldn't be asked: {e}")));
        }
    }
    holder::put_down(me);
    let start = Instant::now();
    let answer = loop {
        if let Some(yes) = said(data, chat, app) {
            break Some(yes);
        }
        if !here() || start.elapsed() >= crate::cards::WAIT || !super::super::on(data) {
            break None;
        }
        thread::sleep(Duration::from_millis(500));
    };
    let mut f = lock(&FRONT);
    if let Some(c) = (f.cards.values_mut()).find(|c| c.chat == chat && c.app == app) {
        c.waiting -= 1;
    }
    drop(f);
    // The turn ended while the card was up: a yes stays the chat's, but this call sends nothing.
    if !here() {
        return Err(refuse("Stopped."));
    }
    let Some(yes) = answer else {
        return Err(crate::cards::waiting(
            &question,
            "on a yes, make this same call again.",
        ));
    };
    holder::pick_up(data, me, &Vec::new, here)?;
    Ok(yes)
}

/// `f` with the front lane shut: what the background refuses comes back as it is.
#[cfg(not(windows))]
pub(super) fn no_lane<T>(f: impl FnOnce() -> T) -> T {
    NO_LANE.set(true);
    let done = f();
    NO_LANE.set(false);
    done
}

/// This thread is sending a step with its app in front.
pub(super) fn in_front() -> bool {
    IN_FRONT.get()
}

pub(super) fn ours(id: &str) -> bool {
    lock(&FRONT).cards.contains_key(id)
}

/// The answer on card `request` of session `id`: kept for its chat and app; told as a message when
/// no call waits on it.
pub(super) fn answered(data: &Path, id: &str, request: &str, control: &Value) -> io::Result<Value> {
    let allow = match control["decision"].as_str() {
        Some("allow") => true,
        Some("deny") => false,
        _ => return Ok(crate::control::refused("invalid", "decision".into())),
    };
    let gone = || crate::control::refused("not_pending", Value::Null);
    if !(lock(&FRONT).cards.get(request)).is_some_and(|c| c.session == id) {
        return Ok(gone());
    }
    let decision = if allow { "approved" } else { "denied" };
    note(
        data,
        id,
        json!({"kind": "resolved", "id": request, "decision": decision, "by": control["by"]}),
    )?;
    let mut f = lock(&FRONT);
    let Some(card) = f.cards.remove(request) else {
        return Ok(gone());
    };
    if let Some(born) = born(data, &card.chat) {
        f.said
            .insert((card.chat.clone(), card.app.clone()), (allow, born));
    }
    drop(f);
    let app = name(&card.app);
    let text = match allow {
        true => format!(
            "[decision] The user said yes: {app} may come to the front when a step needs it in this chat. Make the same call again now."
        ),
        false => format!(
            "[decision] The user said no to bringing {app} to the front: a step that needs it isn't sent in this chat. Don't reach it another way."
        ),
    };
    if card.waiting == 0 {
        crate::control::tell(data, id, &format!("{request}.{id}"), &text, true);
    }
    Ok(json!({"ok": true}))
}

/// Computer use was turned off: every answer goes, and every card.
pub(super) fn forget() {
    let cards = {
        let mut f = lock(&FRONT);
        f.said.clear();
        std::mem::take(&mut f.cards)
    };
    for (id, c) in cards {
        let settled = json!({"kind": "resolved", "id": id});
        thread::spawn(move || note(&c.data, &c.session, settled));
    }
}
