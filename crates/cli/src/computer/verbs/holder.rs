//! Who has the computer: one call or one `run` at a time, first come first served [D907]. A call
//! that finds it taken waits in line, a session's own second call too, up to a deadline inside its
//! shell's; and a session's numbers go stale once another acted in that app since its read.

use super::{SESSIONS, Sess, asks, lock, refuse};
pub(super) use ends::begun;
pub(super) use stale::{after, fresh, stale};
pub(super) use words::{doing, naming};

mod ends;
mod stale;
mod words;
use brigadier_frames::log::now_ms;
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
    /// The app's bundle (its file on Windows), for its icon.
    path: String,
}

#[derive(Default)]
struct Line {
    next: u64,
    /// The call that has the computer: its ticket, session and what it does.
    now: Option<(u64, String, Doing)>,
    /// The calls waiting, in the order they came.
    waiting: Vec<(u64, String, Doing)>,
    /// Actions so far; each session's last act and last read in each app, by session and pid.
    count: u64,
    acted: HashMap<(String, i64), u64>,
    seen: HashMap<(String, i64), u64>,
    /// A session's calls in a row told someone is ahead.
    ahead: HashMap<String, u32>,
    /// This turn's last call of each session at the computer, and when its first came (ms): its
    /// Live work strip row stays between calls.
    used: HashMap<String, (Doing, u64)>,
    /// The sessions whose calls the user paused till Resume or their turn's end.
    paused: BTreeSet<String>,
}

static LINE: LazyLock<Mutex<Line>> = LazyLock::new(Mutex::default);
static FREED: Condvar = Condvar::new();
/// The user's Test screen access has the computer until its capture is answered [C91].
static TESTING: AtomicBool = AtomicBool::new(false);

thread_local! {
    /// This thread's lease, its ticket, and how many calls deep: a run's steps take it again.
    static MINE: Cell<(u64, u32)> = const { Cell::new((0, 0)) };
    /// This thread's run's deadline: a step the user paused never goes after it.
    static UNTIL: Cell<Option<Instant>> = const { Cell::new(None) };
}

/// The run on this thread ends at `until`, for its paused steps.
pub(super) fn deadline(until: Instant) {
    UNTIL.set(Some(until));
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
            UNTIL.set(None);
            stale::step_reset();
            free(&self.me, ticket);
        }
    }
}

