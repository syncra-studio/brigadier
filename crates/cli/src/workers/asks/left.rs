//! What a finished worker left running is ended by itself, once its parent has its result and
//! nothing holds it; a mockup's only once it's picked, or its chat went on to later ones, and its
//! tab closed.
//! Its agent's process is closed once nothing has run in it for a while: the next message starts it
//! again on the same conversation, its worktree, freed with it, back first. Its worktree's build
//! output goes at once. A picked mockup's worktree stays whole till the mockup ends.

use crate::owner;
use crate::sessions;
use crate::tabs::terminal;
use crate::workers::{Link, Record, busy, link, read_json, result, write_json};
use brigadier_core as core;
use brigadier_frames::{log, procs, take_lock};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

/// `left.json` in the worker's folder.
#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Left {
    /// The session whose chat the question that once asked was in, till its answers are read.
    #[serde(skip_serializing)]
    to: Option<String>,
    /// What started before this (ms) the user kept, by the last Keep they answered it.
    kept: u64,
    /// What couldn't be ended, each by pid and start time: not tried again.
    stuck: Vec<(i32, u64)>,
}

impl Left {
    fn leaves(&self, (pid, start): (i32, u64)) -> bool {
        procs::wall_us(start) / 1000 < self.kept || self.stuck.contains(&(pid, start))
    }
}

/// How long a finished worker's agent stays up with nothing in its log: past its prompt cache's
/// hour, so a follow-up in that hour finds it warm; each holds memory, its MCP servers' too.
pub(super) const IDLE: Duration = Duration::from_secs(65 * 60);
/// One closes at a time.
pub(super) static CLOSING: Mutex<()> = Mutex::new(());
/// Throttles `end` retries while a worker still has live waking tasks.
static END_TRY: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);
const END_GAP: Duration = Duration::from_secs(10);

/// Ends what its finished worker left running, then, idle, its agent.
pub(super) fn pass(data: &Path, wid: &str, row: &Value) {
    let path = core::session_dir(data, wid).join("left.json");
    let left = read_json::<Left>(&path).unwrap_or_default();
    // The summary card's finished kinds but `paused`, which goes on at Resume.
    let finished = matches!(
        row["worker"]["kind"].as_str(),
        Some("done" | "doneNotMerged" | "merged" | "failed" | "stopped")
    ) && row["running"] != true;
    // Its previews end with its task, not after its parent takes the result; a mockup's are held.
    let previews = core::background::tmp(&core::session_dir(data, wid)).join("previews");
    let started = |d: fs::ReadDir| {
        d.flatten()
            .any(|e| e.path().extension().is_some_and(|x| x == "json"))
    };
    if finished && fs::read_dir(&previews).is_ok_and(started) {
        let (data, wid) = (data.to_path_buf(), wid.to_string());
        std::thread::spawn(move || {
            let dir = core::session_dir(&data, &wid);
            if !holds(&data, &wid) {
                crate::preview::end_all(&dir, false);
            } else {
                crate::preview::release_stale(&dir);
            }
        });
    } else if finished && crate::preview::holds_stale(data, wid) {
        let (data, wid) = (data.to_path_buf(), wid.to_string());
        std::thread::spawn(move || {
            crate::preview::release_stale(&core::session_dir(&data, &wid));
        });
    }
    let mut jobs = (row["background"].as_array().into_iter().flatten())
        .filter_map(|j| Some((j["pid"].as_i64()? as i32, j["start_us"].as_u64()?)));
    if finished && !jobs.all(|j| left.leaves(j)) {
        let recent = END_TRY
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_or_insert_default()
            .get(wid)
            .is_some_and(|at| at.elapsed() < END_GAP);
        if recent {
            return;
        }
        END_TRY
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_or_insert_default()
            .insert(wid.into(), Instant::now());
        let (data, wid) = (data.to_path_buf(), wid.to_string());
        std::thread::spawn(move || {
            if let Err(e) = end(&data, &wid, &path) {
                eprintln!("brigadierd: what worker {wid} left running: {e}");
            }
        });
        return;
    }
    if let Some(m) = END_TRY.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        m.remove(wid);
    }
    let quiet = log::now_ms().saturating_sub(row["updated"].as_u64().unwrap_or(u64::MAX));
    let running = row["background"].as_array().is_some_and(|l| !l.is_empty());
    // A failed one may be tried again: its build output stays till it's idle past `IDLE`.
    let retried = row["worker"]["kind"] == "failed" && quiet < IDLE.as_millis() as u64;
    // One the queue merges now, or asks to rebase, runs its checks again: its build output stays.
    let m = crate::workers::merge::read(&core::session_dir(data, wid));
    let next =
        matches!(m.state.as_str(), "queued" | "merging") || m.state == "conflict" && !m.steered;
    if finished && !running && !retried && row["archived"].is_null() && !next {
        unbuild(data, wid, &row["items"], quiet < IDLE.as_millis() as u64);
    }
    let idle = finished && row["child"] == true && !running && row["queue"].is_null();
    if idle && quiet >= IDLE.as_millis() as u64 {
        let (data, wid) = (data.to_path_buf(), wid.to_string());
        std::thread::spawn(move || {
            let Ok(_one) = CLOSING.try_lock() else {
                return;
            };
            if let Err(e) = close(&data, &wid) {
                eprintln!("brigadierd: closing worker {wid}'s agent: {e}");
            }
        });
    }
}

