//! A session of the user's own, not a worker, that has gone quiet: its agent's process is closed as
//! a finished worker's is (left.rs), then its host, and its next message or Resume starts both again
//! on the same conversation. Never while anything would be lost or is waited on: a turn, a
//! question, approval or sign-in, a queued or arriving message, what it runs in the background or in
//! a terminal, the computer or the browser in its hands, a worker at work, a night of Overnight, or
//! a program under its agent that isn't the agent's own. An MCP server the agent started holds it for
//! `IDLE`, as a worker's does, since its state ends with it; the next start brings the server back.

use super::left::{CLOSING, GOING, IDLE};
use crate::control::enter;
use crate::workers::{busy, over, records, result};
use crate::{owner, queue};
use brigadier_core::{self as core, TERM};
use brigadier_frames::{log, procs, take_lock};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// How long an agent stays up with nothing in its log, a worker's too: each holds memory, its MCP
/// servers' too. One the user stopped, `resumable`, stays only for a correction sent right after
/// [D693]. `BRIGADIER_QUIET_SECS` shortens both for a run.
pub(super) fn limit(resumable: bool) -> Duration {
    let limit = Duration::from_secs(if resumable { 60 } else { 10 * 60 });
    let secs = std::env::var("BRIGADIER_QUIET_SECS").ok();
    secs.and_then(|s| s.parse().ok())
        .map_or(limit, |s| limit.min(Duration::from_secs(s)))
}

/// When each was last found held, a worker too, by id: judged again only after `AGAIN`, so one held
/// for good doesn't cost a look at all processes each pass.
pub(super) static HELD: Mutex<BTreeMap<String, Instant>> = Mutex::new(BTreeMap::new());
const AGAIN: Duration = Duration::from_secs(60);

pub(super) fn judged(id: &str) -> bool {
    lock(&HELD).get(id).is_some_and(|at| at.elapsed() < AGAIN)
}

/// States with no turn and nothing asked of the user, in which its agent may close.
const CALM: [&str; 4] = ["idle", "new", "stopped", "failed"];

/// Closes a quiet top-level session's agent and host, or a host left without an agent, judged by
/// its row, then again under a send's locks.
pub(super) fn pass(data: &Path, id: &str, row: &Value) {
    let quiet = log::now_ms().saturating_sub(row["updated"].as_u64().unwrap_or(u64::MAX));
    let empty = |k: &str| row[k].as_array().is_none_or(|l| l.is_empty());
    let calm = row["worker"].is_null()
        && !id.starts_with(TERM)
        && row["archived"].is_null()
        && CALM.contains(&row["state"].as_str().unwrap_or(""))
        && row["running"] != true
        && row["holding"] != true
        && row["computer"] != true
        && row["mark"] != "working"
        && row["workerNeeds"] != true
        && row["queue"].is_null()
        && empty("background")
        && empty("arriving");
    let due = quiet >= limit(row["resumable"] == true).as_millis() as u64;
    let up = || row["child"] == true || owner::state(data, id) != core::fold::Owner::Dead;
    if !calm || judged(id) || !due || !up() {
        return;
    }
    let Some(going) = enter(&GOING, id.to_string()) else {
        return;
    };
    let (data, id) = (data.to_path_buf(), id.to_string());
    std::thread::spawn(move || {
        let _going = going;
        let _one = lock(&CLOSING);
        let done = close(&data, &id);
        if let Err(e) = &done {
            eprintln!("brigadierd: closing session {id}'s agent: {e}");
        }
        if done.is_ok_and(|closed| closed) {
            lock(&HELD).remove(&id);
        } else {
            lock(&HELD).insert(id, Instant::now());
        }
    });
}

