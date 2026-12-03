//! What an agent runs as `brigadier computer …` [D902]: a read is one window's accessibility tree
//! as numbered rows; an action answers whether it worked and, from Cua's own `since` read, only
//! what changed; a screenshot is a file. Background input only, so the user keeps their pointer and
//! keyboard and no app comes to the front [D909]. One session at a time [D907]; at Ask the user says
//! yes to each app once a chat [D31], and the block list holds at every level [D903]; an action waits
//! while the user is in its app [D910].

mod act;
#[cfg(windows)]
mod actions_windows;
mod apps;
pub(super) mod asks;
mod calls;
mod diff;
mod engine;
mod front;
#[cfg(not(windows))]
mod help;
mod holder;
mod lane;
#[cfg(windows)]
pub(crate) use actions_windows::HELP;
#[cfg(not(windows))]
pub(crate) use help::HELP;
mod open;
mod page;
mod run;
mod save;
pub(super) mod shot;
pub(super) mod still;
mod tree;
mod typing;
mod web;
mod window;

use super::{Fail, HUB, lock, tool};
use crate::agent::refuse;
pub use act::{ANY, idle};
use act::{act, key, need, token};
use apps::{apps, find, menu_path};
pub(super) use calls::timed;
use calls::{UNLOGGED, call, cap, sent};
use holder::{doing, take};
pub(super) use holder::{holder, release_all, test_done, test_take, testing};
pub use holder::{poked, shown, turn_ended};
use open::press;
use serde_json::{Value, json};
use shot::{drag, screenshot};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use web::web_page;
use window::read;

/// How many rows a read gives, and how deep; `--full` gives more.
const ROWS: (u64, u64) = (300, 12);
const FULL: (u64, u64) = (2000, 25);
/// The user is in the app when its window is in front and they gave input this recently [D910].
const BUSY: f64 = 2.0;
const PAUSE_WAIT: std::time::Duration = std::time::Duration::from_secs(50);
const SECURE: &str = "AXSecureTextField";

/// A session's window: the app, the read the numbers belong to and which rows are password fields.
#[derive(Clone, Default)]
struct Sess {
    pid: i64,
    app: String,
    window: u64,
    snapshot: String,
    secure: HashSet<u64>,
    /// Each control's frame on screen, for a drag.
    frames: HashMap<u64, [f64; 4]>,
    /// Each control's whole value: `type` reads its text back there.
    values: HashMap<u64, String>,
    /// The controls as the last read had them, for what a diff can't hold.
    controls: Vec<diff::Control>,
    /// The browser's address bar, by number: `type --submit` checks it took the url.
    address: Option<u64>,
    /// The web page's frame, as the last read had it: actions inside it go to `brigadier browser`.
    web: Option<[f64; 4]>,
    /// Menu items by number, by name: a menu open in its own window is out of the driver's reach.
    items: HashMap<u64, String>,
    /// The rows were renumbered since the last whole read.
    moved: bool,
    query: Option<String>,
    full: bool,
    /// Its actions are steps of a `run`, which reads once at its end.
    batch: bool,
    /// The last screenshot's window and hash, and whether an action changed the window since.
    shot: Option<(u64, String)>,
    changed: bool,
    #[cfg(windows)]
    windows_capture: Option<(u64, [f64; 4], [f64; 2])>,
    /// The app's windows (id, title) just before the last action.
    wins: Vec<(u64, String)>,
    /// The window's title at the last read, for the session's row.
    title: String,
    /// The window's page, as the page lane last read it: its controls go there.
    page: Option<lane::Page>,
}

pub(super) const OFF: &str =
    "Computer use is off: ask the user to turn it on in Settings › Computer use.";

static SESSIONS: LazyLock<Mutex<HashMap<String, Sess>>> = LazyLock::new(Mutex::default);

struct Words<'a> {
    verb: &'a str,
    rest: Vec<&'a str>,
    values: HashMap<&'a str, &'a str>,
    flags: HashSet<&'a str>,
}

