//! Agents in the browser, `brigadier browser …` [D2026, D503, D516, D518]. The daemon pushes each
//! call to the app's page, which runs it on the tab's page and answers it (app/ui/src/browser/agent.ts).
//! A tab the user took over holds its calls; an action that asks the user waits on its card.

mod screen;
pub use screen::screen;
mod asks;
mod audit;
mod batch;
mod cards;
pub(crate) mod context;
mod devtools;
mod flight;
pub(crate) mod handoff;
mod keys;
mod parse;
mod secrets;
mod text;
mod user_data;

use crate::agent::refuse;
use brigadier_core as core;
use parse::{Words, words};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Condvar, LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

pub(crate) use cards::{answered, ours};
pub use devtools::kept_pdf;
use flight::Flying;
pub use flight::unless_acting;
pub(crate) use text::HELP;

/// The most the app may take over a call: the page's loads around it and its wait for the control.
const CALL_WAIT: Duration = Duration::from_secs(50);
/// How long a call on a tab the user took over waits for their Continue before it hears so.
const PAUSE_WAIT: Duration = Duration::from_secs(50);

/// A call the app hasn't answered yet: the connection it went to, and who waits.
type Waiting = (u64, Sender<Value>);

/// A read of a tab: `(gen, text, started_ms)`.
type LastRead = (u64, String, u64);

#[derive(Default)]
pub(super) struct Hub {
    /// The app's connections that run calls, with the chats each one's window shows.
    pub(super) pages: Mutex<Vec<(u64, Sender<String>, Vec<String>)>>,
    calls: Mutex<HashMap<String, Waiting>>,
    /// The tabs the user took over, with the agents whose calls wait on each for Continue.
    paused: Mutex<HashMap<String, Vec<String>>>,
    pause_changed: Condvar,
    /// How many times a tab was let go on, changed with `paused`.
    let_go: AtomicU64,
    /// The user's yes to a call until it goes through, by agent, tab and call: never written down.
    grants: Mutex<HashMap<(String, String, String), Value>>,
    /// Each agent's last read of each tab, by `(driver, tab)`.
    reads: Mutex<HashMap<(String, String), LastRead>>,
    /// The tab each agent works in now.
    tabs: Mutex<HashMap<String, String>>,
    /// The session whose tabs each agent worked in this turn, so its turn's end lets go of them all,
    /// a tab the user gave it too, and when its last call began (ms).
    owners: Mutex<HashMap<String, (String, u64)>>,
    /// Tabs a lead drives itself, by session: the user handed it back, or it opened a local address.
    drivable: Mutex<HashSet<(String, String)>>,
    /// The last browser action each agent ran, for lightweight inline coaching hints.
    last_action: Mutex<HashMap<String, String>>,
}

pub(super) static HUB: LazyLock<Hub> = LazyLock::new(Hub::default);

pub(super) fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Connection `conn` runs the agents' calls from now on, first those of `chats`, its window's.
pub fn page(conn: u64, out: Sender<String>, chats: Vec<String>) {
    let mut pages = lock(&HUB.pages);
    pages.retain(|(c, _, _)| *c != conn);
    pages.push((conn, out, chats));
}

/// The page that runs `owner`'s calls: its chat's window, else the newest.
pub(super) fn page_for(owner: &str) -> Option<(u64, Sender<String>)> {
    let pages = lock(&HUB.pages);
    let page = pages.iter().rfind(|p| p.2.iter().any(|chat| chat == owner));
    page.or(pages.last()).map(|(c, out, _)| (*c, out.clone()))
}

/// Connection `conn` went: what waits on it fails at once, the tabs paused from it go on, and
/// with no window left every paused tab goes with it.
pub fn leave(conn: u64) {
    let mut pages = lock(&HUB.pages);
    pages.retain(|(c, _, _)| *c != conn);
    lock(&HUB.calls).retain(|_, (c, _)| *c != conn);
    if pages.is_empty() {
        lock(&HUB.paused).clear();
        HUB.pause_changed.notify_all();
        handoff::ended();
    } else {
        drop(pages);
        handoff::closed(conn);
    }
}

