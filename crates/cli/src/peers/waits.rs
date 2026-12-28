//! A session's waits on another [D333]: a `--wait` message's answer, or the end a `wait` is for.
//! Each is saved by its message's id (`peers/waits/<id>.json` of who waits), so no shell or turn
//! holds it. Only an answer that names that message (`--reply <id>`), or the end of the session
//! waited on, settles it, and that comes as a message. A shell may hold on for it a short while.

use super::{DONE, HOPS, In, Out, all, note, path, save};
use crate::{agent, queue, relay, workers};
use brigadier_core as core;
use brigadier_frames::log;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

/// The longest a shell holds for an answer, in seconds: longer would block its turn.
pub(crate) const HOLD: u64 = 60;
/// The longest a worker's result waits for what it ended its turn to wait on: a wait's old limit.
const REPORT_MS: u64 = 600_000;
/// How often the daemon looks whether a session waited on ended.
const LOOK: Duration = Duration::from_secs(2);

#[derive(Serialize, Deserialize, Clone, Default)]
struct Wait {
    mid: String,
    me: String,
    to: String,
    hop: u64,
    at: u64,
    /// Whether it's for the answer to message `mid`; else for `to`'s end alone.
    sent: bool,
}

#[derive(Default)]
struct Waits {
    open: BTreeMap<String, Wait>,
    /// Those a shell holds for now, and what came for it.
    live: BTreeMap<String, Option<String>>,
    looked: Option<Instant>,
    looking: bool,
}

static WAITS: Mutex<Option<Waits>> = Mutex::new(None);

/// The waits, read from disk at the daemon's first use.
fn with<T>(data: &Path, f: impl FnOnce(&mut Waits) -> T) -> T {
    let mut waits: MutexGuard<Option<Waits>> = WAITS.lock().unwrap_or_else(|e| e.into_inner());
    f(waits.get_or_insert_with(|| {
        let saved = (core::ids(data).into_iter()).flat_map(|id| all::<Wait>(data, &id, "waits"));
        Waits {
            open: saved.map(|w| (w.mid.clone(), w)).collect(),
            ..Default::default()
        }
    }))
}

fn add(data: &Path, w: Wait) -> io::Result<()> {
    save(data, &w.me, "waits", &w.mid, &w)?;
    with(data, |all| all.open.insert(w.mid.clone(), w));
    Ok(())
}

/// `me`'s message `out` waits for its answer from here on.
pub(super) fn sent(data: &Path, me: &str, out: &Out) {
    let w = Wait {
        mid: out.mid.clone(),
        me: me.into(),
        to: out.to.clone(),
        hop: out.hop,
        at: out.at,
        sent: true,
    };
    if let Err(e) = add(data, w) {
        eprintln!("brigadierd: a wait of {me}: {e}");
    }
}

/// `me` waits for `to` to stop working: once, however often it asks. Its id. A chain of these
/// stops as one of messages does [D2034].
pub(crate) fn end_of(data: &Path, me: &str, to: &str) -> io::Result<String> {
    if let Some(mid) = with(data, |all| bare(all, me, to)) {
        return Ok(mid);
    }
    let f = core::fold(&core::session_dir(data, me), true)?.fold;
    let hop = (f.turn.as_ref()).map_or(0, |t| super::hop_of(data, me, &t.id)) + 1;
    if hop > HOPS {
        return Err(io::Error::other(
            "Stopped: this exchange between sessions reached 8 hops. End your turn: it goes on with the user.",
        ));
    }
    let mid = format!(
        "w{}",
        brigadier_frames::system::uuid()[..13].replace('-', "")
    );
    let w = Wait {
        mid: mid.clone(),
        me: me.into(),
        to: to.into(),
        hop,
        at: log::now_ms(),
        sent: false,
    };
    add(data, w).map(|()| mid)
}

fn bare(all: &Waits, me: &str, to: &str) -> Option<String> {
    let mut open = all.open.values();
    open.find(|w| !w.sent && w.me == me && w.to == to)
        .map(|w| w.mid.clone())
}

/// `me` just saw that `to` stopped: its wait for that ends with nothing more to tell.
pub(crate) fn seen(data: &Path, me: &str, to: &str) {
    if let Some(mid) = with(data, |all| bare(all, me, to)) {
        close(data, &mid, "");
    }
}

/// Ends wait `mid`, its row in its sender's thread with it (`phase`: replied | waited).
pub(super) fn close(data: &Path, mid: &str, phase: &str) {
    let Some(w) = with(data, |all| {
        // Nothing more comes for a shell that holds for it.
        if all.live.get(mid).is_some_and(Option::is_none) {
            all.live.remove(mid);
        }
        all.open.remove(mid)
    }) else {
        return;
    };
    let _ = fs::remove_file(path(data, &w.me, "waits", mid));
    if w.sent && !phase.is_empty() {
        note(data, &w.me, json!({"phase": phase, "mid": mid}));
    }
}

