//! Keeps reviews from holding a worker's result forever: atomic link/report updates, recovery
//! from interrupted sends or finished/dropped fix turns, release on Stop, and flagging to the lead
//! when a review stays in the same state with nothing running.

use super::{Link, link, lock, off, result, write_json};
use crate::workers::read_json;
use crate::{peers, queue};
use brigadier_core::{self as core, fold::Fold};
use brigadier_frames::log;
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::Path;
use std::time::UNIX_EPOCH;

/// How long a review may stay in the same state with nothing running before the lead is warned.
const STUCK_MS: u64 = 5 * 60_000;

/// Saves `l.review` under the worker's queue lock without clobbering concurrent `report`/`last`
/// updates from peer sends or stops, stamping `state_at` whenever `state` changes.
pub(super) fn save_review(
    data: &Path,
    id: &str,
    l: &Link,
    drop_turn: Option<&str>,
    add_turn: Option<&str>,
) -> io::Result<()> {
    let dir = core::session_dir(data, id);
    let _lock = queue::hold(&dir)?;
    let mut cur = link(data, id).unwrap_or_else(|| l.clone());
    let mut review = l.review.clone();
    if review["state"] != cur.review["state"] && review["state"].is_string() {
        review["state_at"] = log::now_ms().into();
    } else if review["state_at"].is_null() && cur.review["state_at"].is_number() {
        review["state_at"] = cur.review["state_at"].clone();
    }
    cur.review = review;
    let drop_turn = drop_turn.filter(|t| !t.is_empty());
    let add_turn = add_turn.filter(|t| !t.is_empty());
    if drop_turn.is_some() || add_turn.is_some() {
        // A turn carried on (rebirth, limit switch, steer) is the same turn under its new id.
        let f = core::fold(&dir, true).map(|f| f.fold).unwrap_or_default();
        if let Some(t) = drop_turn {
            let t = carried(&f, t);
            cur.report.retain(|r| carried(&f, r) != t);
        }
        if let Some(t) = add_turn {
            let ct = carried(&f, t);
            if !cur.report.iter().any(|r| r == t || carried(&f, r) == ct) {
                cur.report.push(t.into());
            }
        }
    }
    write_json(&dir.join("worker.json"), &cur)
}

/// One step forward from `id`: a limit switch/reconnect or own-turn steer (`result::step`), else a
/// logged rebirth (`rb-<id>` or `rb-<wake>`).
fn follow(f: &Fold, id: &str) -> Option<String> {
    if let Some(next) = result::step(f, id) {
        return Some(next);
    }
    let has = |cid: &str| f.cids.contains_key(cid) || f.turns().any(|t| t.id == cid);
    let rb = format!("rb-{id}");
    if has(&rb) {
        return Some(rb);
    }
    f.ends.get(id).into_iter().flatten().rev().find_map(|e| {
        let rb = format!("rb-{}", e.id);
        (e.id != id && has(&rb)).then_some(rb)
    })
}

/// True when `report` is an unlogged rebirth id (`rb-<turn>` or `rb-<wake>`) already written by
/// `rebirth::run` for `turn`.
fn pending_rebirth(f: &Fold, turn: &str, report: &str) -> bool {
    let Some(base) = report.strip_prefix("rb-") else {
        return false;
    };
    base == turn || f.ends.get(turn).into_iter().flatten().any(|e| e.id == base)
}

/// Follows a turn id across carried-on turns (limit switch, reconnect, steer as own turn, rebirth).
pub(super) fn carried(f: &Fold, id: &str) -> String {
    let mut cur = id.to_string();
    let mut seen = Vec::new();
    while let Some(next) = follow(f, &cur) {
        if next == cur || seen.contains(&next) {
            break;
        }
        seen.push(cur);
        cur = next;
    }
    cur
}

/// The latest recorded root of a review's fix pass: the last queued carry-on (`fix_on`), else its
/// initial `fix` turn.
fn fix_base(r: &Value) -> Option<&str> {
    r["fix_on"]
        .as_array()
        .and_then(|a| a.last())
        .and_then(Value::as_str)
        .or_else(|| r["fix"].as_str())
}