/// The app's side: `browser answer <call> <json>`, the page's answer to a call, and
/// `browser <session> paused <tab> true|false [driver] [meta]`, the user's takeover and Continue (pause.ts).
pub(super) fn run(data: &Path, args: &[String]) -> std::io::Result<Value> {
    let arg = |i: usize| args.get(i).map_or("", String::as_str);
    match (arg(1), arg(2)) {
        ("answer", id) => {
            let answer = serde_json::from_str(arg(3)).unwrap_or(Value::Null);
            if let Some((_, to)) = lock(&HUB.calls).remove(id) {
                let _ = to.send(answer);
            }
        }
        (session, "paused") => {
            core::check_id(session)?;
            // The tab's agent's (arg 5) calls that now go on: with none, the app tells it (pause.ts).
            let waiting = set_paused(arg(3), arg(4) == "true");
            // Handed back (DevTools shutting says nothing): its lead drives it now.
            let back = serde_json::from_str::<Value>(arg(6)).is_ok_and(|m| m["status"] != "closed");
            if arg(4) != "true" && back {
                lock(&HUB.drivable).insert((session.to_string(), arg(3).to_string()));
            }
            let from = page_for(session).filter(|_| arg(4) == "true");
            handoff::by(arg(3), from.map(|(conn, _)| conn));
            handoff::noted(data, session, arg(3), arg(4) == "true", arg(6));
            let mine = waiting.iter().filter(|w| arg(5).is_empty() || *w == arg(5));
            return Ok(json!({"ok": true, "waiting": mine.count()}));
        }
        _ => return Err(std::io::Error::other(super::USAGE)),
    }
    Ok(json!({"ok": true}))
}

/// Pauses `tab` or lets it go on; whose calls waited on it.
fn set_paused(tab: &str, paused: bool) -> Vec<String> {
    let mut set = lock(&HUB.paused);
    let (changed, waiting) = match paused {
        true => (
            !set.contains_key(tab),
            set.entry(tab.to_string()).or_default().clone(),
        ),
        false => {
            HUB.let_go.fetch_add(1, Ordering::Relaxed);
            set.remove(tab).map_or((false, vec![]), |w| (true, w))
        }
    };
    if changed {
        HUB.pause_changed.notify_all();
    }
    waiting
}

/// Whether the user took `tab` over and hasn't pressed Continue.
pub fn paused(tab: &str) -> bool {
    lock(&HUB.paused).contains_key(tab)
}

/// Waits until `tab` isn't paused, `until` at the latest, or agent `me` went; false if it still is.
fn unpaused(tab: &str, me: &str, until: Instant, here: &dyn Fn() -> bool) -> bool {
    let mut set = lock(&HUB.paused);
    while let Some(waiting) = set.get_mut(tab) {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() || !here() {
            return false;
        }
        waiting.push(me.to_string());
        let step = left.min(Duration::from_secs(1));
        set = HUB
            .pause_changed
            .wait_timeout(set, step)
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .0;
        if let Some(waiting) = set.get_mut(tab)
            && let Some(at) = waiting.iter().position(|w| w == me)
        {
            waiting.remove(at);
        }
    }
    true
}

/// Sends `op` to the app's page and waits for its answer, the call's wait at most.
fn call(owner: &str, driver: &str, label: &str, op: &Value, here: &dyn Fn() -> bool) -> Value {
    let failed = |m: &str| json!({"result": "failed", "message": m});
    let Some((conn, out)) = page_for(owner) else {
        return failed("Brigadier's window isn't open, so its browser can't be used now.");
    };
    let id = brigadier_frames::system::uuid();
    let (to, answer) = mpsc::channel();
    lock(&HUB.calls).insert(id.clone(), (conn, to));
    let push =
        json!({"browser": {"id": id, "owner": owner, "driver": driver, "label": label, "op": op}});
    if out.send(push.to_string()).is_err() {
        lock(&HUB.calls).remove(&id);
        return failed("Brigadier's window closed before it answered.");
    }
    let until = Instant::now()
        + op["callWaitMs"]
            .as_u64()
            .map_or(CALL_WAIT, Duration::from_millis);
    loop {
        match answer.recv_timeout(Duration::from_millis(500)) {
            Ok(v) => return v,
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return failed("Brigadier's window closed before it answered.");
            }
            Err(_) if here() && Instant::now() < until => {}
            Err(_) => {
                lock(&HUB.calls).remove(&id);
                return failed("The page didn't answer in time; nothing more is known.");
            }
        }
    }
}

