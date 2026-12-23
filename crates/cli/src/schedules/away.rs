//! A scheduled run with nobody at the computer: its asks, and its one chat stuck on the last run.

use super::{MIN, Schedule, read, runs::Run};
use crate::overnight::{BEGIN_MS, JOBS_MS, SILENT_MS, halt};
use crate::{control, owner, sessions};
use brigadier_core as core;
use brigadier_frames::{log, procs};
use serde_json::json;
use std::io;
use std::path::Path;

/// Not again while its row stays the same.
const NEVER: u64 = u64::MAX / 2;

/// Whether session `id`, or the chat it works for, is on a scheduled run's turn: nobody is there
/// to answer it. A list that can't be read says no.
pub fn unattended(data: &Path, id: &str) -> bool {
    on_run(data, id).is_some()
}

/// Scheduled run `id`'s question, told once it waited its schedule's `decide` minutes that nobody
/// answered and to decide itself; else how long until then (ms).
pub fn decide(data: &Path, id: &str) -> io::Result<u64> {
    let Some(after) = on_run(data, id).and_then(|s| s.decide) else {
        return Ok(NEVER);
    };
    let f = core::fold(&core::session_dir(data, id), true)?.fold;
    let Some(turn) = f.turn.as_ref() else {
        return Ok(2_000);
    };
    let minutes = if after == 1 {
        "1 minute".into()
    } else {
        format!("{after} minutes")
    };
    let text = format!(
        "This is a scheduled run and nobody answered in {minutes}. Decide it yourself and say what you assumed."
    );
    // Each question by its own wait: a later one isn't told before its time.
    let mut next: Option<u64> = None;
    for (request, r) in &turn.asks {
        // One whose agent refused this once stays up for the user.
        if !r["to"].is_null() || !r["items"].is_array() || r["tried"].is_u64() {
            continue;
        }
        let asked = r["asked"].as_u64().unwrap_or(turn.asked_at);
        match (asked + after * MIN).saturating_sub(log::now_ms()) {
            0 => drop(control::reply(data, id, request, &text, "overnight")?),
            left => next = Some(next.map_or(left, |n| n.min(left))),
        }
    }
    Ok(next.unwrap_or(2_000))
}

/// The schedule whose run's turn session `id`, or the chat it works for, is on.
fn on_run(data: &Path, id: &str) -> Option<Schedule> {
    let chat = crate::workers::place(data, id).0;
    let f = core::fold(&core::session_dir(data, &chat), true).ok()?.fold;
    let turn = f.turn.as_ref().map(|t| t.report());
    let mut turn = turn.or_else(|| f.last.as_ref().and_then(|l| l["id"].as_str()))?;
    // Back through carry-ons to the turn the run started.
    while let Some((of, _)) = f.carried.iter().find(|(_, to)| to.as_str() == turn) {
        turn = of;
    }
    let ran = |r: &Run| r.session.as_deref() == Some(&chat) && r.turn.as_deref() == Some(turn);
    let saved = read(data).ok()?;
    saved.schedules.into_iter().find(|s| s.runs.iter().any(ran))
}

/// Whether chat `sid` is still on its last run. A schedule's `one` chat that's stuck isn't: its next
/// run goes on in it.
pub(super) fn busy(data: &Path, sid: &str, one: bool, all: &[procs::Proc]) -> bool {
    sessions::working(data, sid, all) && !(one && stuck(data, sid, all).is_some())
}

/// Why a busy chat won't get on by itself, as its turn's stop is logged `by`: "unanswered" (it waits
/// on a user who isn't there), "overnight" (it hung), or "" for no turn, only background jobs left
/// running. By Overnight's own waits.
fn stuck(data: &Path, sid: &str, all: &[procs::Proc]) -> Option<&'static str> {
    let dir = core::session_dir(data, sid);
    let f = core::fold(&dir, true).ok()?.fold;
    let live = core::fold::live(&f, owner::state(data, sid), &dir, all);
    if live.owner == core::fold::Owner::Frozen {
        return None;
    }
    let waited = |since: u64| log::now_ms().saturating_sub(since.max(log::woke_ms()));
    let Some(turn) = f.turn.as_ref() else {
        let ended = f.last.as_ref().and_then(|l| l["ts"].as_u64())?;
        return (waited(ended) >= JOBS_MS).then_some("");
    };
    let row = core::fold::status(&f, &live);
    let asked = match turn.asks.is_empty() {
        true => f.last_out,
        false => turn.asked_at,
    };
    let silent = row["reason"]["silent_ms"].as_u64().unwrap_or(SILENT_MS);
    match row["state"].as_str()? {
        "waiting_answer" if waited(asked) >= SILENT_MS => Some("unanswered"),
        "stalled" if silent >= SILENT_MS => Some("overnight"),
        "no_turn_started" if row["reason"].as_u64()? >= BEGIN_MS => Some("overnight"),
        _ => None,
    }
}

/// Readies a schedule's one chat for its next run: a stuck turn is stopped, never answered, and a
/// worktree removed by hand is put back.
pub(super) fn make_ready(data: &Path, sid: &str) -> io::Result<()> {
    let dir = core::session_dir(data, sid);
    let all = procs::all();
    if sessions::working(data, sid, &all) {
        let by = stuck(data, sid, &all);
        if let Some(by) = by.filter(|by| !by.is_empty()) {
            halt(data, sid, by)?;
        }
        // Sent to an open turn, the message would answer its question.
        if by.is_none() || !core::fold(&dir, true)?.fold.turn.is_none() {
            return Err(io::Error::other(
                "Its chat is still working on the last run.",
            ));
        }
        // What came of the last run, while its turn is still its chat's last.
        super::settle(data)?;
    }
    if gone(&dir) {
        // What's left of its agent runs in the folder that's gone.
        let _ = owner::call(data, sid, json!({"op": "stop", "by": "idle"}));
        let all = procs::all();
        core::worktrees::restore_missing(data, sid, &|s| sessions::working(data, &s.id, &all))?;
    }
    Ok(())
}

/// Whether the worktree its chat has isn't there.
fn gone(dir: &Path) -> bool {
    core::worktrees::folder(dir).is_some_and(|p| !p.exists())
}

/// Whether chat `sid`'s worktree is gone and all its work with it, so no run can go on there.
pub(super) fn lost(data: &Path, sid: &str) -> bool {
    let dir = core::session_dir(data, sid);
    gone(&dir) && matches!(core::worktrees::unrestorable(&dir), Ok(true))
}
