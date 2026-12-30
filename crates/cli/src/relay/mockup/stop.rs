//! Ending a board's agents, by the board's own Stop or one's End: the board shows it at once, then
//! their turns end.

use super::rounds;
use brigadier_core::board::{self, Agent, Board, Frame};
use brigadier_core::{self as core};
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Ends the turns at work, nothing else: pages, their servers and idle agents stay. The round being
/// drawn ends with what can be seen, its source kept. Adds the agents stopped. `only`: that one
/// agent.
pub(super) fn mark(dir: &Path, b: &mut Board, only: Option<&str>, stopped: &mut Vec<String>) {
    let (live, at): (Vec<String>, Vec<String>) = (b.agents.iter())
        .filter(|a| at_work(a))
        .filter(|a| only.is_none_or(|w| w == a.id))
        .map(|a| (a.id.clone(), a.frame.clone()))
        .unzip();
    // The set's worker, or the chat's own agent, stops drawing the round.
    if only.is_none_or(|w| b.on("", "designer").is_some_and(|a| a.id == w)) {
        b.end("stopped");
        rounds::sources(dir, b);
    }
    halted(b, live, |f| only.is_none() || at.contains(f), stopped);
}

/// Stops only `frame`'s live agents on `b`: a design's whole round, while it's drawn.
pub(super) fn mark_frame(dir: &Path, b: &mut Board, frame: &str, stopped: &mut Vec<String>) {
    let round = b.frame(frame).filter(|f| f.kind == "direction");
    let round = round.map(Frame::nth_round);
    if round.is_some() && b.going().map(|r| r.round) == round {
        match b.on("", "designer").map(|a| a.id.clone()) {
            Some(w) => return mark(dir, b, Some(&w), stopped),
            None => {
                b.end("stopped");
                rounds::sources(dir, b);
            }
        }
    }
    let live: Vec<String> = (b.agents.iter())
        .filter(|a| a.frame == frame && at_work(a))
        .map(|a| a.id.clone())
        .collect();
    halted(b, live, |f| f == frame, stopped);
}

/// What is being made on `b` now, in the words its Stop is said with.
pub(super) fn doing(b: &Board) -> Vec<String> {
    let mut all = Vec::new();
    if b.going().is_some() {
        all.push(match b.title.as_str() {
            "" => "drawing the designs".into(),
            title => format!("drawing {title}"),
        });
    }
    if let Some(f) = b.frames.iter().rev().find(|f| f.kind == "built") {
        if f.state == "drawing" {
            all.push(format!("building {}", picked(b)));
        } else if b.agents.iter().any(|a| a.frame == f.id && at_work(a)) {
            // Already built: its Stop ends the change alone.
            all.push(format!("changing {}", picked(b)));
        }
    }
    all
}

/// The design being built, by name.
fn picked(b: &Board) -> &str {
    let f = b.picked.as_deref().and_then(|p| b.frame(p));
    f.map_or("the design", Frame::called)
}

fn at_work(a: &Agent) -> bool {
    matches!(a.state.as_str(), "working" | "waiting")
}

/// Agents `live` and the frames `its` holds for, stopped on the board.
fn halted(
    b: &mut Board,
    live: Vec<String>,
    its: impl Fn(&String) -> bool,
    stopped: &mut Vec<String>,
) {
    for a in b.agents.iter_mut().filter(|a| live.contains(&a.id)) {
        (a.state, a.line) = ("stopped".into(), "Stopped".into());
    }
    for f in (b.frames.iter_mut()).filter(|f| f.state == "drawing" && its(&f.id)) {
        (f.state, f.step) = ("stopped".into(), None);
    }
    super::designed(b);
    stopped.extend(live);
}

/// The board's agents whose Stop is under way: till their stopped turns have reported, a Continue
/// would land in a queue Stop holds, and their stopped end come after it.
static STOPPING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// Whether agent `wid`'s Stop is still under way.
pub(super) fn stopping(wid: &str) -> bool {
    STOPPING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(wid)
}