/// The session whose tabs an agent works in: a worker's are its thread's.
pub(super) fn owner(data: &Path, me: &str) -> String {
    crate::workers::link(data, me).map_or(me.to_string(), |l| l.parent)
}

/// Who the user sees drive a tab [D778]: the worker's name, or Brigadier for the session's own agent.
pub(crate) fn who(data: &Path, session: &str) -> String {
    crate::workers::link(data, session)
        .map(|l| l.title)
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| "Brigadier".into())
}

/// Offscreen thumbnail capture of an HTML mockup (`mockupCheck.ts`): `{ok, blank, errors, png}`.
/// `viewport`: `desktop`, `mobile`, a width in CSS pixels, or an agent's `{width, steps}`.
pub(crate) fn check(url: &str, viewport: Value) -> Value {
    let op = json!({"op": "check", "url": url, "viewport": viewport});
    call("", "", "mockup", &op, &|| true)
}

/// An agent's `brigadier browser …` for session `me`; `here` is false once the caller has gone.
pub fn agent(data: &Path, me: &str, args: &[String], here: &dyn Fn() -> bool) -> Value {
    let unread = args.iter().any(|a| a == "--dev-url"); // `$BROWSER`'s shim drops the answer.
    crate::relay::guides::carry(data, me, "browser", unread, || one(data, me, args, here))
}

fn one(data: &Path, me: &str, args: &[String], here: &dyn Fn() -> bool) -> Value {
    if let Some(reply) = context::handle(data, me, args, here) {
        return reply;
    }
    let Some(_flying) = Flying::start(me) else {
        return refuse("Your session's agent is being closed; nothing was done.");
    };
    let w = match words(args) {
        Ok(w) => w,
        Err(e) => return e,
    };
    if w.action == "help" || w.flags.contains("--help") {
        crate::relay::guides::mark(data, me, "browser");
        return json!({"ok": true, "text": HELP});
    }
    let spec = match core::load(data, me) {
        Ok(s) => s,
        Err(e) => return refuse(&e.to_string()),
    };
    let owner = owner(data, me);
    let level = spec.level.as_deref().unwrap_or("ask");
    if let Some(reply) = (secrets::handle(data, me, level, &w, here))
        .or_else(|| audit::handle(data, me, &w, here))
        .or_else(|| user_data::handle(data, me, &owner, level, &w, here))
        .or_else(|| devtools::handle(data, me, &w, here))
    {
        lock(&HUB.last_action).insert(me.to_string(), w.action.to_string());
        return reply;
    }
    let mut op = match asks::op(&w, me, &owner, level) {
        Ok(op) => op,
        Err(e) => return e,
    };
    // The app's renderer gates sign-ins and secrets by the driver's level.
    op["level"] = level.into();
    if w.action == "open" {
        if let Err(no) = user_data::open(data, me, &owner, level, &w, &mut op, here) {
            return no;
        }
        // The agent that tries a night's result never goes on in a page another left open.
        op["anew"] = crate::overnight::tries(data, me).into();
    }
    // `$BROWSER`'s open (core::agent's shim): a local page, and only while local links open here.
    if w.action == "open" && w.flags.contains("--dev-url") {
        let url = w.rest.first().copied().unwrap_or_default();
        if !core::agent::local_address(url) {
            return refuse(&format!("{url} isn't a local address."));
        }
        if crate::settings::get(data, "agent_browser") != "brigadier" {
            return refuse("Agents browse in the default browser (Settings › Browser).");
        }
    }
    let label = who(data, me);
    let tab = op["tab"].as_str().unwrap_or("").to_string();
    let key = asks::fingerprint(&op).map(|f| (me.to_string(), tab.clone(), f));
    // Asked first, the call goes on at the user's yes; if the page moved by then, it asks again.
    let mut next = None;
    // The user said yes on a card while this call waited: the agent hears it was asked.
    let mut asked = false;
    for _ in 0..3 {
        let mut sent = op.clone();
        // A yes the user gave this very call goes with it, taken: one yes lets one call through.
        let granted =
            (next.take()).or_else(|| key.as_ref().and_then(|k| lock(&HUB.grants).remove(k)));
        if let Some(g) = &granted {
            sent["approved"] = g.clone();
        }
        let result = held(&owner, me, &label, &sent, here);
        match result["result"].as_str() {
            Some("paused") => {
                if let (Some(k), Some(g)) = (key.clone(), granted) {
                    lock(&HUB.grants).entry(k).or_insert(g);
                }
            }
            Some("needsApproval") => {
                match asks::ask(data, me, &op, &result, key.clone(), granted, here) {
                    Ok(yes) => (asked, next) = (asked || yes.is_none(), yes),
                    Err(reply) => return reply,
                }
                continue;
            }
            _ => {}
        }
        let mut reply = text::reply(data, me, &w, &op, result);
        lock(&HUB.last_action).insert(me.to_string(), w.action.to_string());
        match reply["text"].as_str().filter(|_| asked) {
            Some(t) => {
                reply["text"] =
                    format!("The user was asked first, on a card, and said yes.\n{t}").into()
            }
            // `--json`: the same, as a field.
            None if asked && reply["action"].is_string() => reply["userSaidYes"] = true.into(),
            None => {}
        }
        return reply;
    }
    refuse(
        "The page kept asking for the user's yes again; nothing more was done. Read it and try once more.",
    )
}