/// Takes a finished worker's build output, one worker at a time: once as its log stands, and again
/// in a while as long as something still holds it.
/// `young`: quiet for less than `IDLE`, while a slot keeps its build output for the next worker.
fn unbuild(data: &Path, wid: &str, items: &Value, young: bool) {
    static BUSY: AtomicBool = AtomicBool::new(false);
    /// When it was looked at, by its log's length then; None: done.
    type Looked = HashMap<String, (Value, Option<Instant>)>;
    static LOOKED: Mutex<Option<Looked>> = Mutex::new(None);
    const AGAIN: Duration = Duration::from_secs(10);
    let mut looked = LOOKED.lock().unwrap_or_else(|e| e.into_inner());
    let looked = looked.get_or_insert_default();
    let again = match looked.get(wid) {
        Some((i, at)) => i != items || at.is_some_and(|at| at.elapsed() >= AGAIN),
        None => true,
    };
    if !again {
        return;
    }
    looked.insert(wid.into(), (items.clone(), Some(Instant::now())));
    if !parent_idle(data, wid) || BUSY.swap(true, Ordering::SeqCst) {
        return;
    }
    let (data, wid, items) = (data.to_path_buf(), wid.to_string(), items.clone());
    std::thread::spawn(move || {
        // Kept for its lead's next worker till its close [D15], looked at again meanwhile.
        match unbuilt_if(&data, &wid, young) {
            Ok(false) => {}
            // A build can still append to the set-aside folder: the existing retry must finish it.
            Err(e) if e.kind() == io::ErrorKind::DirectoryNotEmpty => {}
            done => {
                if let Err(e) = done {
                    eprintln!("brigadierd: worker {wid}'s build output: {e}");
                }
                let mut looked = LOOKED.lock().unwrap_or_else(|e| e.into_inner());
                looked.get_or_insert_default().insert(wid, (items, None));
            }
        }
        BUSY.store(false, Ordering::SeqCst);
    });
}

/// Whether its build output may go, by its record: its result says it finished, stopped or failed
/// (setup runs again if it goes on), not waiting for an answer, and nothing waits on it.
pub fn ready(data: &Path, wid: &str) -> bool {
    let dir = core::session_dir(data, wid);
    let ended = |l: &Link| {
        matches!(
            l.last["how"].as_str(),
            Some("finished" | "stopped" | "failed")
        )
    };
    matches!(core::session::lifecycle(&dir), (None, Value::Null))
        && link(data, wid).is_some_and(|l| ended(&l) && is_over(data, wid, &l))
}