/// The shell of wait `mid` holds for it up to `secs`: what came, or none, and then it comes as a
/// message.
pub(crate) fn hold(data: &Path, mid: &str, secs: u64, here: &dyn Fn() -> bool) -> Option<String> {
    let until = Instant::now() + Duration::from_secs(secs.min(HOLD));
    let w = with(data, |all| {
        let w = all.open.get(mid).cloned()?;
        // The other's shell holds for this one: it lets go, so its turn goes on and can answer.
        let open = &all.open;
        let back = |o: &Wait| o.me == w.to && o.to == w.me;
        (all.live).retain(|m, got| got.is_some() || !open.get(m).is_some_and(back));
        all.live.insert(mid.into(), None);
        Some(w)
    })?;
    loop {
        let (gone, late) = (!here(), Instant::now() >= until);
        let came = with(data, |all| {
            let came = all.live.get(mid).is_some_and(Option::is_some);
            let over = came || gone || late || !all.live.contains_key(mid);
            over.then(|| all.live.remove(mid).flatten())
        });
        match came {
            // Its shell went as it came: it goes as a message after all.
            Some(Some(text)) if gone => return tell(data, &w, &text).ok().and(None),
            Some(came) => return came,
            None => thread::sleep(Duration::from_millis(250)),
        }
    }
}

/// Gives wait `mid`'s shell what it holds for; whether one does.
fn give(data: &Path, mid: &str, text: &str) -> bool {
    with(data, |all| match all.live.get_mut(mid) {
        Some(got) if got.is_none() => {
            *got = Some(text.into());
            true
        }
        _ => false,
    })
}

/// Whether `from` sent `me` a message `mid`, for `me` to answer.
pub(super) fn asked(data: &Path, from: &str, me: &str, mid: &str) -> bool {
    let to_me = |o: Out| o.to == me;
    core::check_id(mid).is_ok()
        && workers::read_json(&path(data, from, "out", mid)).is_some_and(to_me)
}

/// What the agent that sent `out` with `--wait` reads: what came while its shell held for it, or
/// that it comes by itself.
pub(super) fn reply(
    data: &Path,
    out: &Out,
    secs: u64,
    said: &str,
    here: &dyn Fn() -> bool,
) -> Value {
    if secs > 0
        && let Some(reply) = hold(data, &out.mid, secs, here)
    {
        return json!({"ok": true, "mid": out.mid, "done": true, "reply": reply, "text": reply});
    }
    let text = format!(
        "Sent to {}. {said} What comes of it reaches you by itself, so end your turn.",
        out.to
    );
    json!({"ok": true, "mid": out.mid, "done": false, "text": text})
}

/// Worker `id`'s turn by message `mid` reports to its lead, as its brief's does. Under its queue
/// lock, which adding the message holds.
pub(super) fn reports(data: &Path, id: &str, mid: &str) -> io::Result<()> {
    workers::relinked(data, id, |l| {
        let new = !l.report.iter().any(|t| t == mid);
        if new {
            l.report.push(mid.into());
        }
        new
    })
}

/// Whether worker `id` ended its turn to wait on another session, not a worker of its own: its
/// work isn't done, so its result waits for that, `REPORT_MS` at most, and then for what came of it
/// to go.
pub(crate) fn holds(data: &Path, id: &str) -> bool {
    let now = log::now_ms();
    let on: Vec<String> = with(data, |all| {
        let mine = all.open.values().filter(|w| w.me == id);
        let live = mine.filter(|w| w.at + REPORT_MS > now);
        live.map(|w| w.to.clone()).collect()
    });
    // Read after the waits: one closes only once what came of it is in the queue.
    on.iter().any(|to| workers::record(data, id, to).is_none()) || queue::answers(data, id)
}

/// `from`'s message `out` answers message `mid`. Whether its shell took the answer, which then
/// isn't sent as a message too; one that waits for an answer itself is.
pub(super) fn answered(data: &Path, from: &str, out: &Out, mid: &str) -> bool {
    if out.wait {
        with(data, |all| all.live.remove(mid));
    }
    let took = give(
        data,
        mid,
        &format!("{from} answered:\n{}", out.text.trim_end()),
    );
    if took {
        close(data, mid, "replied");
    }
    took
}

/// What came of a wait with no answer goes to who waits as Brigadier's own message, once by its
/// id. Its record carries the hops on, so two sessions can't wake each other without end.
fn tell(data: &Path, w: &Wait, text: &str) -> io::Result<()> {
    let mid = format!("{}-end", w.mid);
    let rec = In {
        mid: mid.clone(),
        from: w.to.clone(),
        hop: w.hop,
        at: log::now_ms(),
        how: "queue".into(),
        turn: None,
        state: "delivered".into(),
    };
    save(data, &w.me, "in", &mid, &rec)?;
    let dir = core::session_dir(data, &w.me);
    let text = format!("[Brigadier] {text}");
    queue::add_peer(&dir, &mid, "system", &text, |_| {
        reports(data, &w.me, &mid).map(|()| None)
    })?;
    queue::wake::now();
    Ok(())
}