/// Every turn id belonging to a review's fix pass in chronological order: `fix`, each queued
/// continuation in `fix_on`, and every limit-switch, reconnect, steer, or rebirth carry-on of each.
pub(super) fn fix_turns(r: &Value, f: &Fold) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let roots = r["fix"].as_str().into_iter().chain(
        r["fix_on"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str),
    );
    for root in roots {
        let mut cur = root.to_string();
        while !out.iter().any(|t| t == &cur) {
            let next = follow(f, &cur);
            out.push(cur);
            match next {
                Some(n) => cur = n,
                None => break,
            }
        }
    }
    out
}

/// Whether `turn` is part of `r`'s fix pass (initial `fix`, queued carry-on, or switch carry-on).
pub(crate) fn is_fix(r: &Value, f: &Fold, turn: &str) -> bool {
    fix_turns(r, f).iter().any(|t| t == turn)
}

/// True when `mid` is not in the worker's log, not queued to run, and not waiting as a held peer
/// message — so its fix turn will never start.
fn lost_fix(data: &Path, wid: &str, mid: &str, f: &Fold) -> bool {
    if mid.is_empty() {
        return true;
    }
    let dir = core::session_dir(data, wid);
    let turn = carried(f, mid);
    if f.cids.contains_key(&turn) || f.cids.contains_key(mid) || queue::pending(&dir, mid) {
        return false;
    }
    let rec = dir.join("peers/in").join(format!("{mid}.json"));
    !read_json::<Value>(&rec)
        .is_some_and(|r| matches!(r["state"].as_str(), Some("adding" | "held" | "steering")))
}

/// Recovers a review left in `"sending"` (e.g. after a restart mid-send): preserves any concurrent
/// lead asks in `l.report`, and if the fix turn already finished, closes it immediately instead of
/// returning `None` and stalling on `SEEN`.
pub(super) fn recover_sending(
    data: &Path,
    l: &mut Link,
    wid: &str,
    turn: &str,
    how: &'static str,
    f: &Fold,
) -> Option<&'static str> {
    let by = l.review["by"].as_str().unwrap_or("");
    let out = core::session_dir(data, by).join("peers/out");
    let mid = (fs::read_dir(out).into_iter().flatten().flatten())
        .filter_map(|e| read_json::<Value>(&e.path()))
        .filter(|o| o["to"] == wid && o["state"] != "stopped")
        .max_by_key(|o| o["at"].as_u64().unwrap_or(0))
        .and_then(|o| o["mid"].as_str().map(String::from));
    let Some(mid) = mid else {
        off(data, l, wid, "its findings couldn't be sent");
        let _ = save_review(data, wid, l, None, None);
        return Some(how);
    };
    let held = l.review["turn"].as_str().map(String::from);
    l.review["fix"] = mid.clone().into();
    l.review["state"] = "sent".into();
    let _ = save_review(data, wid, l, held.as_deref(), Some(&mid));
    if let Some(fresh) = link(data, wid) {
        *l = fresh;
    }
    let fix_turn = carried(f, &mid);
    if f.cids.contains_key(&fix_turn) && !f.turns().any(|t| t.id == fix_turn) {
        if turn == fix_turn {
            return super::close_sent(data, l, wid, &fix_turn, how, f);
        }
        // `save_review` replaced `turn` with `mid` in `l.report`; let the next pass close `mid`
        // once instead of emitting a duplicate result under the old `turn`.
        result::recheck(wid);
        return None;
    }
    if lost_fix(data, wid, &mid, f) {
        off(data, l, wid, "its fix turn didn't run");
        let _ = save_review(data, wid, l, Some(&mid), held.as_deref());
        if let Some(fresh) = link(data, wid) {
            *l = fresh;
        }
        return Some(how);
    }
    result::recheck(wid);
    let _ = turn;
    None
}