/// Whether the parent's turn that took its result is over: that turn may start a review of it,
/// which starts from its build (`reuse_built`).
fn parent_idle(data: &Path, wid: &str) -> bool {
    let Some(p) = link(data, wid).map(|l| l.parent) else {
        return true;
    };
    let f = core::fold(&core::session_dir(data, &p), true);
    !f.is_ok_and(|r| !r.fold.turn.is_none()) || owner::state(data, &p) == core::fold::Owner::Dead
}

/// Whether nothing is left to take: it's gone, or the worker has none. Free up space's too.
pub fn unbuilt(data: &Path, wid: &str) -> io::Result<bool> {
    unbuilt_if(data, wid, false)
}

/// `unbuilt`, keeping a young slot's build output under `over`'s locks so `slot` never races
/// result delivery or a sibling taking the slot.
fn unbuilt_if(data: &Path, wid: &str, keep_slot: bool) -> io::Result<bool> {
    let Some(held) = over(data, wid)? else {
        return Ok(false);
    };
    let spec = core::load(data, wid)?;
    if !ready(data, wid) {
        return Ok(true);
    }
    if keep_slot && slot(data, wid) {
        return Ok(false);
    }
    let f = core::fold(&spec.dir, true)?.fold;
    let live = core::fold::live(&f, owner::state(data, wid), &spec.dir, &procs::all());
    let frozen = live.owner == core::fold::Owner::Frozen;
    if (live.jobs, live.left.len(), f.turns().count()) != (0, 0, 0) || frozen || busy(data, wid) {
        return Ok(false);
    }
    let built = core::session::built(data, &spec)?;
    if !built.is_empty() {
        // Setup runs as an agent starts: the next message must start it.
        if live.child.is_some() && spec.dir.join("setup.exit").exists() {
            if f.pending.wakes() || !f.agents.is_empty() {
                return Ok(false);
            }
            owner::call(data, wid, json!({"op": "stop", "by": "idle"}))?;
        }
        core::session::unbuild(&spec, &built)?;
    }
    drop(held);
    core::session::unbuilt(&spec.dir).map(|()| true)
}

/// Puts back the worktree a finished worker gave up (`close`), before anything works in it. A send
/// calls it under the queue's lock, which the free holds too: the folder is whole, or gone.
pub fn bring_back(data: &Path, id: &str) -> io::Result<()> {
    let dir = core::session_dir(data, id);
    if !dir.join(core::session::FREED).exists() {
        return Ok(());
    }
    if !core::worktrees::present(&dir) {
        let all = procs::all();
        core::worktrees::restore_missing(data, id, &|s| sessions::working(data, &s.id, &all))?;
    }
    fs::remove_file(dir.join(core::session::FREED))
}

/// A new worker of `parent`'s starts in the worktree a finished sibling left, when nothing there
/// can touch its task [D15], else in a fresh one. A reviewer starts from its author's build.
pub(crate) fn worktree(
    data: &Path,
    parent: &str,
    r: &Record,
    spec: &core::Spec,
    project: &core::projects::Project,
) -> io::Result<()> {
    let fresh = || core::folder::ensure(spec, project, r.base.as_deref(), &r.title, false);
    if !r.review["of"].is_null() || project.kind == core::folder::KIND {
        return fresh();
    }
    for sib in crate::workers::records(data, parent).iter().rev() {
        if sib.wid == r.wid || !slot(data, &sib.wid) {
            continue;
        }
        // Held, no send, close or other start touches it; one held elsewhere isn't waited for.
        let Ok(Some(_held)) = over(data, &sib.wid) else {
            continue;
        };
        if slot(data, &sib.wid) && still(data, &sib.wid).unwrap_or(false) {
            let dir = core::session_dir(data, &sib.wid);
            return core::worktrees::slot::offered(&dir, fresh);
        }
    }
    fresh()
}