/// Runs `op` on its tab, except on a tab the user took over: there it waits for their Continue,
/// the pause's wait at most, then hears `paused`. A call whose agent went never reaches the tab.
fn held(owner: &str, me: &str, label: &str, op: &Value, here: &dyn Fn() -> bool) -> Value {
    let until = Instant::now() + PAUSE_WAIT;
    let tab_of = |id: &str| id.split('/').next().unwrap_or(id).to_string();
    let on = op["tab"].as_str().unwrap_or("");
    let mut tab = tab_of(on);
    let at = brigadier_frames::log::now_ms();
    lock(&HUB.owners).insert(me.to_string(), (owner.to_string(), at));
    let (mut close, ask) = (op["op"] == "close", op["op"] == "ask");
    loop {
        // Handing a tab to the user never waits on their Continue: it is how they get it.
        if !close && !ask && !tab.is_empty() && !unpaused(&tab, me, until, here) {
            let target = if on.is_empty() { tab.as_str() } else { on };
            lock(&HUB.tabs).insert(me.to_string(), target.to_string());
            return json!({"result": "paused", "tab": target});
        }
        let let_go = HUB.let_go.load(Ordering::Relaxed);
        let result = call(owner, me, label, op, here);
        close = false;
        if result["result"] == "paused" && !ask && Instant::now() < until && here() {
            let paused_tab = tab_of(result["tab"].as_str().unwrap_or(&tab));
            if !paused_tab.is_empty() {
                tab = paused_tab;
                let mut set = lock(&HUB.paused);
                if HUB.let_go.load(Ordering::Relaxed) == let_go {
                    set.entry(tab.clone()).or_default();
                }
            }
            continue;
        }
        if let Some(t) = result["tab"]
            .as_str()
            .filter(|_| result["result"] != "closed")
        {
            lock(&HUB.tabs).insert(me.to_string(), t.to_string());
            if op["op"] == "open" && core::agent::local_address(op["url"].as_str().unwrap_or("")) {
                lock(&HUB.drivable).insert((me.to_string(), tab_of(t)));
            }
        }
        // A tab the user closed is gone from the app (agent.ts): it isn't the agent's last one.
        if (result["message"].as_str()).is_some_and(|m| m.starts_with("There is no tab ")) {
            forget(&tab);
        }
        return result;
    }
}

/// The tab an agent's call is on: `--tab`, else the one it worked in last.
fn tab_of(w: &Words, me: &str) -> Result<String, Value> {
    match w.values.get("--tab") {
        Some(t) => Ok(t.to_string()),
        None => lock(&HUB.tabs).get(me).cloned().ok_or_else(|| {
            refuse("You have no tab yet: open one with `brigadier browser open <url>`.")
        }),
    }
}

