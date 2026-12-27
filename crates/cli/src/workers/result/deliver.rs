//! A worker's result delivered into its parent: once, into its running turn (`into`) or between
//! its turns, settled by the parent's log [D3006, D54, D82, D48].

use super::take::{back, carry, said, went, went_with};
use super::{OPEN, Res, all, dir_of, fresh, into, known, open_dir, told, unsent};
use crate::workers::{closing, read_json, write_json};
use crate::{owner, queue};
use brigadier_core::fold::{self, Owner};
use brigadier_core::{self as core};
use brigadier_frames::procs;
use serde_json::{Value, json};
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::io;
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant, SystemTime};

/// The states a parent takes a result in: between turns, as the queue's.
const TAKES: [&str; 4] = ["idle", "idle_jobs", "stopped", "failed"];

/// How long a finished result waits, from the first one, for the lead's other workers'.
const GROUP_MS: u64 = 60_000;

/// The most the results of one message come to together, and the least of its words a cut one
/// keeps: under that only the command that reads them stays.
const BATCH: usize = 8 << 10;
const LEAST: usize = 40;
const WORDS: &str = "\nIts words:\n";

/// The start and the end of `s` in `max` bytes, as a message ends with its checks, its caveats and
/// what it left undone.
pub(super) fn ends(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.into();
    }
    let start = &s[..s.floor_char_boundary(max / 2)];
    let end = &s[s.ceil_char_boundary(s.len() - max / 2)..];
    format!("{start}\n[cut here]\n{end}")
}

/// The texts of `rs` for one message, which has `beside` more bytes of Brigadier's own: past
/// `BATCH` the longest worker's own words are cut first, the oldest of equals, each with the
/// command that reads the rest. Nothing else of a result goes.
pub(super) fn capped(rs: &[&Res], beside: usize) -> Vec<String> {
    let said: Vec<Range<usize>> = (rs.iter())
        .map(|r| words(&r.text, &r.wid).unwrap_or(0..0))
        .collect();
    let mut keep: Vec<usize> = said.iter().map(Range::len).collect();
    loop {
        let texts: Vec<String> = (rs.iter().zip(&said).zip(&keep))
            .map(|((r, w), &keep)| {
                let t = &r.text;
                if keep == w.len() {
                    return t.clone();
                }
                let rest = |whole| super::standing::rest(&r.wid, whole);
                let tail = t[w.end..].replacen(&rest(true), &rest(false), 1);
                match keep {
                    0 => format!("{}{tail}", &t[..w.start - WORDS.len()]),
                    _ => format!("{}{}{tail}", &t[..w.start], ends(&t[w.clone()], keep)),
                }
            })
            .collect();
        // Each with the blank line that joins it to the next.
        let over = beside + texts.iter().map(|t| t.len() + 2).sum::<usize>();
        let over = over.saturating_sub(BATCH);
        let longest = (0..rs.len())
            .filter(|&i| over > 0 && keep[i] > 0)
            .max_by_key(|&i| (keep[i], Reverse(rs[i].at)));
        let Some(i) = longest else {
            return texts;
        };
        // Half at most each time, so results of one length are cut alike.
        let left = (keep[i] / 2).max(keep[i].saturating_sub(over + 64));
        keep[i] = if left < LEAST { 0 } else { left };
    }
}

/// Where a result's text holds its worker's own words, before its recordings and its last lines.
fn words(text: &str, wid: &str) -> Option<Range<usize>> {
    let start = text.find(WORDS)? + WORDS.len();
    let last = |whole| text[start..].rfind(&format!("\n{}", super::standing::rest(wid, whole)));
    let end = start + last(true).max(last(false))?;
    let played = text[start..end].rfind("\nIts screen recordings: ");
    Some(start..played.map_or(end, |at| start + at))
}

