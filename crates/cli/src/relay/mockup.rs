//! `brigadier mockup` [D2055, D2056, D2058, D2067]: the lead's card offering a mockup of a big UI
//! change before it's built, the workers its Yes starts on the user's "Write code" job [D555], one
//! per variant, each drawing in its own tab of the mockup's tab group, and each worker's reports of
//! its variant and of the real screen, kept in its `mockup.json`.

use crate::agent::refuse;
use crate::{owner, workers};
use brigadier_core::{self as core, adapters};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Sender};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

mod start;
mod tab;
mod which;
pub(crate) use start::{begin, open};
pub(crate) use tab::run as app;

/// How long the offer waits for the pick; a later one still counts, told to the agent as a message.
const ANSWER_WAIT: Duration = Duration::from_secs(300);
pub(crate) const LETTERS: [&str; 3] = ["A", "B", "C"];
/// Each variant's agent's own direction, so three drawn at once don't come out alike.
const TAKES: [&str; 3] = [
    "the most direct take on the change",
    "a bolder rethink of it",
    "the most minimal take on it",
];
const YES_3: &str = "Yes, 3 variants";
const YES_1: &str = "Yes, just 1";
pub(crate) const SKIP: &str = "Skip, build it";
/// The longest --title, so the group's label and the rows hold it.
const TITLE_MAX: usize = 36;
const REUSE: &str = "Reuse the other build";

/// An offer waiting on the user: its session, the change and its short title, the mockup it may
/// reuse (session, worker), and the call that waits for the pick.
struct Card {
    session: String,
    what: String,
    title: String,
    reuse: Option<(String, String)>,
    waiter: Option<Sender<String>>,
}

static CARDS: LazyLock<Mutex<HashMap<String, Card>>> = LazyLock::new(Mutex::default);
/// One write of a `mockup.json` at a time: the workers' reports and the tabs' notes and Use.
static WRITING: Mutex<()> = Mutex::new(());

fn file(data: &Path, wid: &str) -> PathBuf {
    core::session_dir(data, wid).join("mockup.json")
}

/// Session `session` reuses the mockup worker `wid` is of: its tabs there close too when a worker goes.
fn shown_in(data: &Path, wid: &str, session: &str) {
    let _one = WRITING.lock().unwrap();
    for w in members(data, wid) {
        let Some(mut m) = state(data, &w) else {
            continue;
        };
        if !m["shown"].is_array() {
            m["shown"] = json!([]);
        }
        let shown = m["shown"].as_array_mut().expect("made an array above");
        if !shown.iter().any(|s| s == session) {
            shown.push(session.into());
            let _ = workers::write_json(&file(data, &w), &m);
        }
    }
}

/// The other sessions reusing worker `wid`'s mockup.
pub(crate) fn shown(data: &Path, wid: &str) -> Vec<String> {
    let m = state(data, wid).unwrap_or_default();
    (m["shown"].as_array().into_iter().flatten())
        .filter_map(|s| s.as_str().map(String::from))
        .collect()
}

/// Worker `wid`'s variant of a mockup, if it draws one.
pub(crate) fn state(data: &Path, wid: &str) -> Option<Value> {
    workers::read_json(&file(data, wid))
}

/// The workers of the mockup worker `wid` draws a variant of, one per variant, A first: the first
/// names the mockup, its tab group and its chat row.
pub(crate) fn members(data: &Path, wid: &str) -> Vec<String> {
    let m = (state(data, wid).or_else(|| start::early(wid))).unwrap_or_default();
    let all: Vec<String> = (m["workers"].as_array().into_iter().flatten())
        .filter_map(|w| w.as_str().map(String::from))
        .collect();
    if all.is_empty() {
        vec![wid.into()]
    } else {
        all
    }
}

/// The tab group mockup worker `wid`'s tabs are of, its first worker; none if it draws no mockup.
pub(crate) fn group(data: &Path, wid: &str) -> Option<String> {
    (state(data, wid).or_else(|| start::early(wid))).map(|_| members(data, wid).swap_remove(0))
}

/// The variant's newest round is drawn: it's the user's move.
pub(crate) fn all_in(m: &Value) -> bool {
    m["drawn"] == true
}

