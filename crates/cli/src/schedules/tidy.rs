//! Gives a scheduled run's worktree up once the run is over and quiet, and keeps only a schedule's
//! newest finished runs.

use super::runs::{Run, settle};
use super::{change, holds, read};
use crate::tabs::terminal;
use crate::{owner, queue, workers};
use brigadier_core::session::Chosen;
use brigadier_core::{self as core, fold};
use brigadier_frames::{procs, take_lock};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::{Mutex, PoisonError, TryLockError};
use std::time::{Duration, Instant};
use std::{fs, io, thread};

/// How long a run is quiet before its folder goes, and how often the quiet ones are looked at: one
/// kept for its changes may have landed since.
const QUIET: Duration = Duration::from_secs(5 * 60);
/// Finished runs a schedule keeps.
const KEEP: usize = 10;

/// The daemon's other pass: each quiet run with nothing to keep gives its worktree up, judged by its
/// row, then again under a send's locks. Then the runs past the newest `KEEP` go.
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
    let pinned: BTreeSet<String> = (rows.iter())
        .filter(|(_, row)| !row["pinned"].is_null())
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
        if let Err(e) = drop_old(&data, &pinned) {
            eprintln!("brigadierd: clearing old scheduled runs: {e}");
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
    let live = fold::live(&f, owner::state(data, id), &dir, &procs::all());
    if busy(data, id, &f, &live)? {
        return Ok(());
    }
    let team = workers::below(data, id);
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

/// Whether something runs in chat `id` or its workers, will wake it, or did moments ago.
fn busy(data: &Path, id: &str, f: &fold::Fold, live: &fold::Live) -> io::Result<bool> {
    let dir = core::session_dir(data, id);
    let all = procs::all();
    // One at work, or with a result still to come to its lead.
    let active = |wid: &str| {
        let lead = workers::link(data, wid).map_or_else(|| id.to_string(), |l| l.parent);
        workers::at_work(data, wid, &all) || !workers::over(data, &lead, wid)
    };
    let quiet = fs::metadata(dir.join("log"))?.modified()?.elapsed();
    Ok(core::session::closed(&dir).is_some()
        || live.owner == fold::Owner::Frozen
        || !OVER.contains(&fold::status(f, live)["state"].as_str().unwrap_or(""))
        || !f.turn.is_none()
        || f.pending.wakes()
        || !f.agents.is_empty()
        || (live.jobs, live.left.len()) != (0, 0)
        || !queue::row(&dir).is_null()
        || workers::below(data, id).iter().any(|r| active(&r.wid))
        || !terminal::terminals(data, id).is_empty()
        || terminal::running(data, id)
        || core::overnight::load(&dir).night()
        || crate::computer::holds(id)
        || quiet.is_ok_and(|q| q < QUIET))
}

/// Each schedule keeps its newest `KEEP` finished runs. An older one goes with its chat; one that
/// waits, works, holds something to keep or has the user's words stays. In a chat runs share, only
/// the run's line goes.
fn drop_old(data: &Path, pinned: &BTreeSet<String>) -> io::Result<()> {
    settle(data)?;
    for s in read(data)?.schedules {
        let (mut finished, mut gone) = (0, vec![]);
        for run in &s.runs {
            let ended = run.how.is_some() || run.error.is_some();
            // The chat that set it up, or a run still going on.
            if run.session.is_some() && run.turn.is_none() || run.turn.is_some() && !ended {
                continue;
            }
            // One that never started counts for none, and goes with those of its time.
            finished += usize::from(run.ran.is_some());
            if finished <= KEEP && (run.ran.is_some() || finished < KEEP) {
                continue;
            }
            let shares = |id: &String| {
                let runs = s.runs.iter().filter(|r| r.session.as_ref() == Some(id));
                s.chat.as_ref() == Some(id) || runs.count() > 1
            };
            let own = run.chat().filter(|id| !shares(id));
            match own.map_or(Ok(true), |id| drop_chat(data, &id, run, pinned)) {
                Ok(true) => gone.push((run.due, run.turn.clone())),
                Ok(false) => {}
                Err(e) => eprintln!("brigadierd: clearing an old run of {}: {e}", s.id),
            }
        }
        if gone.is_empty() {
            continue;
        }
        change(data, |saved| {
            if let Some(s) = saved.schedules.iter_mut().find(|each| each.id == s.id) {
                s.runs.retain(|r| !gone.contains(&(r.due, r.turn.clone())));
            }
            Ok((true, ()))
        })?;
    }
    Ok(())
}

/// Deletes an old run's own chat, its workers with it; false if it has to stay.
fn drop_chat(data: &Path, id: &str, run: &Run, pinned: &BTreeSet<String>) -> io::Result<bool> {
    let dir = core::session_dir(data, id);
    if !dir.join("session.json").exists() {
        return Ok(true);
    }
    if pinned.contains(id) || crate::pins::has_session(data, id) {
        return Ok(false);
    }
    {
        // As above: no message comes in between the look and the mark.
        let Some(_queue) = take_lock(&dir.join("queue.lock"))? else {
            return Ok(false);
        };
        let f = core::fold(&dir, true)?.fold;
        let live = fold::live(&f, owner::state(data, id), &dir, &procs::all());
        let team = workers::below_ids(data, id);
        let wrote = |id: &str, turn| wrote_in(&core::session_dir(data, id), turn);
        if busy(data, id, &f, &live)?
            || wrote(id, run.turn.as_deref())
            || team.iter().any(|w| wrote(w, None))
            || !holds::unmerged(data, id).is_empty()
            || !core::worktrees::lost::losses(data, &[&[id.to_string()][..], &team].concat(), true)
                .is_empty()
        {
            return Ok(false);
        }
        core::session::begin_delete(&dir, &Chosen::All(false))?;
    }
    match workers::delete(data, id, &Chosen::All(false)) {
        Ok(done) => Ok(done["ok"] == true),
        // Its family's delete is on record and tried again (family.rs): it stays marked till then.
        Err(e) if workers::closing(data, id) => Err(e),
        // Nothing went, so its row comes back and a later pass tries again.
        Err(e) => core::session::unbegin_delete(&dir).and(Err(e)),
    }
}

/// Whether the user wrote there or answered something: `turn`'s own message aside in a run's chat,
/// what its lead gave it in a worker's. A log that can't be read says yes.
fn wrote_in(dir: &Path, turn: Option<&str>) -> bool {
    let mut wrote = false;
    let read = core::read(dir, |item| {
        if item["kind"] != "input" {
            return;
        }
        let control = &item["control"];
        // A resend of the run's message is `<turn>.r…`.
        let other = |t| !item["cid"].as_str().is_some_and(|c| c.starts_with(t));
        wrote |= item["direct"] == true
            || (control.is_null() && item["origin"] == "user" && turn.is_some_and(other))
            || (control["kind"] == "answer" && control["by"].is_null());
    });
    wrote || read.is_err()
}