/// The daemon's pass: each wait whose session ended is settled, off the loop.
pub(super) fn pass(data: &Path, rows: &BTreeMap<String, Value>) {
    let due: Vec<(Wait, Value)> = with(data, |all| {
        if all.looking || all.looked.is_some_and(|at| at.elapsed() < LOOK) {
            return vec![];
        }
        (all.looking, all.looked) = (!all.open.is_empty(), Some(Instant::now()));
        let row = |w: &Wait| rows.get(&w.to).cloned().unwrap_or_default();
        all.open.values().map(|w| (w.clone(), row(w))).collect()
    });
    if due.is_empty() {
        return;
    }
    let data = data.to_path_buf();
    thread::spawn(move || {
        for (w, row) in due {
            // A bug in one leaves the others their look.
            let done = std::panic::catch_unwind(|| settle(&data, &w, &row));
            if let Ok(Err(e)) = done {
                eprintln!("brigadierd: a wait of {}: {e}", w.me);
            }
        }
        with(&data, |all| all.looking = false);
    });
}

fn settle(data: &Path, w: &Wait, row: &Value) -> io::Result<()> {
    if core::load(data, &w.me).is_err() {
        close(data, &w.mid, "");
        return Ok(());
    }
    let needs = matches!(row["state"].as_str(), Some("waiting_answer" | "asking"));
    if row["running"] == true && !needs {
        return Ok(());
    }
    // An answer on its way, held for a stopped chat say, goes by itself.
    let mut outs = all::<Out>(data, &w.to, "out").into_iter();
    let re = |o: &Out| o.re.as_deref() == Some(w.mid.as_str()) && o.state != "stopped";
    if let Some(o) = outs.find(re) {
        if o.state != "written" {
            close(data, &w.mid, "replied");
        }
        return Ok(());
    }
    let Some((turn, text)) = ended(data, w, row) else {
        return Ok(());
    };
    // One's own worker's result comes by itself; only a shell that holds for it takes it here.
    if workers::record(data, &w.me, &w.to).is_some() {
        if with(data, |all| all.live.contains_key(&w.mid))
            && let Some(result) = workers::take(data, &w.me, &w.to, turn.as_deref(), false)
        {
            give(data, &w.mid, &agent::wait::led(data, &w.me, &result));
        }
        close(data, &w.mid, "replied");
        return Ok(());
    }
    if !give(data, &w.mid, &text) {
        // A chat its user stopped isn't woken: this waits for its next turn [D95].
        if core::session_dir(data, &w.me).join("archived").exists()
            || queue::stopped_at(data, &w.me)?.is_some()
        {
            return Ok(());
        }
        // Answered, or seen, meanwhile.
        if !with(data, |all| all.open.contains_key(&w.mid)) {
            return Ok(());
        }
        tell(data, w, &text)?;
    }
    close(data, &w.mid, "waited");
    Ok(())
}

/// Whether the session waited on ended, its message taken first: the turn that took it, and what
/// its waiter reads.
fn ended(data: &Path, w: &Wait, row: &Value) -> Option<(Option<String>, String)> {
    let to = w.to.as_str();
    let over = |why: &str| {
        let what = if w.sent {
            " without answering your message"
        } else {
            ""
        };
        Some((None, format!("Session {to} {why}{what}.")))
    };
    let Ok(spec) = core::load(data, to) else {
        return over("was deleted");
    };
    if !matches!(row["archived"], Value::Null | Value::Bool(false)) {
        return over("was archived");
    }
    let f = core::fold(&core::session_dir(data, to), true).ok()?.fold;
    let rec = workers::read_json::<In>(&path(data, to, "in", &w.mid)).filter(|_| w.sent);
    if rec.as_ref().is_some_and(|r| r.state == "dropped") {
        return over("had it taken out of its queue");
    }
    if w.sent
        && !rec
            .as_ref()
            .is_some_and(|r| DONE.contains(&r.state.as_str()))
    {
        return None;
    }
    let needs = !w.sent && matches!(row["state"].as_str(), Some("waiting_answer" | "asking"));
    if row["state"].is_null() || !needs && (f.turns().next().is_some() || !rests(data, to, row)) {
        return None;
    }
    let turn = rec.map(|r| r.turn.unwrap_or(r.mid));
    let last = match &turn {
        Some(turn) => workers::last_of_turn(data, to, turn).unwrap_or_default(),
        None => last(data, to),
    };
    let how = match (needs, w.sent) {
        (true, _) => "needs its user",
        (_, true) => "ended its turn without answering your message",
        _ => "stopped working",
    };
    let title = core::share::title(&spec);
    let text = format!(
        "Session \"{title}\" ({to}) {how}. Its last message:\n{}",
        last.trim_end()
    );
    Some((turn, agent::cap(&text)))
}

/// Whether session `id`, by its row, stopped working with nothing about to start it again.
pub(crate) fn rests(data: &Path, id: &str, row: &Value) -> bool {
    let cut = row["state"] == "interrupted" && !queue::goes_on(data, id);
    row["running"] != true
        && (cut || !workers::owes(data, id) || holds(data, id))
        && !queue::will_go(data, id, row)
}

/// Session `id`'s last message.
pub(crate) fn last(data: &Path, id: &str) -> String {
    let said = relay::archive(data, id, false).into_iter().rev();
    let last = { said }.find(|e| e.from == "agent");
    last.map(|e| e.text).unwrap_or_default()
}