/// Releases any active review state (`running`, `glancing`, `sending`, or `sent`) when a worker is
/// stopped, stops its owned reviewer if one is running, and ensures a result can be written even
/// if a sent fix turn never ran.
pub(super) fn release_stop(data: &Path, top: &str, wid: &str, ended: &str) {
    let (by, parent, was_running) = {
        let Ok(_one) = lock(data) else { return };
        let active = |a: &Link| {
            matches!(
                a.review["state"].as_str(),
                Some("running" | "glancing" | "sending" | "sent")
            )
        };
        let Some(mut a) = link(data, wid).filter(active) else {
            return;
        };
        let was = a.review["state"].as_str().unwrap_or("").to_string();
        let held = a.review["turn"].as_str().map(String::from);
        let fix = fix_base(&a.review).unwrap_or("").to_string();
        let by = a.review["by"].as_str().unwrap_or("").to_string();
        let parent = a.parent.clone();
        off(data, &mut a, wid, "it was stopped");
        let fold = core::fold(&core::session_dir(data, wid), true).ok();
        let fix_turn = fold
            .as_ref()
            .filter(|_| !fix.is_empty())
            .map(|f| carried(&f.fold, &fix))
            .unwrap_or_default();
        let fix_ran = matches!(was.as_str(), "sending" | "sent")
            && !fix.is_empty()
            && fold.as_ref().is_some_and(|f| {
                f.fold.cids.contains_key(&fix_turn) || f.fold.cids.contains_key(&fix)
            });
        // Ensure a turn that actually entered the log is in `report` so `write_ended` writes the
        // stopped result: `fix` (or its carry-on) if it ran, else the held `turn`.
        let ensure = if matches!(was.as_str(), "sending" | "sent") {
            if fix_ran {
                Some(fix_turn.as_str())
            } else {
                held.as_deref()
            }
        } else {
            None
        };
        let _ = save_review(data, wid, &a, None, ensure);
        (by, parent, was == "running")
    };
    if was_running {
        let own = link(data, &by)
            .is_some_and(|f| f.review["of"] == wid && f.review["switch"] == true)
            || crate::workers::record(data, &parent, &by)
                .is_some_and(|r| r.review["of"] == wid && r.review["switch"] == true);
        if own {
            let _ = super::super::end(data, top, &by, ended);
        }
    }
    result::recheck(wid);
    let _ = result::write_ended(data, wid, false);
}