/// Whether lead `me`'s call (`args`) is on a tab it drives itself (`drivable`).
pub(crate) fn drivable(me: &str, args: &[String]) -> bool {
    let named = (args.iter().position(|a| a == "--tab")).and_then(|i| args.get(i + 1).cloned());
    let Some(tab) = named.or_else(|| lock(&HUB.tabs).get(me).cloned()) else {
        return false;
    };
    let tab = tab.split('/').next().unwrap_or("").to_string();
    lock(&HUB.drivable).contains(&(me.to_string(), tab))
}

/// Row `row`'s tabs after a daemon pass, and whether its turn ended since `was`, the last pass's end,
/// running and archived. A worker can stop with no new finish (its host went), or archive after its
/// turn; a top-level tab waits for Done. What a worker resumed since `looked` (ms) did stays.
pub fn row_seen(
    row: &Value,
    was: Option<&(Value, bool, Option<u64>)>,
    end: &Value,
    looked: u64,
) -> bool {
    let id = row["id"].as_str().unwrap_or("");
    let ended = was.map(|w| &w.0) != Some(end);
    let (running, archived) = (row["running"] == true, row["archived"].as_u64());
    let finished = row["finished"].as_u64().unwrap_or(0);
    let worker_ended = !row["worker"].is_null()
        && (archived.is_some() && was.and_then(|w| w.2) != archived
            || !running && (!ended || finished == 0) && was.is_some_and(|w| w.1));
    if worker_ended {
        turn_ended(id, archived.unwrap_or(looked));
    } else if ended && (was.is_some() || !running) {
        turn_ended(id, finished);
    }
    ended
}

/// Session `me`'s turn ended: it lets go of the tabs it worked in (agent.ts), which stay open in
/// its group, as Claude in Chrome's do [D894 D901]. `finished` is when it ended (ms): the daemon
/// may hear of it late, and what its next turn did since stays.
pub fn turn_ended(me: &str, finished: u64) {
    lock(&HUB.reads).retain(|(by, _), (_, _, at)| by != me || *at > finished);
    let owner = {
        let mut owners = lock(&HUB.owners);
        if owners.get(me).is_some_and(|(_, at)| *at > finished) {
            return;
        }
        owners.remove(me)
    };
    let Some((owner, _)) = owner else {
        return;
    };
    let Some((_, out)) = page_for(&owner) else {
        return;
    };
    let op = json!({"op": "end"});
    let push = json!({"browser": {"id": "", "owner": owner, "driver": me, "label": "", "op": op}});
    let _ = out.send(push.to_string());
}

/// Session `me` was rewound: drop stale cards, read diffs, and waits without unpausing other sessions' tabs.
pub fn rewound(me: &str) {
    cards::gone(me);
    lock(&HUB.reads).retain(|(by, _), _| by != me);
    lock(&HUB.last_action).remove(me);
    let mut paused = lock(&HUB.paused);
    for waiting in paused.values_mut() {
        waiting.retain(|w| w != me);
    }
    HUB.pause_changed.notify_all();
}

/// Session `me` was deleted: its tabs close (agent.ts), so an id made again finds none.
pub fn gone(me: &str) {
    rewound(me);
    lock(&HUB.grants).retain(|(by, _, _), _| by != me);
    lock(&HUB.tabs).remove(me);
    lock(&HUB.drivable).retain(|(by, _)| by != me);
    let target = lock(&HUB.owners).remove(me).map(|(o, _)| o);
    let route = target.as_deref().unwrap_or(me);
    let Some((_, out)) = page_for(route) else {
        return;
    };
    let op = json!({"op": "gone"});
    let push = json!({"browser": {"id": "", "owner": route, "driver": me, "label": "", "op": op}});
    let _ = out.send(push.to_string());
}

/// The tab closed, or its page moved on: its last read goes.
fn forget(tab: &str) {
    cards::closed(tab);
    lock(&HUB.reads).retain(|(_, t), _| t != tab);
    lock(&HUB.grants).retain(|(_, t, _), _| t != tab);
    lock(&HUB.tabs).retain(|_, t| t.split('/').next() != Some(tab));
    lock(&HUB.drivable).retain(|(_, t)| t != tab);
}
