//! Who has the computer: one call or one `run` at a time, first come first served [D907]. A call
//! that finds it taken waits in line, a session's own second call too, up to a deadline inside its
//! shell's; and a session's numbers go stale once another acted in that app since its read.

use super::{SESSIONS, Sess, Words, asks, lock, refuse};
use serde_json::{Value, json};
use std::cell::Cell;
use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, LazyLock, Mutex};
use std::time::{Duration, Instant};

/// What a call in line or at the computer does: its app, window and step, for its row.
#[derive(Clone, Default)]
pub(super) struct Doing {
    app: String,
    window: String,
    step: String,
}

#[derive(Default)]
struct Line {
    next: u64,
    /// The call that has the computer: its ticket, session and what it does.
    now: Option<(u64, String, Doing)>,
    /// The calls waiting, in the order they came.
    waiting: Vec<(u64, String, Doing)>,
    /// Actions so far; each app's last, by pid, with its session; each session's last read.
    count: u64,
    acted: HashMap<i64, (String, u64)>,
    seen: HashMap<(String, i64), u64>,
    /// A session's calls in a row told someone is ahead.
    ahead: HashMap<String, u32>,
}

static LINE: LazyLock<Mutex<Line>> = LazyLock::new(Mutex::default);
static FREED: Condvar = Condvar::new();
/// The user's Test screen access has the computer until its capture is answered [C91].
static TESTING: AtomicBool = AtomicBool::new(false);

thread_local! {
    /// This thread's lease, its ticket, and how many calls deep: a run's steps take it again.
    static MINE: Cell<(u64, u32)> = const { Cell::new((0, 0)) };
}

/// The computer, for as long as this call holds it.
pub(super) struct Lease {
    me: String,
}

impl Drop for Lease {
    fn drop(&mut self) {
        let (ticket, depth) = MINE.get();
        MINE.set((ticket, depth.saturating_sub(1)));
        if depth <= 1 {
            MINE.set((0, 0));
            free(&self.me, ticket);
        }
    }
}

/// Lets the computer go once the last input of `ticket` can no longer land.
fn free(me: &str, ticket: u64) {
    crate::computer::settle();
    let mut l = lock(&LINE);
    if l.now.as_ref().is_some_and(|n| n.0 == ticket) {
        l.now = None;
        FREED.notify_all();
    }
    drop(l);
    nudge(me);
}

/// The sessions whose row changed here since the index last looked.
static POKED: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// Session `id`'s row shows the change on the daemon's next pass, which this wakes.
fn nudge(id: &str) {
    lock(&POKED).insert(id.into());
    crate::queue::wake::now();
}

/// The sessions whose place at the computer changed since this was last asked.
pub fn poked() -> BTreeSet<String> {
    std::mem::take(&mut lock(&POKED))
}

pub(in crate::computer) fn testing() -> bool {
    TESTING.load(Ordering::SeqCst)
}

/// Takes the computer for the user's test, under the line's lock, or says why not.
pub(in crate::computer) fn test_take(_rows: &dyn Fn() -> Vec<Value>) -> Result<(), &'static str> {
    let l = lock(&LINE);
    match l.now.is_some() || !l.waiting.is_empty() {
        true => Err("An agent is using the computer now. Test again in a moment."),
        false if TESTING.swap(true, Ordering::SeqCst) => {
            Err("Brigadier is testing screen access already.")
        }
        false => Ok(()),
    }
}

pub(in crate::computer) fn test_done() {
    TESTING.store(false, Ordering::SeqCst);
    FREED.notify_all();
}

/// A turn of `id`'s ended: its asks go; its calls let the computer go as they end [D907].
pub fn turn_ended(id: &str, _finished: u64) {
    asks::ended(id);
    lock(&LINE).ahead.remove(id);
}

/// The session whose call has the computer now.
pub(in crate::computer) fn holder() -> Option<String> {
    lock(&LINE).now.as_ref().map(|n| n.1.clone())
}

