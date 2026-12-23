//! Gives a scheduled run's worktree up once the run is over and quiet.

use crate::tabs::terminal;
use crate::{owner, queue, workers};
use brigadier_core::{self as core, fold};
use brigadier_frames::{procs, take_lock};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::{Mutex, PoisonError, TryLockError};
use std::time::{Duration, Instant};
use std::{fs, io, thread};

/// How long a run is quiet before its folder goes, and how often the quiet ones are looked at: one
/// kept for its changes may have landed since.
const QUIET: Duration = Duration::from_secs(5 * 60);

/// The daemon's other pass: each quiet run with nothing to keep gives its worktree up, judged by its
/// row, then again under a send's locks.
pub fn tidy(data: &Path, rows: &BTreeMap<String, Value>) {
    static LAST: Mutex<Option<Instant>> = Mutex::new(None);
    static TIDYING: Mutex<()> = Mutex::new(());
    let mut last = LAST.lock().unwrap_or_else(PoisonError::into_inner);
    if last.is_some_and(|l| l.elapsed() < QUIET) {
        return;
    }
    *last = Some(Instant::now());
    let empty = |v: &Value| v.as_array().is_none_or(|l| l.is_empty());
    let quiet = |row: &Value| {
        !row["schedule"].is_null()
            && row["archived"].is_null()
            && OVER.contains(&row["state"].as_str().unwrap_or(""))
            && !matches!(row["mark"].as_str(), Some("needs" | "working"))
            && row["holding"] != true
            && row["optimizing"] != true
            // Resume and these go on by themselves, without a send to bring the folder back.
            && row["resumable"] != true
            && ["reset", "rebirth", "reconnect", "queue"].iter().all(|k| row[k].is_null())
            && ["background", "arriving"].iter().all(|k| empty(&row[k]))
    };
    let ids: Vec<String> = (rows.iter().filter(|(_, row)| quiet(row)))
        .map(|(id, _)| id.clone())
        .collect();
    let data = data.to_path_buf();
    thread::spawn(move || {
        let _one = match TIDYING.try_lock() {
            Ok(one) => one,
            Err(TryLockError::Poisoned(one)) => one.into_inner(),
            Err(TryLockError::WouldBlock) => return,
        };
        for id in ids {
            if let Err(e) = give_up(&data, &id) {
                eprintln!("brigadierd: freeing scheduled run {id}'s folder: {e}");
            }
        }
    });
}

/// States a run is over in.
const OVER: [&str; 3] = ["idle", "stopped", "failed"];

/// Stops run `id`'s idle agent and frees its worktree and `tmp`, unless something runs in it or will
/// wake it. A worktree with work that isn't saved and merged stays, its workers' work too, and only
/// its build output goes. Its next message or terminal brings the folder back (`workers::bring_back`).
fn give_up(data: &Path, id: &str) -> io::Result<()> {
    let dir = core::session_dir(data, id);
    let (present, tmp) = (core::worktrees::present(&dir), core::background::tmp(&dir));
    if !present && !tmp.exists() {
        return Ok(());
    }
    // Taken only if free, in a send's order: no turn starts meanwhile.
    let Some(_queue) = take_lock(&dir.join("queue.lock"))? else {
        return Ok(());
    };
    let Some(_fence) = take_lock(&dir.join("worktree.lock"))? else {
        return Ok(());
    };
    let spec = core::load(data, id)?;
    let f = core::fold(&dir, true)?.fold;
    let all = procs::all();
    let live = fold::live(&f, owner::state(data, id), &dir, &all);
    let team = workers::below(data, id);
    // One at work, or with a result still to come to its lead.
    let active = |wid: &str| {
        let lead = workers::link(data, wid).map_or_else(|| id.to_string(), |l| l.parent);
        workers::at_work(data, wid, &all) || !workers::over(data, &lead, wid)
    };
    let quiet = fs::metadata(dir.join("log"))?.modified()?.elapsed();
    let held = core::session::closed(&dir).is_some()
        || live.owner == fold::Owner::Frozen
        || !OVER.contains(&fold::status(&f, &live)["state"].as_str().unwrap_or(""))
        || !f.turn.is_none()
        || f.pending.wakes()
        || !f.agents.is_empty()
        || (live.jobs, live.left.len()) != (0, 0)
        || !queue::row(&dir).is_null()
        || team.iter().any(|r| active(&r.wid))
        || !terminal::terminals(data, id).is_empty()
        || terminal::running(data, id)
        || core::overnight::load(&dir).night()
        || crate::computer::holds(id)
        || quiet.is_ok_and(|q| q < QUIET);
    if held {
        return Ok(());
    }
    let landed = |r: &workers::Record| {
        matches!(
            core::worktrees::unlanded(&core::session_dir(data, &r.wid)),
            Ok(None)
        )
    };
    let free = present && team.iter().all(landed) && core::session::freeable(data, &spec);
    let built = match present && !free {
        true => core::session::built(data, &spec)?,
        false => vec![],
    };
    // A repository in there may hold work of its own.
    let temp = tmp.exists() && !core::worktrees::lost::repo_inside(&tmp, &[]);
    if !free && !temp && built.is_empty() {
        return Ok(());
    }
    if live.child.is_some() {
        let stop = || owner::call(data, id, json!({"op": "stop", "by": "idle"}));
        let Some(stopped) = crate::browser::unless_acting(id, stop) else {
            return Ok(());
        };
        stopped?;
    }
    if free {
        core::session::free_finished(data, &spec)?;
    } else if !built.is_empty() {
        core::session::unbuild(&spec, &built)?;
        core::session::unbuilt(&dir)?;
    }
    if temp {
        core::background::drop_temp(&dir)?;
    }
    Ok(())
}
