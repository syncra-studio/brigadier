//! A scheduled run's asks, with nobody at the computer to answer them.

use super::{MIN, Schedule, read, runs::Run};
use crate::control;
use brigadier_core as core;
use brigadier_frames::log;
use serde_json::Value;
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
    if !(turn.asks.values()).any(|r| r["to"].is_null() && r["items"].is_array()) {
        return Ok(2_000);
    }
    let left = (turn.asked_at + after * MIN).saturating_sub(log::now_ms());
    if left > 0 {
        return Ok(left);
    }
    let minutes = if after == 1 {
        "1 minute".into()
    } else {
        format!("{after} minutes")
    };
    let text = format!(
        "This is a scheduled run and nobody answered in {minutes}. Decide it yourself and say what you assumed."
    );
    control::reply(data, id, &text, &Value::Null, None, Some("overnight"))?;
    Ok(2_000)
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
