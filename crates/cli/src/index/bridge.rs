//! Hand-offs a session works across, between turns and in them: what Rust knows comes next keeps
//! its row Working, so it never drops to Quiet or Needs you for a moment and jumps back.

use super::Entry;
use brigadier_core::fold::{self, Fold};
use serde_json::Value;
use std::path::Path;

/// What only the daemon knows of a pass's rows: its own switches and rebirths.
pub trait Hooks {
    /// Whether its automatic switch of this row's limit is due or under way.
    fn switching(&mut self, _row: &Value) -> bool {
        false
    }
    /// Whether its last rebirth of session `id` failed and waits to try again.
    fn rebirth_failed(&self, _id: &str) -> bool {
        false
    }
}

impl Hooks for () {}

/// Whether what comes next between its turns wakes it: a worker's result (`results`: its folder
/// has some), or another session's message held for it [D48, D521].
pub(super) fn wakes(
    data: &Path,
    id: &str,
    e: &Entry,
    f: &Fold,
    state: &str,
    results: bool,
) -> bool {
    if e.marks.archived.is_some() {
        return false;
    }
    let between = matches!(state, "idle" | "idle_jobs" | "stopped" | "failed");
    let q = &e.marks.queue;
    (between
        && results
        && !fold::resumable(f, state)
        && crate::workers::will_deliver(data, id, state, f))
        || (between
            && !e.held.1.is_empty()
            && !fold::resumable(f, state)
            && q["paused"] != true
            && q["stopping"] != true
            && crate::peers::held::waking(data, id))
}

/// Whether an active night keeps it working: no Stop of the user's since the night began.
pub(super) fn night(e: &Entry, f: &Fold) -> bool {
    let o = &e.marks.overnight;
    let stopped = f.last.as_ref().is_some_and(|l| {
        l["outcome"] == "stopped"
            && l["ts"].as_u64().unwrap_or(0) >= o.since
            && !matches!(l["reason"].as_str(), Some("overnight" | "stall"))
    });
    o.night() && e.marks.archived.is_none() && !stopped
}

/// Its mark across what Rust does next by itself: a switch or rebirth, a night's next step, or
/// a scheduled Full-access run's ask the schedule denies. `row` takes the switch's hold.
pub(super) fn mark(
    data: &Path,
    e: &Entry,
    f: &Fold,
    row: &mut Value,
    hooks: &mut impl Hooks,
    mark: Option<&'static str>,
) -> Option<&'static str> {
    let id = row["id"].as_str().unwrap_or("").to_string();
    let state = row["state"].as_str().unwrap_or("").to_string();
    let clear = !f.left_to_user(); // no approval card left up for the user
    // The daemon's switch of its limit: its notice waits, told once if the switch fails [C6, D51].
    if hooks.switching(row) {
        if row["notice"]["kind"] == "failed" {
            row["notice"]["held"] = true.into();
        }
        if state != "waiting_answer" {
            row["switching"] = true.into();
        }
        if mark == Some("amber") {
            return Some("working");
        }
    }
    let live = e.marks.archived.is_none() && clear;
    let reborn = matches!(row["rebirth"].as_str(), Some("cut" | "switch" | "back"));
    let ended = matches!(
        state.as_str(),
        "idle" | "idle_jobs" | "stopped" | "failed" | "undelivered" | "interrupted"
    );
    if live && reborn && ended && !hooks.rebirth_failed(&id) {
        return Some("working");
    }
    // A night's pause between its steps, or its own ask it answers in a moment; a card left up
    // and a sign-in still need the user.
    let next = matches!(
        state.as_str(),
        "idle" | "idle_jobs" | "stopped" | "waiting_answer"
    );
    if next && clear && night(e, f) {
        return Some("working");
    }
    if state == "waiting_answer" && live && unattended(data, &id, f, row) {
        return Some("working");
    }
    mark
}

/// A scheduled Full-access run's ask that isn't a question or a plan: denied by itself, nobody
/// there to answer it.
fn unattended(data: &Path, id: &str, f: &Fold, row: &Value) -> bool {
    let Some(turn) = f.turn.as_ref().filter(|t| t.question.is_none()) else {
        return false;
    };
    let asks = (turn.asks.values()).filter(|a| a["to"].is_null());
    !fold::held(f)
        && row["level"] == "full"
        && asks
            .into_iter()
            .all(|a| !a["items"].is_array() && a["action"] != "plan")
        && (row["schedule"].is_string() || !row["worker"].is_null())
        && crate::schedules::unattended(data, id)
}