/// Whether a finished worker's worktree waits for its lead's next worker: its result taken, its
/// work merged and its folder as git has it; nothing of its own (a worker, a terminal, a review of
/// it still running, whose findings it may be sent) needs it. A review that's over leaves it free.
fn slot(data: &Path, wid: &str) -> bool {
    let Ok(spec) = core::load(data, wid) else {
        return false;
    };
    let siblings = link(data, wid).map(|l| crate::workers::records(data, &l.parent));
    let reviewing = (siblings.iter().flatten()).any(|r| {
        r.review["of"] == wid
            && !matches!(r.state.as_str(), "failed" | "stopped")
            && !ready(data, &r.wid)
    });
    ready(data, wid)
        && !reviewing
        && !spec.dir.join(core::session::FREED).exists()
        && core::worktrees::present(&spec.dir)
        && crate::workers::records(data, wid).is_empty()
        && terminal::terminals(data, wid).is_empty()
        && core::folder::of(&spec).is_none()
        && core::session::freeable(data, &spec)
}

/// Whether nothing runs in it or will wake it, under `over`'s locks; then its idle agent stops.
fn still(data: &Path, wid: &str) -> io::Result<bool> {
    let dir = core::session_dir(data, wid);
    let f = core::fold(&dir, true)?.fold;
    let live = core::fold::live(&f, owner::state(data, wid), &dir, &procs::all());
    if live.owner == core::fold::Owner::Frozen
        || (live.jobs, live.left.len()) != (0, 0)
        || !f.turn.is_none()
        || f.pending.wakes()
        || !f.agents.is_empty()
        || busy(data, wid)
    {
        return Ok(false);
    }
    if live.child.is_some() {
        owner::call(data, wid, json!({"op": "stop", "by": "idle"}))?;
    }
    Ok(true)
}

/// Closes a finished worker's idle agent, its host kept: nothing runs in it or will wake it. Its
/// worktree goes with it when that loses nothing, and no worker of its own needs its folder.
fn close(data: &Path, wid: &str) -> io::Result<()> {
    let Some(_held) = over(data, wid)? else {
        return Ok(());
    };
    let dir = core::session_dir(data, wid);
    let f = core::fold(&dir, true)?.fold;
    let live = core::fold::live(&f, owner::state(data, wid), &dir, &procs::all());
    let quiet = fs::metadata(dir.join("log"))?.modified()?.elapsed();
    let wakes = f.pending.wakes() || !f.agents.is_empty();
    if live.child.is_none()
        || (live.jobs, live.left.len()) != (0, 0)
        || !f.turn.is_none()
        || wakes
        || busy(data, wid)
        || quiet.is_ok_and(|q| q < IDLE)
    {
        return Ok(());
    }
    owner::call(data, wid, json!({"op": "stop", "by": "idle"}))?;
    // A tab opens under the lock held here; its terminal starts after, bringing the folder back.
    let unused =
        crate::workers::records(data, wid).is_empty() && terminal::terminals(data, wid).is_empty();
    if unused {
        core::session::free_finished(data, &core::load(data, wid)?)?;
    }
    Ok(())
}

/// A worker that's over, judged under the locks a send takes, in its order, while they're held: no
/// turn starts meanwhile. None: something still holds it.
fn over(data: &Path, wid: &str) -> io::Result<Option<(File, File)>> {
    let dir = core::session_dir(data, wid);
    let Some(queue) = take_lock(&dir.join("queue.lock"))? else {
        return Ok(None);
    };
    let fence = core::worktrees::lock(&dir)?;
    let over = link(data, wid).is_some_and(|l| is_over(data, wid, &l));
    Ok(over.then_some((queue, fence)))
}