/// Whether what's due waits for more: only finished ones, the first under `GROUP_MS` old, and
/// another worker of the parent's still working. `at` is on disk, so a restart keeps the minute.
fn gathers<'a>(data: &Path, pid: &str, due: impl Iterator<Item = &'a Res>) -> bool {
    let due: Vec<&Res> = due.collect();
    let first = due.iter().map(|r| r.at).min().unwrap_or_default();
    brigadier_frames::log::now_ms() < first.saturating_add(GROUP_MS)
        && due.iter().all(|r| r.how == "finished")
        && (crate::workers::records(data, pid).iter())
            .any(|w| due.iter().all(|r| r.wid != w.wid) && crate::workers::owes(data, &w.wid))
}

/// Parents a delivery runs for now.
static SENDING: Mutex<Option<BTreeSet<String>>> = Mutex::new(None);
/// Parents whose last `settle` returned with nothing deliverable right now: skipped until their
/// inputs change, a wake marker arrives, or the short recheck window expires.
type SkipMap = HashMap<String, (Value, Option<SystemTime>, Instant)>;
static SKIP: Mutex<Option<SkipMap>> = Mutex::new(None);

fn dir_mtime(path: &Path) -> Option<SystemTime> {
    fs::metadata(path).ok().and_then(|m| m.modified().ok())
}

/// The daemon's pass: each parent with an open result gets it, off the loop and one at a time.
pub fn deliver(data: &Path, rows: &BTreeMap<String, Value>) {
    let mut woken = BTreeSet::new();
    let parents: Vec<String> = {
        let mut open = OPEN.lock().unwrap_or_else(|e| e.into_inner());
        let open = open.get_or_insert_with(|| known(data));
        let sending = SENDING.lock().unwrap_or_else(|e| e.into_inner());
        // Drain cross-process wake markers written by CLI commands (e.g. `workers stop`/`pause`).
        // Keep a marker while delivery runs so that pass cannot remove the parent from `OPEN`.
        for entry in fs::read_dir(open_dir(data)).into_iter().flatten().flatten() {
            if let Some(pid) = entry.file_name().to_str() {
                open.insert(pid.to_string());
                woken.insert(pid.to_string());
                if sending.as_ref().is_some_and(|s| s.contains(pid)) {
                    continue;
                }
            }
            let _ = fs::remove_file(entry.path());
        }
        open.retain(|p| rows.contains_key(p));
        open.iter().cloned().collect()
    };
    if !woken.is_empty()
        && let Some(skip) = SKIP.lock().unwrap_or_else(|e| e.into_inner()).as_mut()
    {
        for pid in &woken {
            skip.remove(pid);
        }
    }
    for pid in parents {
        let row = &rows[&pid];
        let archived = !matches!(row["archived"], Value::Null | Value::Bool(false));
        if archived {
            continue;
        }
        let stamp = json!([
            row["state"],
            row["finished"],
            row["items"],
            row["compacting"],
            row["rebirth"],
            row["queue"],
        ]);
        let mtime = dir_mtime(&dir_of(data, &pid));
        if !woken.contains(&pid)
            && SKIP
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_ref()
                .and_then(|s| s.get(&pid))
                .is_some_and(|(s, m, until)| *s == stamp && *m == mtime && Instant::now() < *until)
        {
            continue;
        }
        {
            let mut sending = SENDING.lock().unwrap_or_else(|e| e.into_inner());
            if !sending
                .get_or_insert_with(BTreeSet::new)
                .insert(pid.clone())
            {
                continue;
            }
        }
        let (data, pid, state) = (data.to_path_buf(), pid.clone(), row["state"].clone());
        let finished = row["finished"].as_u64().unwrap_or(0);
        // Defer between-turn wake while native compaction or a non-renew rebirth is due [D31, D88].
        let defer =
            row["compacting"] == true || (!row["rebirth"].is_null() && row["rebirth"] != "renew");
        thread::spawn(move || {
            // A bug in it still frees the parent for its next pass.
            let state = state.as_str().unwrap_or("");
            let done = std::panic::catch_unwind(|| settle(&data, &pid, state, finished, defer));
            let wait = match done {
                Ok(Ok(wait)) => wait,
                Ok(Err(e)) => {
                    eprintln!("brigadierd: worker result for {pid}: {e}");
                    Duration::from_secs(5)
                }
                Err(_) => Duration::from_secs(5),
            };
            {
                let mut skip = SKIP.lock().unwrap_or_else(|e| e.into_inner());
                let map = skip.get_or_insert_with(HashMap::new);
                if wait.is_zero() {
                    map.remove(&pid);
                } else {
                    map.insert(pid.clone(), (stamp, mtime, Instant::now() + wait));
                }
            }
            SENDING
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_mut()
                .map(|s| s.remove(&pid));
            if open_dir(&data).join(&pid).exists() {
                crate::queue::wake::now();
            }
        });
    }
}