/// Lets the computer go once the last input of `ticket` can no longer land.
fn free(me: &str, ticket: u64) {
    crate::computer::settle();
    // The app and window its call read: its row says them till its next call.
    let read = lock(&SESSIONS).get(me).map(|s| doing(s, String::new()));
    let mut l = lock(&LINE);
    if let Some(n) = l.now.take_if(|n| n.0 == ticket) {
        if let Some(u) = l.used.get_mut(&n.1) {
            u.0 = n.2;
            if let Some(r) = read.filter(|r| !r.app.is_empty()) {
                (u.0.app, u.0.window, u.0.path) = (r.app, r.window, r.path);
            }
        }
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
pub fn turn_ended(id: &str, finished: u64) {
    ends::ended(id, finished);
    asks::ended(id);
    crate::computer::cursor::rest(id);
    let mut l = lock(&LINE);
    l.ahead.remove(id);
    l.used.remove(id);
    l.paused.remove(id);
    FREED.notify_all();
    drop(l);
    nudge(id);
}

/// Evicts all computer-use state for a deleted session.
pub fn gone(id: &str) {
    turn_ended(id, u64::MAX);
    let mut l = lock(&LINE);
    l.acted.retain(|(s, _), _| s != id);
    l.seen.retain(|(s, _), _| s != id);
}

/// The user's Pause or Resume of `id`'s calls, from its Live work strip row: only while its turn
/// uses the computer.
pub fn pause(id: &str, on: bool) {
    let mut l = lock(&LINE);
    if !on {
        l.paused.remove(id);
    } else if l.used.contains_key(id) {
        l.paused.insert(id.into());
    }
    FREED.notify_all();
    drop(l);
    nudge(id);
}

/// While the user paused `me`'s calls, this one waits out of line, the computer put down, so the
/// line moves on; after the user's own pause's 50 s nothing is done [D910].
fn held(me: &str, here: &dyn Fn() -> bool) -> Result<(), Value> {
    let start = Instant::now();
    let late = || UNTIL.get().is_some_and(|u| Instant::now() >= u);
    let mut l = lock(&LINE);
    let was = l.paused.contains(me);
    while l.paused.contains(me) {
        // Stop pauses first, then ends the turn: what waits here is never sent.
        if !here() {
            return Err(refuse("Stopped."));
        }
        if start.elapsed() >= super::PAUSE_WAIT || late() {
            return Err(refuse(
                "Not sent: the user paused computer use in this chat; nothing was done. Try again later.",
            ));
        }
        if MINE.get().0 != 0 {
            drop(l);
            put_down(me);
            l = lock(&LINE);
            continue;
        }
        l = FREED
            .wait_timeout(l, Duration::from_millis(250))
            .map_or_else(|e| e.into_inner().0, |r| r.0);
    }
    // Its turn ended meanwhile, the user's Stop: a run's step waiting here never goes.
    match was {
        true if !l.used.contains_key(me) => Err(refuse("Stopped.")),
        true if late() => Err(refuse(
            "Not sent: the run's 100 s were up while the user paused computer use in this chat; nothing was done.",
        )),
        _ => Ok(()),
    }
}

/// Right before `me`'s driver call that acts: while the user paused it, it holds out of line as a
/// step's start does, till Resume, its turn's end or the pause's 50 s; the words when not sent.
pub(in crate::computer) fn hold(
    data: &Path,
    me: &str,
    here: &dyn Fn() -> bool,
) -> Result<(), String> {
    if !lock(&LINE).paused.contains(me) {
        return Ok(());
    }
    // shortcut: no strip rows here, so a line still busy at the deadline names its holder by
    // session id; pass the rows down if that's ever seen.
    (held(me, here).and_then(|_| pick_up(data, me, &Vec::new, here))).map_err(|e| {
        let e = e["error"].as_str().unwrap_or("Not sent.");
        e.trim_start_matches("Not sent: ").to_string()
    })
}

/// The session whose call has the computer now.
pub(in crate::computer) fn holder() -> Option<String> {
    lock(&LINE).now.as_ref().map(|n| n.1.clone())
}

/// Session `id`'s place at the computer for its row: running or queued, or paused by the user,
/// with the app, window and step in words and since when this turn uses it; between its calls,
/// its last; null when its turn has no call there.
pub fn shown(id: &str) -> Value {
    let l = lock(&LINE);
    // Its turn ended: no row, though a stopped call still lets the computer go.
    let Some(&(_, since)) = l.used.get(id) else {
        return Value::Null;
    };
    let paused = l.paused.contains(id);
    let row = |state: &str, d: &Doing| {
        let state = if paused { "paused" } else { state };
        json!({"state": state, "app": d.app, "window": d.window, "step": d.step, "path": d.path, "since": since})
    };
    if let Some((_, _, d)) = l.now.as_ref().filter(|n| n.1 == id) {
        return row("running", d);
    }
    match l.waiting.iter().position(|w| w.1 == id) {
        Some(at) => {
            let mut r = row("queued", &l.waiting[at].2);
            r["ahead"] = (at + usize::from(l.now.is_some())).into();
            r
        }
        // A paused one keeps its row, its Resume with it, before any app is known.
        // Between its calls: idle, its last app and window.
        None => match l.used.get(id).filter(|u| paused || !u.0.app.is_empty()) {
            Some((d, _)) => row("idle", d),
            None => Value::Null,
        },
    }
}

pub(in crate::computer) fn release_all() {
    lock(&SESSIONS).clear();
    let mut l = lock(&LINE);
    l.acted.clear();
    l.seen.clear();
}

/// An engine run's step `words`: its row says it, and it waits while the user paused this chat,
/// the computer put down, till `until`; false when it isn't sent.
pub(super) fn step(
    data: &Path,
    me: &str,
    s: &Sess,
    words: &[String],
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
    until: Instant,
) -> bool {
    stale::sending(me, s.pid);
    UNTIL.set(Some(until));
    let go = held(me, here).is_ok() && pick_up(data, me, rows, here).is_ok();
    stale::step(go && words[0] != "wait");
    // Its verb and target only, a name's spaces kept as one word: a typed text is never said.
    // `wait gone "X"` and `wait enabled "X"` wait for X, their second word.
    let kind = words[0] == "wait" && words.len() > 2 && ["gone", "enabled"].contains(&&*words[1]);
    let target: Vec<String> = (words.iter().skip(1).take(1 + kind as usize))
        .map(|t| t.replace(' ', "\u{a0}"))
        .collect();
    let d = doing(s, format!("{} {}", words[0], target.join(" ")));
    if let Some(n) = lock(&LINE).now.as_mut().filter(|n| go && n.1 == me) {
        n.2 = d;
    }
    nudge(me);
    go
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
    held(me, here)?;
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
    let ms = now_ms();
    l.used.entry(me.into()).or_insert((Doing::default(), ms));
    l.waiting.push((ticket, me.into(), what));
    drop(l);
    nudge(me);
    // It waits in line while its deadline leaves time for its work: a run till its end, a lone
    // call keeping 10 s of its 100 (the engine's) for its act.
    let until = (UNTIL.get().or_else(|| super::engine::UNTIL.get()))
        .unwrap_or_else(|| ends::began() + Duration::from_secs(90));
    let mut l = lock(&LINE);
    loop {
        // Paused in line: it steps out so the line moves on, and comes back at its end on Resume.
        if l.paused.contains(me)
            && let Some(at) = l.waiting.iter().position(|w| w.0 == ticket)
        {
            let w = l.waiting.remove(at);
            // Its row keeps the app it waits for, before any call of its ran.
            // Its row says the app and window it waits for, the window blank till it's read.
            if let Some(u) = l
                .used
                .get_mut(me)
                .filter(|u| u.0.app.is_empty() || !w.2.app.is_empty())
            {
                u.0 = w.2.clone();
            }
            FREED.notify_all();
            drop(l);
            nudge(me);
            held(me, here)?;
            l = lock(&LINE);
            l.waiting.push(w);
            drop(l);
            nudge(me);
            l = lock(&LINE);
            continue;
        }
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
            _ if Instant::now() >= until => Some(Ok(())),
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
                false => format!(", {} in {}", d.step, d.app),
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
    // Back in line, its row keeps the step it was at.
    let was = lock(&LINE).used.get(me).map(|u| u.0.clone());
    let s = lock(&SESSIONS).get(me).cloned().unwrap_or_default();
    let lease = take(
        data,
        me,
        was.unwrap_or_else(|| doing(&s, String::new())),
        rows,
        here,
    )?;
    std::mem::forget(lease);
    MINE.set((MINE.get().0, depth));
    Ok(())
}