/// A variant worker's brief after the change [D2056, D2059]: one fixture page from the repo's own
/// components with fake data, served from its own folder, drawn live in its browser tab.
fn brief(what: &str, letter: usize, count: usize) -> String {
    let l = LETTERS[letter];
    let others = match count {
        1 => String::new(),
        _ => format!(
            " Other agents draw the other variants ({}) at the same time, each in its own folder: yours is {}.",
            (LETTERS[..count].iter().filter(|o| **o != l))
                .copied()
                .collect::<Vec<_>>()
                .join(", "),
            TAKES[letter]
        ),
    };
    format!(
        "{what}\n\n[mockup] You draw variant {l} of the user's mockup of this change, before it is built.{others} Build it as a fixture page from this repo's own components with fake data, served by the project's dev server run from your own folder on a free port; a plain HTML page only when the project has no dev server. Keep the fixture code apart from the app's real screens, and change no real screen yet. The user watches you draw in your browser tab, so first, before the page's real content, serve a stub page (its heading is enough) and put it there: `brigadier mockup --doing \"Drawing the layout\" --url <its url>`. Then build it out in place in small saved edits, a part at a time (the layout, then each part), so the dev server's hot reload shows each one land live; look at it with `brigadier browser` as you go. Before each step, tell the user in a few words what it is, so the tab doesn't sit silent: `brigadier mockup --doing \"Starting the dev server\"`. Once the page works, report it, with its screenshot (a PNG) if you can take one: `brigadier mockup --name \"<a name of two words or so>\" --why \"<one line: what it tries>\" --url <its page> --shot <png>`. The user's notes on it come as messages: redraw it as asked and report it again. Use tells you to wire it in."
    )
}

/// `brigadier mockup …` for session `me`: a mockup worker's report, else the lead's offer.
pub(super) fn run(
    data: &Path,
    me: &str,
    what: Option<&str>,
    value: &dyn Fn(&str) -> Option<String>,
    here: &dyn Fn() -> bool,
) -> Value {
    if state(data, me).is_some() {
        return report(data, me, value).unwrap_or_else(|e| refuse(&e.to_string()));
    }
    if let Some(letter) = value("--use") {
        return which::use_(data, me, letter.trim(), value).unwrap_or_else(|e| refuse(&e));
    }
    let reports = ["--name", "--why", "--url", "--shot", "--real", "--doing"];
    if reports.iter().any(|k| value(k).is_some()) {
        return refuse("Only a mockup worker reports variants.");
    }
    if crate::overnight::of(data, me).is_some() {
        return refuse("The user is away overnight: decide the look yourself and build it.");
    }
    let Some(what) = what.map(str::trim).filter(|w| !w.is_empty()) else {
        return refuse("`brigadier mockup` needs the change, in quotes.");
    };
    if workers::link(data, me).is_some() {
        return refuse(
            "Only the user's own chat offers a mockup. Say in your result that this change wants one.",
        );
    }
    // It names the tab, the worker, the card and the rows.
    let title = match value("--title").map(|t| core::title::clean(&t)) {
        None => core::title::from(what),
        Some(Ok(t)) if t.chars().count() <= TITLE_MAX => t,
        Some(_) => return refuse("--title takes two or three words."),
    };
    let reuse = match value("--reuse") {
        Some(s) => match which::one(data, &s, value("--of"), false) {
            Ok(w) => Some((s, w)),
            Err(e) => return refuse(&e),
        },
        None => None,
    };
    offer(data, me, what, title, reuse, here)
}

/// The card, Yes, 3 / Yes, 1 / Skip [D2067], with Reuse when another session drew it [D2055],
/// and the wait for its pick; what the pick did comes back.
fn offer(
    data: &Path,
    me: &str,
    what: &str,
    title: String,
    reuse: Option<(String, String)>,
    here: &dyn Fn() -> bool,
) -> Value {
    let id = format!("mockup-{}", &adapters::uuid()[..8]);
    let mut options = vec![
        json!({"label": YES_3, "description": "Three takes, each drawn in its own tab"}),
        json!({"label": YES_1, "description": "Cheaper: one take"}),
        json!({"label": SKIP, "description": "No mockup. The change goes straight in."}),
    ];
    if let Some((_, w)) = &reuse {
        let title = state(data, w).map_or(Value::Null, |m| m["title"].clone());
        options.push(json!({"label": REUSE,
            "description": format!("Opens {}'s mockup, from your other session", title.as_str().unwrap_or("its"))}));
    }
    let item = json!({"text": what, "options": options, "recommended": 0, "multiSelect": false});
    // `held`: its card offers only these answers, no words of the user's and no Skip of its own.
    let request = json!({"id": id, "title": "Want a mockup first?", "items": [item], "held": true});
    let (to, answer) = mpsc::channel();
    let card = Card {
        session: me.into(),
        what: what.into(),
        title,
        reuse,
        waiter: Some(to),
    };
    CARDS.lock().unwrap().insert(id.clone(), card);
    let note = json!({"event": "mockup", "phase": "asked", "id": id, "request": request});
    if let Err(e) = owner::call(data, me, json!({"op": "note", "data": note})) {
        CARDS.lock().unwrap().remove(&id);
        return refuse(&format!("The user couldn't be asked: {e}"));
    }
    let until = Instant::now() + ANSWER_WAIT;
    while here() && Instant::now() < until {
        if let Ok(text) = answer.recv_timeout(Duration::from_millis(500)) {
            return json!({"ok": true, "text": text});
        }
    }
    if let Some(card) = CARDS.lock().unwrap().get_mut(&id) {
        card.waiter = None;
    }
    json!({"ok": true, "text": "No pick yet: the card stays up and the pick comes as a message. End your turn; don't build the change or ask about it until then."})
}