/// The user's Stop of the board's agents, as the Agents tab's.
pub(super) fn stop(data: &Path, session: &str, ids: &[String]) {
    // The lead itself, when it built, is no worker of its own.
    let ids: Vec<String> = (ids.iter())
        .filter(|w| !w.is_empty() && *w != session)
        .cloned()
        .collect();
    if ids.is_empty() {
        return;
    }
    STOPPING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .extend(ids.iter().cloned());
    let (data, session) = (data.to_path_buf(), session.to_string());
    std::thread::spawn(move || {
        if let Err(e) = workers_stop(&data, &session, &ids) {
            eprintln!("brigadierd: board stop: {e}");
        }
        stopped(&data, &ids);
    });
}

fn workers_stop(data: &Path, session: &str, ids: &[String]) -> std::io::Result<()> {
    crate::workers::end_each(data, session, ids)
}

/// Agents `ids`' turns have ended: their ends told.
fn stopped(data: &Path, ids: &[String]) {
    for w in ids {
        let _ = crate::workers::write_ended(data, w, false);
        while crate::workers::result_writing(w) {
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    STOPPING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .retain(|w| !ids.contains(w));
}

/// Worker `wid`'s own End (`halt`), from its row or its lead: where it's at work on its lead's
/// board, that shows it as the board's Stop of it alone would.
pub(crate) fn ending<T>(data: &Path, lead: &str, wid: &str, halt: impl FnOnce() -> T) -> T {
    let dir = core::session_dir(data, lead);
    let on = |b: &Board| b.agent(wid).is_some();
    if stopping(wid) || !board::read(&dir).is_some_and(|b| b.all().any(on)) {
        return halt();
    }
    let marked = board::update_on(&dir, on, |b| {
        let mut live = Vec::new();
        mark(&dir, b, Some(wid), &mut live);
        (!live.is_empty()).then_some(()).ok_or_else(String::new)
    });
    if marked.is_err() {
        return halt();
    }
    let ids = [wid.to_string()];
    STOPPING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .extend(ids.iter().cloned());
    let halted = halt();
    stopped(data, &ids);
    halted
}

/// The user's End (`halt`) of workers `ids` of `session`, from its rows: what it stopped on the
/// board is said in the chat, as the board's own Stop says it.
pub(crate) fn pressed<T, E>(
    data: &Path,
    session: &str,
    ids: &[String],
    halt: impl FnOnce() -> Result<T, E>,
) -> Result<T, E> {
    let dir = core::session_dir(data, session);
    let theirs = |b: &&Board| (b.agents.iter()).any(|a| at_work(a) && ids.contains(&a.id));
    let was: Vec<(u32, Vec<String>)> = (board::read(&dir).iter().flat_map(Board::all))
        .filter(theirs)
        .map(|b| (b.id, doing(b)))
        .collect();
    let halted = halt()?;
    if was.is_empty() {
        return Ok(halted);
    }
    let now = board::read(&dir);
    let mut ended = Vec::new();
    for (id, was) in was {
        let left = (now.iter().flat_map(Board::all)).find(|b| b.id == id);
        let left = left.map(doing).unwrap_or_default();
        ended.extend(was.into_iter().filter(|w| !left.contains(w)));
    }
    if !ended.is_empty() {
        super::press(data, session, &format!("Stopped {}", ended.join(" and ")));
    }
    Ok(halted)
}

/// Ends builders `ids` and drops their work, waiting until it's done. Err, their work kept: one
/// already merged, or didn't stop.
pub(super) fn undo(data: &Path, session: &str, ids: &[String]) -> Result<(), String> {
    // One whose worker was deleted has nothing left to stop.
    let ids: Vec<String> = (ids.iter())
        .filter(|w| crate::workers::record(data, session, w).is_some())
        .cloned()
        .collect();
    if ids.is_empty() {
        return Ok(());
    }
    let merged = |then: &str| match ids.iter().any(|w| already_merged(data, w)) {
        true => Err(format!("This build already merged, so {then}.")),
        false => Ok(()),
    };
    merged("stopping it won't undo those changes")?;
    let kept = |e: String| format!("The builder didn't stop, so its work was kept: {e}");
    workers_stop(data, session, &ids).map_err(|e| kept(e.to_string()))?;
    for w in &ids {
        let _ = crate::workers::write_ended(data, w, false);
        let until = Instant::now() + Duration::from_secs(5);
        while crate::workers::result_writing(w) {
            if Instant::now() >= until {
                return Err(kept("it's still finishing. Try again in a moment.".into()));
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    merged("its changes weren't undone")?;
    ids.iter().for_each(|w| drop_unmerged(data, w));
    Ok(())
}

/// Stops building `frame` (the picked design or its Built frame): ends its builder, drops its
/// unmerged work, clears the pick and removes the Built frame, so the board is as before Build.
/// Refuses without undoing if the builder already merged or didn't stop.
pub(super) fn cancel(data: &Path, session: &str, frame: &str) -> Result<(), String> {
    let dir = core::session_dir(data, session);
    let b = board::read_on(&dir, |b| b.has(frame)).ok_or(super::cmd::NONE)?;
    let built = b.frames.iter().rev().find(|f| f.kind == "built");
    let built = (built.filter(|f| f.id == frame || b.picked.as_deref() == Some(frame)))
        .ok_or("That frame isn't being built.")?
        .id
        .clone();
    let builders = |b: &Board| -> Vec<String> {
        (b.agents.iter())
            .filter(|a| a.frame == built && a.id != session)
            .map(|a| a.id.clone())
            .collect()
    };
    let known = builders(&b);
    undo(data, session, &known)?;
    let (_, (name, late)) = board::update_on(
        &dir,
        |b| b.has(&built),
        |b| {
            // Another build was picked while this one's builder stopped: that one goes on.
            if !b.has(&built) {
                return Ok((None, vec![]));
            }
            let name = picked(b).to_string();
            let late = builders(b).into_iter().filter(|w| !known.contains(w));
            let late = late.collect::<Vec<_>>();
            b.remove_frame(&built);
            (b.picked, b.phase) = (None, "designing".into());
            super::designed(b);
            Ok((Some(name), late))
        },
    )?;
    if let Some(name) = name {
        super::press(data, session, &format!("Stopped building {name}"));
    }
    // One that joined meanwhile.
    if let Err(e) = undo(data, session, &late) {
        eprintln!("brigadierd: board build stop: {e}");
    }
    Ok(())
}

/// Whether builder worker `wid` already merged commits into its base branch.
fn already_merged(data: &Path, wid: &str) -> bool {
    let dir = core::session_dir(data, wid);
    if crate::workers::link(data, wid).is_some_and(|l| l.last["merged"] == true) {
        return true;
    }
    if crate::workers::read_json::<serde_json::Value>(&dir.join("merge.json"))
        .is_some_and(|m| m["state"] == "merged")
    {
        return true;
    }
    let merged_rec = |rec: &Path| {
        let Some(lands) = core::worktrees::lands(rec).ok().flatten() else {
            return false;
        };
        let Some(branch) = lands.branch.as_deref() else {
            return false;
        };
        let ahead = crate::workers::git(
            &lands.repo.to_string_lossy(),
            &[
                "rev-list",
                "--count",
                &format!("{}..{branch}", lands.base_commit),
            ],
        )
        .and_then(|n| n.trim().parse::<u64>().ok())
        .unwrap_or(0);
        ahead > 0 && core::worktrees::merged(rec).unwrap_or(false)
    };
    merged_rec(&dir)
        || core::folder::claims(&dir)
            .iter()
            .any(|(_, r)| merged_rec(r))
}

/// Drops a stopped builder's unmerged worktree, branch and claimed repo copies.
fn drop_unmerged(data: &Path, wid: &str) {
    let wdir = core::session_dir(data, wid);
    crate::preview::release_held(&wdir);
    let _ = std::fs::remove_file(wdir.join("merge.json"));
    for (_, rec) in core::folder::claims(&wdir) {
        if let Ok(_lock) = core::worktrees::lock(&rec)
            && core::worktrees::delete(&rec, true).is_ok()
        {
            let _ = std::fs::remove_file(rec.join(core::worktrees::RECORD));
        }
    }
    if let Ok(_lock) = core::worktrees::lock(&wdir) {
        if let Err(e) = core::worktrees::delete(&wdir, true) {
            eprintln!("brigadierd: board stop drop worktree {wid}: {e}");
        } else {
            let _ = std::fs::remove_file(wdir.join(core::worktrees::RECORD));
        }
    }
}