/// Whether the next pass wakes parent `pid`, between turns in `state`, with a result: one written,
/// or held till a turn of its own ended since. Its row stays working across that hand-off.
pub fn will_deliver(data: &Path, pid: &str, state: &str, f: &fold::Fold) -> bool {
    let due = |r: &Res| {
        r.how != "asks"
            && r.refused.is_empty()
            && !went(f, r)
            && (r.state == "written" || (r.state == "held" && !r.ended && r.at < f.finished))
            && fresh(data, r)
    };
    let results = all(data, pid);
    let due: Vec<&Res> = (results.iter().map(|(_, r)| r))
        .filter(|r| due(r))
        .collect();
    !due.is_empty()
        && TAKES.contains(&state)
        && !fold::resumable(f, state)
        && !closing(data, pid)
        // The user's queued messages that can go now go first, as `settle` yields to them.
        && (!queue::takes(&core::session_dir(data, pid), None)
            || crate::workers::holds(data, pid, f, crate::child(data, pid).is_some()))
        && !gathers(data, pid, due.into_iter())
}

/// Whether a result's carrier reached the parent, as the hand-off reads it too.
pub(crate) use brigadier_core::handoff::settled;

/// Moves a parent's results on: a sent one settles by the parent's log, then the written ones are
/// sent as one message, under the oldest's id. A parent with none left open leaves the set.
/// Returns how long `deliver` may skip re-checking while inputs stay unchanged (zero if work moved).
fn settle(data: &Path, pid: &str, state: &str, finished: u64, defer: bool) -> io::Result<Duration> {
    let mut results = all(data, pid);
    // A stopped worker's result goes once a turn of the parent's ends after it [D314].
    let due = |r: &Res| r.state == "held" && !r.ended && r.at < finished;
    for (path, r) in results.iter_mut().filter(|(_, r)| due(r)) {
        r.state = "written".into();
        write_json(path, r)?;
    }
    // Only held ones: kept open, not folded, while the parent idles.
    let any = |s: &str| results.iter().any(|(_, r)| r.state == s);
    let held = any("held");
    // One that waited and went, its delivery still to say, is settled below too.
    let to_say = |all: &[(PathBuf, Res)]| (all.iter()).any(|(_, r)| unsent::to_say(r));
    let marked = |r: &Res| matches!(r.state.as_str(), "written" | "held") && !r.going.is_empty();
    let went_on = results.iter().any(|(_, r)| marked(r));
    if held && !went_on && !any("written") && !any("sent") && !any("sending") && !to_say(&results) {
        return Ok(Duration::from_secs(5));
    }
    let dir = core::session_dir(data, pid);
    if closing(data, pid) {
        for (path, mut r) in results.into_iter().filter(|(_, r)| r.state == "written") {
            r.state = "dropped".into();
            write_json(&path, &r)?;
        }
        return Ok(Duration::from_secs(1));
    }
    let f = core::fold(&dir, true)?.fold;
    let going = |r: &Res| matches!(r.state.as_str(), "sent" | "sending");
    for (path, _) in results.iter().filter(|(_, r)| going(r)) {
        // Read again under the lock: a wait or a message may have taken it since.
        let _lock = queue::hold(&dir)?;
        let Some(mut r) = read_json::<Res>(path).filter(going) else {
            continue;
        };
        let id = r.id.clone();
        if into::unread(&f, &mut r) {
            write_json(path, &r)?;
            back(data, pid, &id, false)?;
            continue;
        }
        // Never logged (a send cut off on its way): it goes again, its id still unused.
        if !f.cids.contains_key(&r.id) {
            r.state = "written".into();
            write_json(path, &r)?;
            continue;
        }
        // Steered and not yet taken in: wait only while the child that took it is still alive.
        if f.acking.contains_key(&r.id) {
            let went_to = f.acking.get(&r.id).map(|i| &i["child"]);
            let host = owner::pid(data, pid);
            let alive = (f.child.as_ref()).is_some_and(|c| {
                !c.exited
                    && went_to.is_none_or(|w| w.is_null() || w == c.start_us)
                    && procs::same(c.pid, c.start_us).is_some_and(|p| Some(p.ppid) == host)
            });
            // Or while it goes again by itself: its resend settles it.
            if alive || fold::reconnect(&f, false).is_some() {
                r.state = "sent".into();
                write_json(path, &r)?;
                continue;
            }
            // The child died or restarted before acking: resend live worker asks so they never
            // hang; mark non-ask results uncertain so they don't stay stuck in `sent` forever.
            if r.how == "asks" && fresh(data, &r) {
                into::retry_id(&f, &mut r);
            } else if r.how == "asks" {
                r.state = "dropped".into();
            } else {
                r.state = "uncertain".into();
            }
            write_json(path, &r)?;
            back(data, pid, &id, true)?;
            continue;
        }
        if r.state == "sending" {
            r.state = "sent".into();
            write_json(path, &r)?;
            continue;
        }
        let Some(state) = settled(&f, &r.id, state) else {
            continue;
        };
        r.state = state.into();
        write_json(path, &r)?;
    }
    // Sent with another input and cut off before it was marked: taken once the log has that input.
    if all(data, pid).iter().any(|(_, r)| marked(r)) {
        let _lock = queue::hold(&dir)?;
        let f = core::fold(&dir, true)?.fold;
        let (took, not): (Vec<_>, Vec<_>) = (all(data, pid).into_iter())
            .filter(|(_, r)| marked(r))
            .partition(|(_, r)| went(&f, r));
        went_with(data, pid, took.into_iter().map(|(path, _)| path).collect());
        for (path, mut r) in not {
            r.going.clear();
            write_json(&path, &r)?;
        }
    }
    let proving = unsent::proved(data, pid, &f, state)?;
    // A worker's ask or rewound result answered or gone before it went isn't sent [D131].
    for (path, mut r) in all(data, pid)
        .into_iter()
        .filter(|(_, r)| matches!(r.state.as_str(), "written" | "held") && !fresh(data, r))
    {
        r.state = "dropped".into();
        write_json(&path, &r)?;
    }
    let due: Vec<_> = (all(data, pid).into_iter())
        .filter(|(_, r)| r.state == "written")
        .collect();
    // An ask rides on a result, never one on it: an ask's own turn is quiet.
    let next = (due.iter().find(|(_, r)| r.how != "asks")).or(due.first());
    let Some((path, mut r)) = next.cloned() else {
        let mut open = OPEN.lock().unwrap_or_else(|e| e.into_inner());
        // Read again under `OPEN`: a message may have taken one that waited (`went_with`), or
        // another process/thread may have written a new result or wake marker meanwhile.
        let now = all(data, pid);
        let active = |r: &Res| matches!(r.state.as_str(), "written" | "held" | "sent" | "sending");
        if !proving
            && !open_dir(data).join(pid).exists()
            && !now.iter().any(|(_, r)| active(r))
            && !to_say(&now)
            && let Some(o) = open.as_mut()
        {
            o.remove(pid);
            return Ok(Duration::ZERO);
        }
        return Ok(Duration::from_secs(1));
    };
    // A busy lead takes it into the turn it runs [D48].
    if !TAKES.contains(&state) {
        into::give(data, pid)?;
        return Ok(Duration::from_secs(1));
    }
    if defer || gathers(data, pid, due.iter().map(|(_, r)| r)) {
        return Ok(Duration::from_secs(1));
    }
    // Under the parent's queue lock: the user's queued messages go first, but one that can't go now
    // (paused, refused, being edited) keeps no result back [D521].
    let _lock = queue::hold(&dir)?;
    let locked_fold = core::fold(&dir, true)?.fold;
    let ended = locked_fold.dealt;
    let held = crate::workers::holding(data, pid).then_some(ended);
    // A wait may have taken it since it was read.
    if queue::takes(&dir, held) || read_json::<Res>(&path).is_none_or(|now| now.state != "written")
    {
        return Ok(Duration::from_secs(1));
    }
    if locked_fold.cids.contains_key(&r.id) {
        r.state = "sent".into();
        write_json(&path, &r)?;
        return Ok(Duration::ZERO);
    }
    let spec = core::load(data, pid)?;
    if unsent::waits(&spec, &locked_fold, &r) {
        return Ok(Duration::from_secs(5));
    }
    crate::rewind::settle_held(data, &spec)?;
    owner::ensure(data, &spec)?;
    let ping = owner::call(data, pid, json!({"op": "ping"}))?;
    let Some(len) = ping["len"].as_u64() else {
        return Ok(Duration::from_secs(1));
    };
    let f = core::fold(&dir, true)?;
    let live = fold::live(&f.fold, owner::state(data, pid), &dir, &procs::all());
    let status = fold::status(&f.fold, &live);
    let state = status["state"].as_str().unwrap_or("");
    // A parent the user stopped (or paused) isn't woken: its results go after the next message
    // or Resume [D95].
    if live.owner != Owner::Alive || !TAKES.contains(&state) || fold::resumable(&f.fold, state) {
        return Ok(Duration::from_secs(5));
    }
    let child = ping["child"]
        .as_i64()
        .map(|_| ping["spawn"].as_u64().unwrap_or(0));
    let call = |mut req: Value| {
        if req["if_len"].is_null() && matches!(req["op"].as_str(), Some("input" | "spawn")) {
            req["if_len"] = len.into();
        }
        owner::call(data, pid, req)
    };
    let origin = format!("result:{}", said(data, pid, &r));
    let rest = carry(data, pid, &r.id)?;
    // What the user told its workers meanwhile goes first, as it came first [D303].
    let mut notes = String::new();
    told::with(data, pid, &r.id, &mut notes);
    let sent: Vec<&Res> = [&r]
        .into_iter()
        .chain(rest.iter().map(|(_, r)| r))
        .collect();
    let others = super::standing::others(data, pid, &sent);
    let capped = capped(&sent, others.len() + fold::WAKE.len());
    let texts: Vec<&str> = [notes.trim_start()]
        .into_iter()
        .chain(capped.iter().map(String::as_str))
        .chain([others.as_str(), fold::WAKE])
        .filter(|t| !t.is_empty())
        .collect();
    let text = texts.join("\n\n");
    let reply =
        crate::workers::brief::say_result(&spec, &f.fold, child, &call, &r.id, &origin, &text);
    let id = r.id.clone();
    unsent::after(data, pid, &spec, &path, r, &reply)?;
    if core::fold(&dir, true)?.fold.cids.contains_key(&id) {
        went_with(data, pid, rest.into_iter().map(|(path, _)| path).collect());
    }
    Ok(Duration::ZERO)
}