/// The user's pick on offer `request` of session `id`: Yes starts the mockup's workers, Skip says
/// build it, Reuse opens the other session's mockup. The call that asked hears it, else a message.
pub(crate) fn answered(data: &Path, id: &str, request: &str, choice: &str) -> io::Result<Value> {
    let mut cards = CARDS.lock().unwrap();
    let Some(card) = cards.get(request).filter(|c| c.session == id) else {
        drop(cards);
        settle(data, id, request, choice)?;
        return Ok(json!({"ok": false, "error": "gone",
            "message": "Brigadier restarted since this was asked. Ask the agent again."}));
    };
    let reuse = card.reuse.clone().filter(|_| choice == REUSE);
    if ![YES_3, YES_1, SKIP].contains(&choice) && reuse.is_none() {
        return Ok(
            json!({"ok": false, "error": "invalid", "message": "Pick one of the card's answers."}),
        );
    }
    let card = cards.remove(request).expect("checked above");
    drop(cards);
    settle(data, id, request, choice)?;
    let text = match (choice, reuse) {
        (SKIP, _) => format!(
            "The user skipped the mockup of {}: build the change now.",
            card.title
        ),
        (_, Some((s, w))) => {
            let title = state(data, &w).map_or(Value::Null, |m| m["title"].clone());
            let all = members(data, &w);
            open(data, id, &all, true);
            shown_in(data, &w, id);
            format!(
                "The user reuses the mockup session {s} already drew of this ({}): it opened in a tab group here. Its variants' code is on its workers' branches ({}); the variant the user picks there with Use is wired into {s}'s branch by its worker. Don't build the change yourself.",
                title.as_str().unwrap_or("its mockup"),
                all.join(", ")
            )
        }
        _ => {
            let count = if choice == YES_1 { 1 } else { 3 };
            start::start(data, id, &card.what, &card.title, count)
        }
    };
    if let Some(waiter) = &card.waiter
        && waiter.send(text.clone()).is_ok()
    {
        return Ok(json!({"ok": true}));
    }
    // A turn that ended takes it as its next message.
    let text = format!("[decision] {text}");
    let _ = crate::control::steer_as(data, id, &text, &Value::Null, None, "system", false);
    Ok(json!({"ok": true}))
}

/// The card shows its answer and stops waiting on the user.
fn settle(data: &Path, id: &str, request: &str, choice: &str) -> io::Result<()> {
    let note = json!({"event": "mockup", "phase": "answered", "id": request, "choice": choice});
    owner::call(data, id, json!({"op": "note", "data": note})).map(|_| ())
}