/// Session `id`'s place at the computer for its row: running or queued, with the app, window and
/// step in words; null when it has no call there.
pub fn shown(id: &str) -> Value {
    let l = lock(&LINE);
    let row = |state: &str, d: &Doing| json!({"state": state, "app": d.app, "window": d.window, "step": d.step});
    if let Some((_, _, d)) = l.now.as_ref().filter(|n| n.1 == id) {
        return row("running", d);
    }
    match l.waiting.iter().position(|w| w.1 == id) {
        Some(at) => {
            let mut r = row("queued", &l.waiting[at].2);
            r["ahead"] = (at + usize::from(l.now.is_some())).into();
            r
        }
        None => Value::Null,
    }
}

pub(in crate::computer) fn release_all() {
    lock(&SESSIONS).clear();
    let mut l = lock(&LINE);
    l.acted.clear();
    l.seen.clear();
}

/// What `s`'s call is about to do, as its row says it.
pub(super) fn doing(s: &Sess, step: String) -> Doing {
    let window = s.wins.iter().find(|w| w.0 == s.window);
    let mut step = step;
    if step.chars().count() > 60 {
        step = format!("{}…", step.chars().take(59).collect::<String>());
    }
    Doing {
        app: s.app.clone(),
        window: window.map_or(s.title.clone(), |w| w.1.clone()),
        step,
    }
}

/// `d`, for a `read` or `open` that names its app: that app, whose window isn't read yet.
pub(super) fn naming(mut d: Doing, w: &Words) -> Doing {
    if let (true, Some(app)) = (["read", "open"].contains(&w.verb), w.rest.first()) {
        d.app = app.to_string();
        d.window.clear();
    }
    d
}

/// The app `me`'s call named, once found: its row says it by name.
pub(super) fn found(me: &str, app: &str) {
    let mut l = lock(&LINE);
    if let Some(n) = l.now.as_mut().filter(|n| n.1 == me) {
        n.2.app = app.into();
    }
    drop(l);
    nudge(me);
}