/// Daemon pass for a non-archived worker whose review is still active while the worker is idle:
/// finishes or releases reviews with nothing running, and flags stuck ones to the lead so nothing
/// ever waits in silence.
pub(crate) fn pass(data: &Path, rows: &BTreeMap<String, Value>, wid: &str, row: &Value) {
    if row["running"] == true || result::writing(wid) {
        return;
    }
    let Some(l) = link(data, wid).filter(|l| !l.paused && result::parent_exists(data, &l.parent))
    else {
        return;
    };
    let state = l.review["state"].as_str().unwrap_or("");
    if !matches!(state, "running" | "glancing" | "sending" | "sent") {
        return;
    }
    let by = l.review["by"].as_str().unwrap_or("");
    let by_row = rows.get(by);
    let by_active =
        by_row.is_some_and(|r| r["running"] == true || r["worker"]["kind"] == "working");
    let mut kicked = false;
    match state {
        "running" => {
            if by_active {
                // A review past 5 and 10 min is told once at each; a quick one stays quiet.
                let mins = log::now_ms()
                    .saturating_sub(l.review["state_at"].as_u64().unwrap_or(u64::MAX))
                    / 60_000;
                if let (Some(m), Some(now)) = (
                    [10, 5].into_iter().find(|m| mins >= *m),
                    super::line::now(data, &l.review),
                ) {
                    let key = format!("review_{by}_{m}m");
                    let _ = crate::workers::asks::told_review_long(data, wid, &key, &now);
                }
                return;
            }
            let by_blocked = by_row.is_some_and(|r| {
                matches!(
                    r["state"].as_str(),
                    Some("waiting_answer" | "sign_in" | "asking" | "limited" | "out_of_credits")
                )
            });
            if !by_blocked {
                let by_done = !by.is_empty()
                    && result::all(data, &l.parent)
                        .iter()
                        .any(|(_, r)| r.wid == by);
                if !by_done
                    && let Some(br) = by_row.filter(|_| !by.is_empty() && !result::writing(by))
                {
                    result::recheck(by);
                    result::written(data, by, br);
                    kicked = true;
                } else {
                    result::recheck(wid);
                    result::written(data, wid, row);
                    kicked = true;
                }
            }
        }
        "sending" => {
            result::recheck(wid);
            result::written(data, wid, row);
            kicked = true;
        }
        "sent" => {
            let dir = core::session_dir(data, wid);
            let Ok(folded) = core::fold(&dir, true) else {
                return;
            };
            let f = &folded.fold;
            if f.turn.is_some() {
                return;
            }
            let fix = fix_base(&l.review).unwrap_or("");
            let fix_turn = carried(f, fix);
            if result::holds(f, &fix_turn) || result::wakes(f) {
                return;
            }
            // A fix turn at a usage limit moves on or holds for the user's call, never stuck.
            let ended_stop = l.last["how"] == "stopped"
                && f.end(&fix_turn)
                    .is_some_and(|e| l.last["at"].as_u64().is_some_and(|at| at >= e.at));
            if f.hold.is_some()
                || (!ended_stop
                    && f.limit.is_some()
                    && !l.ran["label"].is_null()
                    && super::moves(&l))
            {
                return;
            }
            if !fix.is_empty() && f.cids.contains_key(&fix_turn) {
                // Fix turn already ended: ensure it is reported and re-drive result writing off-loop.
                if !l
                    .report
                    .iter()
                    .any(|r| carried(f, r) == fix_turn || pending_rebirth(f, &fix_turn, r))
                {
                    let _ = save_review(data, wid, &l, None, Some(&fix_turn));
                }
                result::recheck(wid);
                result::written(data, wid, row);
                kicked = true;
            } else if lost_fix(data, wid, fix, f) {
                // Fix turn never started and isn't queued: release the held turn and deliver.
                let released = (|| {
                    let Ok(_one) = lock(data) else { return false };
                    let Some(mut cur) = link(data, wid).filter(|c| c.review["state"] == "sent")
                    else {
                        return false;
                    };
                    let held = cur.review["turn"].as_str().map(String::from);
                    off(data, &mut cur, wid, "its fix turn didn't run");
                    let _ = save_review(data, wid, &cur, Some(fix), held.as_deref());
                    true
                })();
                if released {
                    result::recheck(wid);
                    result::written(data, wid, row);
                    kicked = true;
                }
            } else if !queue::pending(&dir, fix) {
                peers::pass(data, rows);
                kicked = true;
            }
        }
        "glancing" => {
            result::recheck(wid);
            result::written(data, wid, row);
            kicked = true;
        }
        _ => {}
    }
    if kicked && result::writing(wid) {
        return;
    }
    // Re-check after recovery: if still in an active review state with nothing running for STUCK_MS
    // of real idle time (not counting an active turn's duration), warn the lead once.
    let Some(cur) = link(data, wid) else { return };
    let cur_state = cur.review["state"].as_str().unwrap_or("");
    if !matches!(cur_state, "running" | "glancing" | "sending" | "sent") {
        return;
    }
    let cur_by = cur.review["by"].as_str().unwrap_or("");
    if rows.get(cur_by).is_some_and(|r| r["running"] == true) {
        return;
    }
    let base = cur.review["state_at"]
        .as_u64()
        .or_else(|| worker_mtime_ms(data, wid))
        .unwrap_or(0);
    let since = match cur_state {
        "sent" => idle_since(data, wid, base, fix_base(&cur.review)),
        "running" if !cur_by.is_empty() => idle_since(data, cur_by, base, None),
        _ => base,
    };
    let stuck_ms = log::now_ms().saturating_sub(since);
    if since > 0 && stuck_ms >= STUCK_MS {
        let mins = (stuck_ms / 60_000).max(1);
        let key = format!("review_stuck_{cur_state}_{cur_by}");
        let _ = crate::workers::asks::told_review_stuck(data, wid, &key, cur_state, cur_by, mins);
    }
}

/// When `id` actually went idle, at or after `floor`, so a long active fix or review turn isn't
/// counted as stuck time.
fn idle_since(data: &Path, id: &str, floor: u64, turn: Option<&str>) -> u64 {
    let Ok(folded) = core::fold(&core::session_dir(data, id), true) else {
        return floor;
    };
    let f = &folded.fold;
    let last_ts = f.last.as_ref().and_then(|l| l["ts"].as_u64()).unwrap_or(0);
    let end_ts = turn
        .filter(|t| !t.is_empty())
        .and_then(|t| f.end(&carried(f, t)))
        .map_or(0, |e| e.at);
    floor.max(f.last_out).max(last_ts).max(end_ts)
}

fn worker_mtime_ms(data: &Path, wid: &str) -> Option<u64> {
    let path = core::session_dir(data, wid).join("worker.json");
    let modified = fs::metadata(path).ok()?.modified().ok()?;
    let ms = modified.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64;
    Some(ms)
}