/// Whether a mockup it drew still needs its server and worktree: one with a live page open in a
/// tab on its parent's chat, or its latest set there not picked yet, unless the chat showed another
/// over `IDLE` later: the user went on without a pick, and its options stay as pictures.
fn holds(data: &Path, wid: &str) -> bool {
    let Some(l) = link(data, wid) else {
        return false;
    };
    let parent = core::session_dir(data, &l.parent);
    let all = core::mockup::all(&parent);
    let newest = all.iter().map(|m| m.at).max().unwrap_or(0);
    let mine: Vec<_> = (all.into_iter())
        .filter(|m| m.worker.as_deref() == Some(wid))
        .collect();
    let live: Vec<_> = mine
        .iter()
        .filter(|m| m.items.iter().any(|o| o.kind == core::mockup::Kind::Url))
        .collect();
    if live.is_empty() {
        return false;
    }
    let open = |m: &&core::mockup::Mockup| crate::tabs::mockup_open(data, &l.parent, &m.id);
    live.iter().any(open)
        || mine.last().is_some_and(|m| {
            newest - m.at < IDLE.as_millis() as u64
                && unpicked(&parent).is_none_or(|ids| ids.contains(&m.id))
        })
}

/// The mockups on `parent`'s chat not picked yet, worked out again only once its log moved: a long
/// one takes seconds to read. None when it can't be read: it may still wait on a pick.
fn unpicked(parent: &Path) -> Option<Vec<String>> {
    type UnpickedCache = HashMap<PathBuf, (u64, Vec<String>)>;
    static READ: Mutex<Option<UnpickedCache>> = Mutex::new(None);
    let len = fs::metadata(parent.join("log")).ok()?.len();
    let mut read = READ.lock().unwrap_or_else(|e| e.into_inner());
    let read = read.get_or_insert_default();
    if let Some((_, ids)) = read.get(parent).filter(|(at, _)| *at == len) {
        return Some(ids.clone());
    }
    let thread = crate::a2ui::read(parent).ok()?;
    let ids: Vec<String> = (thread.mockup_marks().iter())
        .filter(|(_, mark)| mark.picked.is_none())
        .map(|(id, _)| id.clone())
        .collect();
    read.insert(parent.into(), (len, ids.clone()));
    Some(ids)
}

fn is_over(data: &Path, wid: &str, l: &Link) -> bool {
    if l.paused || holds(data, wid) {
        return false;
    }
    if !result::told(data, &l.parent, wid, l) {
        return false;
    }
    // Live background tasks or subagents that will wake the worker keep it open (:wakes).
    if core::fold(&core::session_dir(data, wid), true).is_ok_and(|f| result::wakes(&f.fold)) {
        return false;
    }
    // Written isn't in: a parent at work or waiting on the user takes it after. A held one is.
    let coming = |r: &result::Res| {
        r.wid == wid
            && r.how != "asks"
            && matches!(r.state.as_str(), "written" | "sent" | "sending")
    };
    !(result::all(data, &l.parent).iter()).any(|(_, r)| coming(r))
}

/// Ends what a worker that's over left running.
fn end(data: &Path, wid: &str, path: &Path) -> io::Result<()> {
    let Some(_held) = over(data, wid)? else {
        return Ok(());
    };
    let mut left = read_json::<Left>(path).unwrap_or_default();
    if let Some(to) = left.to.take() {
        left.kept = kept(data, wid, &to)?;
        write_json(path, &left)?;
    }
    let stuck = sessions::end_jobs(data, wid, |j| left.leaves(j))?;
    if !stuck.is_empty() {
        left.stuck.extend(stuck);
        write_json(path, &left)?;
    }
    Ok(())
}

/// When the user last answered Keep on what `wid` left, in `to`'s chat (ms); 0 for never.
fn kept(data: &Path, wid: &str, to: &str) -> io::Result<u64> {
    let mut kept = 0;
    let of = |id: &Value| id.as_str().and_then(|i| i.splitn(3, '-').nth(2)) == Some(wid);
    core::read(&core::session_dir(data, to), |i| {
        if i["event"] == "left" && i["choice"] == "Keep" && of(&i["id"]) {
            kept = i["ts"].as_u64().unwrap_or(0);
        }
    })?;
    Ok(kept)
}
