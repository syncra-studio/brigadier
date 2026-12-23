//! A session of the user's own, not a worker, that has gone quiet: its agent's process is closed as
//! a finished worker's is (left.rs), its host kept, and its next message starts it again on the same
//! conversation. Never while anything would be lost or is waited on: a turn, a Stop's Resume, a
//! question, approval or sign-in, a queued or arriving message, what it runs in the background or in
//! a terminal, the computer or the browser in its hands, a worker at work, or an MCP server of its
//! agent's but Brigadier's own, whose state the stop of the agent's group would end.

use super::left::{CLOSING, IDLE};
use crate::workers::{busy, records, result};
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

/// The worker's limit, which `BRIGADIER_QUIET_SECS` shortens for a run.
fn limit() -> Duration {
    let secs = std::env::var("BRIGADIER_QUIET_SECS").ok();
    secs.and_then(|s| s.parse().ok())
        .map_or(IDLE, Duration::from_secs)
}

/// When each was last found held, by id: judged again only after `AGAIN`, so one held for good
/// neither takes every turn of `CLOSING` from the rest nor costs a look at all processes each pass.
static HELD: Mutex<BTreeMap<String, Instant>> = Mutex::new(BTreeMap::new());
const AGAIN: Duration = Duration::from_secs(60);

/// States with no turn and nothing asked of the user, in which its agent may close.
const CALM: [&str; 4] = ["idle", "new", "stopped", "failed"];

/// Closes a quiet top-level session's agent, judged by its row, then again under a send's locks.
pub(super) fn pass(data: &Path, id: &str, row: &Value) {
    let quiet = log::now_ms().saturating_sub(row["updated"].as_u64().unwrap_or(u64::MAX));
    let empty = |k: &str| row[k].as_array().is_none_or(|l| l.is_empty());
    let calm = row["worker"].is_null()
        && row["child"] == true
        && !id.starts_with(TERM)
        && row["archived"].is_null()
        && CALM.contains(&row["state"].as_str().unwrap_or(""))
        && row["running"] != true
        && row["resumable"] != true
        && row["holding"] != true
        && row["computer"] != true
        && row["mark"] != "working"
        && row["workerNeeds"] != true
        && row["queue"].is_null()
        && empty("background")
        && empty("arriving");
    let judged = lock(&HELD).get(id).is_some_and(|at| at.elapsed() < AGAIN);
    if !calm || judged || quiet < limit().as_millis() as u64 {
        return;
    }
    let (data, id) = (data.to_path_buf(), id.to_string());
    std::thread::spawn(move || {
        let Ok(_one) = CLOSING.try_lock() else {
            return;
        };
        match close(&data, &id) {
            Ok(true) => drop(lock(&HELD).remove(&id)),
            Ok(false) => drop(lock(&HELD).insert(id, Instant::now())),
            Err(e) => eprintln!("brigadierd: closing session {id}'s agent: {e}"),
        }
    });
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Stops its agent by `idle`, as a finished worker's, under the locks a send takes, in its order:
/// no turn starts meanwhile. False: something holds it.
fn close(data: &Path, id: &str) -> io::Result<bool> {
    let dir = core::session_dir(data, id);
    let Some(_queue) = take_lock(&dir.join("queue.lock"))? else {
        return Ok(false);
    };
    // Taken only if free, as the queue's: one held elsewhere never keeps the next from its turn.
    let Some(_fence) = take_lock(&dir.join("worktree.lock"))? else {
        return Ok(false);
    };
    let f = core::fold(&dir, true)?.fold;
    let all = procs::all();
    let live = core::fold::live(&f, owner::state(data, id), &dir, &all);
    let Some(child) = live.child else {
        return Ok(true);
    };
    let state = core::fold::status(&f, &live)["state"].clone();
    let quiet = fs::metadata(dir.join("log"))?.modified()?.elapsed();
    let coming = |r: &result::Res| matches!(r.state.as_str(), "written" | "sent" | "sending");
    let held = !CALM.contains(&state.as_str().unwrap_or(""))
        || !f.turn.is_none()
        || !f.kept.is_empty()
        || f.pending.wakes()
        || !f.agents.is_empty()
        || f.workers.iter().any(|w| busy(data, w))
        || (live.jobs, live.left.len()) != (0, 0)
        || !queue::row(&dir).is_null()
        || records(data, id).iter().any(|r| busy(data, &r.wid))
        || result::all(data, id).iter().any(|(_, r)| coming(r))
        || core::fold::beside(&all, child.pid) > 0
        || crate::tabs::terminal::running(data, id)
        || quiet.is_ok_and(|q| q < limit());
    if held || crate::computer::holds(id) {
        return Ok(false);
    }
    let stop = || owner::call(data, id, json!({"op": "stop", "by": "idle"}));
    crate::browser::unless_acting(id, stop).map_or(Ok(false), |r| r.map(|_| true))
}