pub(super) fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Stops its agent by `idle`, as a finished worker's, then its host, under the locks a send takes,
/// in its order: no turn starts meanwhile. False: something holds it, or its host.
fn close(data: &Path, id: &str) -> io::Result<bool> {
    let dir = core::session_dir(data, id);
    let Some(_queue) = take_lock(&dir.join("queue.lock"))? else {
        return Ok(false);
    };
    // Taken only if free, as the queue's: one held elsewhere never keeps the next from its turn.
    let Some(_fence) = take_lock(&dir.join("worktree.lock"))? else {
        return Ok(false);
    };
    readable(&dir)?;
    let f = core::fold(&dir, true)?.fold;
    let all = procs::all();
    let live = core::fold::live(&f, owner::state(data, id), &dir, &all);
    let status = core::fold::status(&f, &live);
    let state = status["state"].as_str().unwrap_or("");
    let quiet = fs::metadata(dir.join("log"))?.modified()?.elapsed();
    let young = |limit: Duration| quiet.as_ref().is_ok_and(|q| *q < limit);
    let coming = |r: &result::Res| matches!(r.state.as_str(), "written" | "sent" | "sending");
    let held = !CALM.contains(&state)
        || !f.turn.is_none()
        || !f.kept.is_empty()
        || f.pending.wakes()
        || !f.agents.is_empty()
        || f.workers.iter().any(|w| busy(data, w))
        || (live.jobs, live.left.len()) != (0, 0)
        || !queue::row(&dir).is_null()
        || records(data, id).iter().any(|r| busy(data, &r.wid))
        || result::all(data, id).iter().any(|(_, r)| coming(r))
        // An offer, a drawing or a browser tab left to the user asks them with no turn open.
        || f.left_to_user()
        // Between its steps a night has no turn.
        || night(&dir)?
        || (live.child.as_ref()).is_some_and(|c| core::fold::beside(&dir, &all, &f, c.pid, young(IDLE)) > 0)
        || crate::tabs::terminal::running(data, id)
        || young(limit(core::fold::resumable(&f, state)));
    if held || live.child.is_some() && !stop(data, id)? {
        return Ok(false);
    }
    release(data, id, &f)
}

/// Stops an idle agent, a worker's too. False: the computer or the browser is in its hands.
pub(super) fn stop(data: &Path, id: &str) -> io::Result<bool> {
    if crate::computer::holds(id) {
        return Ok(false);
    }
    let stop = || owner::call(data, id, json!({"op": "stop", "by": "idle"}));
    crate::browser::unless_acting(id, stop).map_or(Ok(false), |r| r.map(|_| true))
}

/// Lets go the host of an agent that's closed, under the locks a send holds: the next message or
/// Resume starts one. False: kept, for what the user allowed for the session, which a new host
/// forgets, or for a worker with a question or result still to be written to its log.
pub(super) fn release(data: &Path, id: &str, f: &core::fold::Fold) -> io::Result<bool> {
    let owed = |r: &crate::workers::Record| r.waits || !over(data, id, &r.wid);
    if !f.grants.is_empty() || !f.granting.is_empty() || records(data, id).iter().any(owed) {
        return Ok(false);
    }
    owner::release(data, id).map(|()| true)
}

/// Whether it's in its night. Fails on an Overnight that can't be read, which `load` takes for off.
fn night(dir: &Path) -> io::Result<bool> {
    match fs::read(dir.join("overnight.json")) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        file => Ok(serde_json::from_slice::<core::overnight::Overnight>(&file?)?.night()),
    }
}

/// Fails on a queue, worker's record or result that can't be read, which its readers skip: what
/// can't be judged holds the agent.
fn readable(dir: &Path) -> io::Result<()> {
    queue::held_still(dir)?;
    for kind in ["workers", "results"] {
        let files = match fs::read_dir(dir.join(kind)) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            files => files?,
        };
        for file in files {
            let path = file?.path();
            if path.extension().is_some_and(|x| x == "json") {
                serde_json::from_slice::<serde::de::IgnoredAny>(&fs::read(path)?)?;
            }
        }
    }
    Ok(())
}
