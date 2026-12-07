//! Where each of a session's own workers stands, as `brigadier sessions` tells its lead [B-2]: its
//! record's standing, and once it's back, its result's delivery as the parent's log proves it,
//! by the rules `unsent::proved` and `deliver::settled` keep. Read only: nothing is written.

use super::{Res, all, deliver::settled, link, unsent::RESUMED};
use brigadier_core::{self as core, fold, handoff::Standing};
use brigadier_frames::procs;
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;

/// Each own worker's id and its standing in words, the same in JSON and text. `state`: the
/// parent's own, as its status gives it; `table` the process table its status reads.
pub(crate) fn of(
    data: &Path,
    pid: &str,
    state: &str,
    table: &[procs::Proc],
) -> HashMap<String, String> {
    let dir = core::session_dir(data, pid);
    let workers = core::handoff::workers(&dir, &[]);
    if workers.is_empty() {
        return HashMap::new();
    }
    let f = core::fold(&dir, true).ok().map(|r| r.fold);
    let results = all(data, pid);
    let paused = |wid: &str| link(data, wid).is_some_and(|l| l.paused);
    // A plan's reviewer answers the plan itself: its findings come to you as the plan's reply.
    let plan = |wid: &str| link(data, wid).is_some_and(|l| l.review["plan"].is_string());
    let owes = |wid: &str| crate::workers::busy::owes(data, wid);
    let alive = |wid: &str| crate::owner::state(data, wid) == fold::Owner::Alive;
    // Its turn waits on an answer (yours: its question comes to you; or the user's), or isn't
    // running at all, as its status proves: never "running" then.
    let waits = |wid: &str| match crate::status_of(data, wid, table).ok()?["state"].as_str()? {
        "asking" => Some("waiting on your answer"),
        "waiting_answer" | "sign_in" => Some("waiting on the user"),
        "uncertain" => Some("cut off: couldn't confirm it got its message"),
        "undelivered" => Some("cut off: its message never reached it"),
        "unresponsive" => Some("not responding: its process is frozen"),
        "interrupted" => Some("cut off: its agent is gone"),
        _ => None,
    };
    // Neither guess below holds while a turn of it runs: a message sent after may set it going.
    let stopped = |wid: &str| link(data, wid).is_some_and(|l| l.last["how"] == "stopped");
    let idle = |wid: &str| {
        core::fold(&core::session_dir(data, wid), true).is_ok_and(|f| f.fold.turn.is_none())
    };
    // A mockup's newest round drawn and not yet picked: the user's move [D560].
    let picks = |wid: &str| {
        crate::relay::mockup::state(data, wid).is_some_and(|m| m.pick.is_none() && m.all_in())
    };
    let reviewed = |wid: &str| {
        link(data, wid)
            .is_some_and(|l| matches!(l.review["state"].as_str(), Some("running" | "glancing")))
    };
    let words = |wid: &str, s: Standing| match s {
        // A Pause holds its turn's result till Resume: the record still says started.
        // Whatever came before: a new task may run after an earlier result.
        _ if paused(wid) => "paused".into(),
        // Its task's result held for a review not yet a worker of its own (a glance), or a later
        // task's: an earlier result isn't where it stands. Its turn counts only while its host
        // lives (one that died wrote its result).
        Standing::Working | Standing::Back if owes(wid) && reviewed(wid) => {
            "in review, not delivered".into()
        }
        Standing::Back if owes(wid) && alive(wid) => waits(wid).unwrap_or("running").into(),
        // No result yet and no turn of it you wait on (a mockup's report only after Use): one
        // its lead or the user stopped has ended, a drawn round waits on the user's pick.
        Standing::Working if !owes(wid) && idle(wid) && stopped(wid) => "stopped".into(),
        Standing::Working if !owes(wid) && idle(wid) && picks(wid) => "waiting on the user".into(),
        Standing::Working => waits(wid).unwrap_or("running").into(),
        Standing::Reviewing(of) => format!("reviewing {of}"),
        Standing::Reviewed(by) => format!("in review by {by}, not delivered"),
        Standing::Back => {
            // Its newest result, not words to or from it while it ran (as `workers` reads it).
            let told = |r: &Res| ["told", "notice", "shell"].contains(&r.how.as_str());
            let newest = (results.iter().rev()).find(|(_, r)| r.wid == wid && !told(r));
            match newest {
                Some((_, r)) if r.state == "review" && plan(wid) => {
                    "its review of your plan comes to you as the plan's reply".into()
                }
                Some((_, r)) => delivery(r, f.as_ref(), state).into(),
                // None written: the record says how it ended (stopped, failed, held).
                None => {
                    let path = dir.join("workers").join(format!("{wid}.json"));
                    let record = std::fs::read(path).ok();
                    let record: Option<Value> =
                        record.and_then(|b| serde_json::from_slice(&b).ok());
                    let state = record
                        .as_ref()
                        .and_then(|r| r["state"].as_str())
                        .unwrap_or("");
                    format!("{state}, no result")
                        .trim_start_matches(", ")
                        .into()
                }
            }
        }
    };
    (workers.into_iter())
        .map(|(wid, _, s)| {
            let w = words(&wid, s);
            (wid, w)
        })
        .collect()
}

/// `of` for the caller, at its own state now.
pub(crate) fn mine(data: &Path, me: &str, table: &[procs::Proc]) -> HashMap<String, String> {
    let state = crate::status_of(data, me, table).ok();
    of(
        data,
        me,
        state
            .as_ref()
            .and_then(|s| s["state"].as_str())
            .unwrap_or(""),
        table,
    )
}

/// "Taken" alone isn't "delivered": only a proof in the parent's log is, for one that waited and
/// went, as `unsent::proved` reads it.
fn delivery(r: &Res, f: Option<&fold::Fold>, state: &str) -> &'static str {
    let proof = match r.state.as_str() {
        "delivered" => Some("delivered"),
        "uncertain" => Some("uncertain"),
        "dropped" => return "result dropped",
        // Its review goes on to the worker it reviewed (findings, a retry or nothing), not to you.
        "review" => return "its review goes to the worker it reviewed",
        "taken" if r.going == RESUMED => return "result on its way",
        // One that waited and its own `wait` took; else taken with a message only logged or sent,
        // or by a `wait`: nothing proves which.
        "taken" if r.going.is_empty() && !r.refused.is_empty() => Some("delivered"),
        "taken" if r.going.is_empty() => return "result taken by your wait or next message",
        // A quiet one (a user-started turn's) is marked with its carrier before it reads taken.
        "taken" | "quiet" if !r.going.is_empty() => f
            .filter(|f| f.cids.contains_key(&r.going))
            .and_then(|f| settled(f, &r.going, state)),
        // Only once its input is in the parent's log: one sent after the fold isn't settled.
        "sent" => (f.filter(|f| f.cids.contains_key(&r.id))).and_then(|f| settled(f, &r.id, state)),
        // Written, held or quiet: not sent yet.
        _ => None,
    };
    match proof {
        Some("delivered") => "result delivered",
        Some(_) => "result uncertain",
        None => "result pending",
    }
}