fn words(args: &[String]) -> Result<Words<'_>, Value> {
    let mut w = Words {
        verb: args.get(1).map_or("help", String::as_str),
        rest: vec![],
        values: HashMap::new(),
        flags: HashSet::new(),
    };
    let mut it = args.iter().skip(2).map(String::as_str);
    while let Some(a) = it.next() {
        match a {
            "--window" | "--query" | "--pages" | "--stdin" | "--at" | "--region" => {
                let v = it
                    .next()
                    .ok_or_else(|| refuse(&format!("{a} needs a value.")))?;
                w.values.insert(a, v);
            }
            "--full" | "--menus" | "--double" | "--right" | "--submit" | "--json" | "--help" => {
                w.flags.insert(a);
            }
            _ if a.starts_with("--") => {
                return Err(refuse(&format!(
                    "`{a}` isn't an option of `brigadier computer {}`. `brigadier computer --help` lists them.",
                    w.verb
                )));
            }
            _ => w.rest.push(a),
        }
    }
    Ok(w)
}

pub fn agent(
    data: &Path,
    me: &str,
    args: &[String],
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Value {
    let w = match words(args) {
        Ok(w) => w,
        Err(e) => return e,
    };
    if ["help", "--help"].contains(&w.verb) || w.flags.contains("--help") {
        return json!({"ok": true, "text": HELP});
    }
    still::begin(data, me);
    let _ = calls::spent(); // MEASURE
    let t0 = std::time::Instant::now(); // MEASURE
    // What the launch watch saw since, said once.
    let verb = match w.verb {
        "run" => run::run(data, me, &w, rows, here),
        _ => verb(data, me, &w, rows, here),
    };
    let verb = verb.map(|t| format!("{t}\n(MEASURE {} ms total; {})", t0.elapsed().as_millis(), calls::spent()));
    let verb = verb.map(|text| match open::notes(me) {
        n if n.is_empty() => text,
        n => format!("{n}\n{text}"),
    });
    match verb {
        // JSON keeps the words under `result`: a reply with `text` prints as plain text.
        Ok(text) if w.flags.contains("--json") => json!({"ok": true, "result": cap(&text)}),
        Ok(text) => json!({"ok": true, "text": cap(&text)}),
        Err(e) => e,
    }
}

/// What `brigadier computer` does, as its calls log names them.
pub(crate) const VERBS: [&str; 11] = [
    "run",
    "apps",
    "open",
    "read",
    "click",
    "type",
    "key",
    "scroll",
    "drag",
    "menu",
    "screenshot",
];

fn verb(
    data: &Path,
    me: &str,
    w: &Words,
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Result<String, Value> {
    let verb = VERBS.iter().find(|v| **v == w.verb).copied().unwrap_or("");
    UNLOGGED.set(Some((
        brigadier_core::session_dir(data, me).join("computer"),
        verb,
    )));
    let done = checked(data, me, w, rows, here);
    if done.is_ok() {
        sent();
    }
    UNLOGGED.set(None);
    done
}

fn checked(
    data: &Path,
    me: &str,
    w: &Words,
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Result<String, Value> {
    if !VERBS.contains(&w.verb) {
        return Err(refuse(&format!(
            "`brigadier computer {}` isn't a command. `brigadier computer --help` lists them.",
            w.verb
        )));
    }
    if !super::on(data) {
        return Err(refuse(OFF));
    }
    super::fetch::need(data, here).map_err(|e| refuse(&e))?; // first: a failed call never holds it
    let s = lock(&SESSIONS).get(me).cloned().unwrap_or_default();
    let step = format!("{} {}", w.verb, w.rest.join(" "));
    let what = holder::naming(doing(&s, step.trim().into()), w);
    let _lease = take(data, me, what, rows, here)?;
    let done = leased(data, me, w, rows, here);
    let pid = lock(&SESSIONS).get(me).map_or(0, |s| s.pid);
    holder::after(me, w.verb, pid, &done);
    done
}

/// A call that has the computer.
fn leased(
    data: &Path,
    me: &str,
    w: &Words,
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Result<String, Value> {
    need(data, w.verb == "screenshot" || w.verb == "drag")?;
    let mut s = lock(&SESSIONS).get(me).cloned().unwrap_or_default();
    holder::fresh(me, &s, w)?;
    let n = |i: usize| -> Result<u64, Value> {
        (w.rest
            .get(i)
            .and_then(|r| r.trim_matches(['[', ']']).parse().ok()))
        .ok_or_else(|| {
            refuse(&format!(
                "`brigadier computer {}` needs a control's number from your last read.",
                w.verb
            ))
        })
    };
    // In the page: a control inside its frame, or a key that isn't a ⌘ or ⌃ shortcut, as those
    // reach the browser itself (⌘Q, ⌘L, ⌘T).
    // A page the lane read is all page: its numbers aren't accessibility's.
    let inside = |n: u64| {
        if s.page.is_some() {
            return true;
        }
        let (Some(f), Some(p)) = (s.frames.get(&n), s.web) else {
            return false;
        };
        let (x, y) = (f[0] + f[2] / 2.0, f[1] + f[3] / 2.0);
        x >= p[0] && x <= p[0] + p[2] && y >= p[1] && y <= p[1] + p[3]
    };
    let acts = match w.verb {
        "key" => !(w.rest.first()).is_some_and(|k| k.contains("cmd+") || k.contains("ctrl+")),
        "click" | "type" | "scroll" | "drag" => n(0).is_ok_and(inside),
        _ => false,
    };
    if let Some(no) = (acts && s.pid != 0)
        .then(|| web_page(data, me, &s.app, s.address.is_some()))
        .flatten()
    {
        return Err(refuse(&no));
    }
    asks::check(data, me, w, &s, rows, here)?;
    holder::fresh(me, &s, w)?; // again: a card's wait let the computer go meanwhile
    #[cfg(windows)]
    if let Some(action) = actions_windows::dispatch(data, me, &mut s, w, &n, here) {
        return action.inspect(|_| {
            lock(&SESSIONS).insert(me.to_string(), s);
        });
    }
    // A page the lane read takes a run and its steps alone, through the engine [engine.rs].
    if s.page.is_some()
        && ["run", "click", "type", "scroll", "key", "menu", "drag"].contains(&w.verb)
        && !w.values.contains_key("--at")
    {
        let steps: Vec<Vec<String>> = match w.verb {
            "run" => w.rest.iter().map(|t| run::split(t)).collect(),
            _ => vec![(std::iter::once(&w.verb).chain(&w.rest).chain(w.flags.iter().filter(|f| **f != "--json")))
                .map(|t| t.to_string())
                .collect()],
        };
        let stdin = w.values.get("--stdin").map(|t| t.to_string());
        let text = engine::run(data, me, &mut s, &steps, stdin, rows, here);
        lock(&SESSIONS).insert(me.to_string(), s);
        return match text.starts_with("Not sent:") {
            true => Err(refuse(&text)),
            false => Ok(text),
        };
    }
    let text = match w.verb {
        "apps" => apps(data, here)?,
        "open" => open::open(data, me, &mut s, w, rows, here)?,
        "read" => {
            if !w.rest.is_empty() {
                let (pid, app) = find(data, &w.rest.join(" "), here)?;
                holder::found(me, &app);
                asks::gate(data, me, pid, rows, here)?;
                // The same app keeps its session's window: naming it again moves nothing.
                if pid != s.pid {
                    s = Sess {
                        pid,
                        app,
                        ..Sess::default()
                    };
                }
            } else if s.pid == 0 {
                return Err(refuse("Name the app: brigadier computer read Mail."));
            }
            read(data, me, &mut s, w, here)?
        }
        "screenshot" => screenshot(data, me, &mut s, w.values.get("--region").copied(), here)?,
        _ if s.pid == 0 => {
            return Err(refuse(
                "Name the app first: brigadier computer read <app>, or open <app>.",
            ));
        }
        // Menus and key equivalents go to the app's menu bar by pid, window or not [D928]: Cua's
        // background key events never reach a native app's menus, and its menu needs a window.
        "menu" => {
            let path = menu_path(w)?;
            let (what, cua) = match path.len() {
                1 => (json!({"path": path}), ("", Value::Null)),
                _ => {
                    let args = json!({"pid": s.pid, "window_id": s.window, "path": path});
                    (json!({"path": path}), ("invoke_menu", args))
                }
            };
            press(data, me, &mut s, what, cua, w, here)?
        }
        // A native app in the background gets a key equivalent as its menu item, in the window
        // named, as only that works.
        "key" => match key(&s, me, w.rest.first().copied().unwrap_or(""))? {
            (name, args) if s.window != 0 && !s.snapshot.is_empty() => {
                if window::chromium(data, s.pid, here) {
                    let no = act::no_keys(&s, &format!("{} not sent", w.rest[0]));
                    return front::key(data, me, &mut s, w.rest[0], no, here);
                }
                let line = format!("Pressed {}", w.rest[0]);
                if let Some(no) = save::scripted(data, &s, &args, here) {
                    return Err(refuse(&format!("{line}: not sent. {no}")));
                }
                act(data, me, &mut s, &line, name, args, here)?
            }
            _ => {
                return Err(refuse(&format!(
                    "{} has no window for keys to go to: pick a menu item instead, `brigadier computer menu \"File > New\"` opens a window in most apps (`brigadier computer read {}` lists its menus).",
                    s.app, s.app
                )));
            }
        },
        _ if s.window == 0 || s.snapshot.is_empty() => {
            return Err(refuse(&format!(
                "{} has no window read to act in. `brigadier computer read {}` reads it, or lists its menus when it has no window.",
                s.app, s.app
            )));
        }
        // A point of the last screenshot (proposed): pixel clicks crash Chromium's pages (Cua #7292).
        "click" if w.values.contains_key("--at") => {
            let at: Vec<f64> = (w.values["--at"].split(','))
                .filter_map(|v| v.trim().parse().ok())
                .collect();
            let [x, y] = at[..] else {
                return Err(refuse(
                    "--at takes X,Y in your last screenshot's pixels: click --at 120,48",
                ));
            };
            if window::chromium(data, s.pid, here) {
                return Err(refuse(&format!(
                    "{} is built on Chromium, where a click on a point can crash the page: click a control's number from a read.",
                    s.app
                )));
            }
            let args = json!({"x": x, "y": y, "pid": s.pid, "window_id": s.window, "session": me});
            act(
                data,
                me,
                &mut s,
                &format!("Clicked at {x},{y}"),
                "click",
                args,
                here,
            )?
        }
        "click" => {
            let n = n(0)?;
            let mut args = json!({"element_token": token(&s, n), "pid": s.pid, "window_id": s.window, "session": me});
            if w.flags.contains("--right") {
                args["button"] = "right".into();
            }
            // On an element, the driver's click ignores a count: a double click is its own tool.
            let tool = match w.flags.contains("--double") {
                true => "double_click",
                false => "click",
            };
            match act(
                data,
                me,
                &mut s,
                &format!("Clicked [{n}]"),
                tool,
                args,
                here,
            ) {
                Err(e)
                    if e.to_string().contains("element_outside_target_window")
                        && s.items.contains_key(&n) =>
                {
                    let name = s.items[&n].clone();
                    press(
                        data,
                        me,
                        &mut s,
                        json!({"path": [name]}),
                        ("", Value::Null),
                        w,
                        here,
                    )?
                }
                r => r?,
            }
        }
        "type" => typing::type_into(data, me, &mut s, w, n(0)?, here)?,
        "scroll" => {
            let n = n(0)?;
            let way = w
                .rest
                .get(1)
                .copied()
                .filter(|d| ["up", "down", "left", "right"].contains(d))
                .ok_or_else(|| refuse("Say which way: up, down, left or right."))?;
            let pages: u64 = w
                .values
                .get("--pages")
                .and_then(|p| p.parse().ok())
                .unwrap_or(1)
                .clamp(1, 10);
            let args = json!({"element_token": token(&s, n), "pid": s.pid, "window_id": s.window, "direction": way, "by": "page", "amount": pages, "session": me});
            act(
                data,
                me,
                &mut s,
                &format!("Scrolled [{n}] {way}"),
                "scroll",
                args,
                here,
            )?
        }
        // A background drag kills hardened Electron apps (Cua #6258).
        "drag" if window::chromium(data, s.pid, here) => {
            return Err(refuse(&format!(
                "{} is built on Chromium or Electron, where a background drag can crash it: use its menus or keys, or ask the user.",
                s.app
            )));
        }
        "drag" => {
            let (from, to) = (n(0)?, n(1)?);
            let args = drag(data, me, &s, from, to, here)?;
            act(
                data,
                me,
                &mut s,
                &format!("Dragged [{from}] onto [{to}]"),
                "drag",
                args,
                here,
            )?
        }
        _ => unreachable!(),
    };
    lock(&SESSIONS).insert(me.to_string(), s);
    Ok(text)
}

/// The sessions that used the computer since it was turned on.
pub(super) fn known() -> Vec<String> {
    lock(&SESSIONS).keys().cloned().collect()
}

fn said(f: Fail) -> Value {
    match f {
        Fail::NotSent(why) => refuse(&why),
        Fail::Unknown => {
            refuse("Sent, but no answer came in time: the outcome is unknown. Read again.")
        }
    }
}