/// A variant worker's report: its step, its variant drawn, or the real screen once the pick is
/// wired in.
fn report(data: &Path, me: &str, value: &dyn Fn(&str) -> Option<String>) -> io::Result<Value> {
    let no = |m: String| Ok(refuse(&m));
    let _one = WRITING.lock().unwrap();
    let mut m = state(data, me).unwrap_or_default();
    // What it does now, shown while it works: alone, or with the report it goes with.
    if let Some(line) = value("--doing").filter(|d| !d.trim().is_empty()) {
        m["doing"] = line.trim().into();
        if value("--name").is_none() && value("--real").is_none() {
            // A first stub's page, before it's drawn: its tab opens on it, to watch it take shape.
            let stub = value("--url").filter(|u| web(u));
            if let Some(u) = &stub {
                m["url"] = u.as_str().into();
            }
            workers::write_json(&file(data, me), &m)?;
            if let (Some(u), Some(l)) = (&stub, workers::link(data, me)) {
                let _ = crate::tabs::mockup::page(data, &l.parent, me, u);
            }
            return Ok(json!({"ok": true, "text": "The user sees it in your tab."}));
        }
    }
    if let Some(url) = value("--real") {
        if !web(&url) {
            return no(format!(
                "--real takes the real screen's http(s) address, not {url:?}."
            ));
        }
        m["real"] = url.into();
        news(data, me, &mut m);
        workers::write_json(&file(data, me), &m)?;
        return Ok(json!({"ok": true, "text": "The user sees the real screen is built."}));
    }
    let Some(name) = value("--name").filter(|n| !n.trim().is_empty()) else {
        return no("--name gives the variant a short name the user picks it by.".into());
    };
    let url = value("--url");
    if let Some(u) = url.as_ref().filter(|u| !web(u)) {
        return no(format!(
            "--url takes the page's http(s) address in your dev server, not {u:?}."
        ));
    }
    let round = m["round"].as_u64().unwrap_or(1);
    let letter = m["letter"].as_str().unwrap_or("A").to_string();
    let shot = match value("--shot") {
        Some(p) => Some(keep_shot(data, me, &p, round, &letter)?),
        None => None,
    };
    if url.is_none() && shot.is_none() {
        return no("Give its page with --url, or at least its screenshot with --shot.".into());
    }
    (m["name"], m["why"], m["drawn"]) = (name.trim().into(), value("--why").into(), true.into());
    if url.is_some() {
        m["url"] = url.clone().into();
    }
    if shot.is_some() {
        m["shot"] = shot.into();
    }
    news(data, me, &mut m);
    workers::write_json(&file(data, me), &m)?;
    ready(data, me);
    // A tab with no page yet opens on it.
    if let (Some(u), Some(l)) = (&url, workers::link(data, me)) {
        let _ = crate::tabs::mockup::page(data, &l.parent, me, u);
    }
    Ok(json!({"ok": true, "text": format!("Variant {letter} shows in the user's tab.")}))
}

/// Every variant is drawn: the lead hears it quietly with its next input, once per state of the
/// rounds [D560].
fn ready(data: &Path, me: &str) {
    let (Some(l), all) = (workers::link(data, me), members(data, me)) else {
        return;
    };
    let states: Vec<Value> = all.iter().filter_map(|w| state(data, w)).collect();
    if !states.iter().all(all_in) {
        return;
    }
    let rounds: Vec<String> = states.iter().map(|m| m["round"].to_string()).collect();
    let title = states[0]["title"].as_str().unwrap_or("the mockup");
    let text = format!(
        "The mockup {title} ({}) has every variant drawn: the user picks one with Use in its tab, or sends notes on one to redraw it. Nothing for you to do; the pick goes to that variant's worker, and its result comes to you once it's built.",
        all.join(", ")
    );
    let key = format!("mockup-ready-{}", rounds.join("-"));
    let _ = workers::told_notice(data, &l.parent, &all[0], &key, &text);
}

/// The mockup has news for the user, a variant drawn or its pick built: the lead's row's dot, till
/// the user sees it [D560].
fn news(data: &Path, me: &str, m: &mut Value) {
    let now = brigadier_frames::log::now_ms();
    m["news"] = now.into();
    if let Some(l) = workers::link(data, me) {
        let dir = core::session_dir(data, &l.parent);
        let _ = core::write_atomic(&dir.join("news"), now.to_string().as_bytes());
    }
}

fn web(url: &str) -> bool {
    let u = url.trim().to_ascii_lowercase();
    u.starts_with("http://") || u.starts_with("https://")
}

/// A variant's screenshot, kept as one of the worker's attachments so the phone loads it as any
/// attachment [D2059]; its address back.
fn keep_shot(data: &Path, me: &str, from: &str, round: u64, letter: &str) -> io::Result<String> {
    let spec = core::load(data, me)?;
    let from = Path::new(&spec.cwd).join(from);
    let png = fs::read(&from)
        .ok()
        .filter(|b| b.starts_with(b"\x89PNG"))
        .ok_or_else(|| {
            io::Error::other(format!(
                "--shot takes a PNG file; {} isn't one.",
                from.display()
            ))
        })?;
    let id = format!("mockup-{round}-{letter}");
    let to = spec.dir.join("attachments").join(&id);
    fs::create_dir_all(&to)?;
    core::write_atomic(&to.join(format!("{letter}.png")), &png)?;
    // A variant reported again is another address, so no page keeps its old picture.
    let at = brigadier_frames::log::now_ms();
    Ok(format!("/attachment/{me}/{id}?v={at}"))
}