/// Takes the computer for `me`'s call, waiting in line behind the calls before it, or says who is
/// ahead once its wait is over. A call that holds it already (a run's step) goes on.
pub(super) fn take(
    data: &Path,
    me: &str,
    what: Doing,
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Result<Lease, Value> {
    let lease = || Lease { me: me.into() };
    let (mine, depth) = MINE.get();
    let mut l = lock(&LINE);
    if let Some(now) = l.now.as_mut().filter(|n| mine != 0 && n.0 == mine) {
        if !what.step.is_empty() {
            now.2 = what;
            drop(l);
            nudge(me);
        }
        MINE.set((mine, depth + 1));
        return Ok(lease());
    }
    l.next += 1;
    let ticket = l.next;
    l.waiting.push((ticket, me.into(), what));
    drop(l);
    nudge(me);
    let start = Instant::now();
    let mut l = lock(&LINE);
    loop {
        let first = l.waiting.first().is_some_and(|w| w.0 == ticket);
        // A caller that went never gets it, even as it comes free.
        let gone = !here();
        if first && l.now.is_none() && !testing() && !gone {
            let (_, _, what) = l.waiting.remove(0);
            l.now = Some((ticket, me.into(), what));
            l.ahead.remove(me);
            break;
        }
        let why = match () {
            _ if gone => Some(Err(refuse("Stopped."))),
            _ if !super::super::on(data) => Some(Err(refuse(super::OFF))),
            _ if start.elapsed() >= crate::cards::WAIT => Some(Ok(())),
            _ => None,
        };
        if let Some(why) = why {
            l.waiting.retain(|w| w.0 != ticket);
            FREED.notify_all();
            let told = l.ahead.entry(me.into()).or_default();
            *told += u32::from(why.is_ok());
            let (twice, before) = (
                *told >= 2,
                l.waiting.iter().filter(|w| w.0 < ticket).count(),
            );
            let now = l.now.as_ref().map(|n| (n.1.clone(), n.2.clone()));
            drop(l);
            nudge(me);
            return Err(why
                .err()
                .unwrap_or_else(|| ahead(data, me, now, before, twice, rows)));
        }
        l = FREED
            .wait_timeout(l, Duration::from_millis(250))
            .map_or_else(|e| e.into_inner().0, |r| r.0);
    }
    drop(l);
    MINE.set((ticket, depth + 1));
    nudge(me);
    Ok(lease())
}

/// Who is ahead of `me`, said once its wait is over: the call at the computer, `before` more in
/// line; a worker told `twice` tells its lead.
fn ahead(
    data: &Path,
    me: &str,
    now: Option<(String, Doing)>,
    before: usize,
    twice: bool,
    rows: &dyn Fn() -> Vec<Value>,
) -> Value {
    if testing() {
        return refuse(
            "Not sent: the user is testing screen access in Settings. Make this same call again in a moment.",
        );
    }
    let who = match now {
        Some((id, d)) => {
            let r = (rows().into_iter())
                .find(|r| r["id"] == *id)
                .unwrap_or_default();
            let step = match d.step.is_empty() {
                true => String::new(),
                false => format!(", doing `{}` in {}", d.step, d.app),
            };
            format!(
                "{} in \"{}\" (session {id}){step}",
                r["backend"].as_str().unwrap_or("another agent"),
                r["title"].as_str().unwrap_or(&id)
            )
        }
        None => "the calls that came before yours".into(),
    };
    let more = match before {
        0 => String::new(),
        n => format!(
            ", and {n} more call{} wait before yours",
            if n == 1 { "" } else { "s" }
        ),
    };
    let mut text = format!(
        "Not sent: the computer is busy with {who}{more}. Nothing was done: make this same call again, it takes its turn in line."
    );
    let lead = crate::workers::link(data, me).map(|w| w.parent);
    if let Some(lead) = lead.filter(|_| twice) {
        text.push_str(&format!(
            " Told so twice: tell your lead with `brigadier send {lead} \"…\"` that the computer is busy, rather than ending your turn."
        ));
    }
    refuse(&text)
}

/// Lets the computer go while this call waits on the user (a card), so the line moves on.
pub(super) fn put_down(me: &str) {
    let (ticket, depth) = MINE.get();
    if ticket != 0 {
        MINE.set((0, depth));
        free(me, ticket);
    }
}

/// Takes it again after `put_down`, in line.
pub(super) fn pick_up(
    data: &Path,
    me: &str,
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Result<(), Value> {
    let (ticket, depth) = MINE.get();
    if ticket != 0 || depth == 0 {
        return Ok(());
    }
    let s = lock(&SESSIONS).get(me).cloned().unwrap_or_default();
    let lease = take(data, me, doing(&s, String::new()), rows, here)?;
    std::mem::forget(lease);
    MINE.set((MINE.get().0, depth));
    Ok(())
}

/// After `me`'s call on the app with `pid`: its numbers are fresh, and another session's go stale
/// once it acted there [D907].
pub(super) fn after(me: &str, verb: &str, pid: i64, done: &Result<String, Value>) {
    // shortcut: an error is taken as input sent by its words; upgrade once outcomes carry a field.
    let said = done.as_ref().err().and_then(|e| e["error"].as_str());
    let said = said.map(str::to_lowercase);
    let sent = said
        .is_none_or(|e| e.contains("unknown") || (e.contains("sent") && !e.contains("not sent")));
    if pid == 0 || !sent {
        return;
    }
    let mut l = lock(&LINE);
    l.count += 1;
    let at = l.count;
    if !["apps", "open", "read", "screenshot"].contains(&verb) {
        l.acted.insert(pid, (me.into(), at));
    }
    // A screenshot or the app list gives no numbers: they stay as stale as they were.
    if !["apps", "screenshot"].contains(&verb) {
        l.seen.insert((me.into(), pid), at);
    }
}

/// Refused when another session acted in `s`'s app since `me` last read it: its numbers are stale.
pub(super) fn fresh(me: &str, s: &Sess, w: &Words) -> Result<(), Value> {
    let numbered = ["click", "type", "scroll", "drag"].contains(&w.verb);
    if !numbered || w.values.contains_key("--at") || s.pid == 0 {
        return Ok(());
    }
    match stale(me, s.pid) {
        true => Err(refuse(&format!(
            "Not sent: another chat acted in {} since your last read, so your numbers may point elsewhere now: read it again.",
            s.app
        ))),
        false => Ok(()),
    }
}

/// Another session acted in the app with `pid` since `me` last read it.
pub(super) fn stale(me: &str, pid: i64) -> bool {
    let l = lock(&LINE);
    let seen = l.seen.get(&(me.to_string(), pid)).copied().unwrap_or(0);
    l.acted
        .get(&pid)
        .is_some_and(|(who, at)| who != me && *at > seen)
}
