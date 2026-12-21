//! The user's Pause and Resume of a worker, as the old app's pauseTask and resumeTask [D199,
//! D3041, D3042]. Pause ends its turn as Stop does, holds what is sent to it, and reports nothing
//! to its parent until Resume; Resume sends what was held, then "Continue where you stopped.",
//! whose turn reports back as its brief's did. The parent's thread reads "Paused ‹name›" and
//! "Resumed ‹name›". With them, the user's other actions on its workers (`run`): Stop, and its
//! merge's Land, Retry and Reset (`merge`).

use super::{
    below, busy, end, ended, family_lock, halt, link, make, merge, note, outcomes, place, record,
    refuse, working, write_json,
};
use crate::arg;
use brigadier_core::{self as core};
use brigadier_frames::procs;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use std::io;
use std::path::Path;
use std::time::{Duration, Instant};

const CONTINUE: &str = "Continue where you stopped.";

/// `workers <id> [--json]`: its family below it with each one's outcomes; `workers <id> stop
/// [<wid>…]`: the user's Stop them, every running one when none is named [D3009, D3011];
/// `workers <id> pause|resume <wid>…`: the user's Pause and Resume [D3041]; `workers <id>
/// land|retry|reset <wid>`: its merge now, a failed one carried on, or a rebase asked for.
pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let id = arg(args, 1)?;
    core::load(data, id)?;
    let fail = |e: &str| Err(io::Error::other(e.to_string()));
    let how = args.get(2).map_or("", String::as_str);
    if matches!(how, "pause" | "resume" | "land" | "retry" | "reset") {
        arg(args, 3)?;
        // Each one named, whatever another's answer: one thread line for those it paused or resumed.
        let (mut done, mut failed) = (vec![], vec![]);
        for wid in &args[3..] {
            let reply = match how {
                "pause" | "resume" => one(data, id, how, wid),
                _ if !below(data, id).iter().any(|r| &r.wid == wid) => {
                    refuse(&format!("{wid} isn't a worker of {id}"))
                }
                "land" => merge::land(data, wid)
                    .map_or_else(|e| refuse(&e), |s| json!({"ok": true, "merge": s.state})),
                "reset" => {
                    merge::reset(data, wid).map_or_else(|e| refuse(&e), |()| json!({"ok": true}))
                }
                _ => retry(data, wid),
            };
            match reply["error"].as_str() {
                Some(e) => failed.push(format!("{wid}: {e}")),
                None => done.push(wid.clone()),
            }
        }
        if matches!(how, "pause" | "resume") {
            told(data, how, &done);
        }
        return match (done.is_empty(), failed.join("; ")) {
            (_, e) if e.is_empty() => Ok(json!({"ok": true, "ids": done})),
            (true, e) => fail(&e),
            (false, e) => Ok(json!({"ok": false, "error": e, "ids": done})),
        };
    }
    if how == "stop" {
        let mine: HashSet<String> = below(data, id).into_iter().map(|r| r.wid).collect();
        let named: Vec<String> = args[3..].to_vec();
        let ids = if named.is_empty() {
            working(data, id)
        } else {
            named
        };
        if let Some(other) = ids.iter().find(|w| !mine.contains(*w)) {
            return fail(&format!("{other} isn't a worker of {id}"));
        }
        std::thread::scope(|scope| {
            let stops: Vec<_> = ids
                .iter()
                .map(|w| scope.spawn(move || end(data, id, w, "user")))
                .collect();
            let results: Vec<_> = stops
                .into_iter()
                .map(|stop| {
                    stop.join()
                        .unwrap_or_else(|_| Err(io::Error::other("Couldn't stop a worker")))
                })
                .collect();
            results.into_iter().collect::<io::Result<()>>()
        })?;
        if !ids.is_empty() {
            ended(data, id, &ids, "user");
        }
        return Ok(json!({"ok": true, "ended": ids}));
    }
    let list: Vec<Value> = (below(data, id).into_iter())
        .map(|r| {
            let parent = link(data, &r.wid).map(|l| l.parent);
            json!({"id": r.wid, "title": r.title, "parent": parent, "depth": r.depth, "state": r.state,
                "error": r.error, "outcomes": outcomes(data, &r.wid)})
        })
        .collect();
    Ok(json!({"ok": true, "workers": list}))
}

/// The user's Retry: a finished one's merge again, or one that failed or stopped carried on by
/// its lead, where it stopped. A paused one goes on by Resume.
fn retry(data: &Path, wid: &str) -> Value {
    let Some(l) = link(data, wid) else {
        return refuse("the worker hasn't started yet");
    };
    let dir = core::session_dir(data, wid);
    if let Some(why) = core::session::retired(&dir) {
        return refuse(why);
    }
    if super::rewound::cut_off(data, wid) {
        return refuse("It was cut off by a rewind.");
    }
    if l.review["of"].is_string() {
        return refuse("Reviews can't be retried this way.");
    }
    if l.paused {
        return refuse("It's paused: Resume carries it on.");
    }
    if merge::working(data, wid) {
        return refuse("It's still working.");
    }
    if l.last["how"] == "finished" {
        return merge::land(data, wid)
            .map_or_else(|e| refuse(&e), |s| json!({"ok": true, "merge": s.state}));
    }
    // Clear any queue pause left by an earlier stop so the retry turn drains at once.
    let _ = crate::queue::release(&dir);
    let row = json!({"id": wid, "archived": core::session::lifecycle(&dir).0});
    crate::peers::send(data, &l.parent, &row, CONTINUE, None, &|| true)
}

/// `workers <id> pause|resume <wid>`, for the user, on a worker below `top`.
fn one(data: &Path, top: &str, how: &str, wid: &str) -> Value {
    if !super::below(data, top).iter().any(|r| r.wid == wid) {
        return refuse(&format!("{wid} isn't a worker of {top}"));
    }
    let started = Instant::now();
    while make::making(&[wid.to_string()]) && started.elapsed() < Duration::from_secs(30) {
        std::thread::sleep(Duration::from_millis(100));
    }
    let Some(l) = link(data, wid) else {
        return refuse("the worker hasn't started yet");
    };
    if record(data, &l.parent, wid).is_some_and(|r| r.state == "starting") {
        return refuse("the worker hasn't started yet");
    }
    match how {
        "pause" => pause(data, top, wid),
        _ => resume(data, wid),
    }
}

/// "Paused ‹names›" or "Resumed ‹names›" in each of their parents' threads, one line each.
fn told(data: &Path, how: &str, ids: &[String]) {
    let mut by: BTreeMap<String, Vec<&String>> = BTreeMap::new();
    for w in ids {
        if let Some(l) = link(data, w) {
            by.entry(l.parent).or_default().push(w);
        }
    }
    for (parent, ids) in by {
        let phase = format!("{how}d");
        note(
            data,
            &parent,
            json!({"event": "worker", "phase": phase, "ids": ids}),
        );
    }
}

fn pause(data: &Path, top: &str, wid: &str) -> Value {
    let dir = core::session_dir(data, wid);
    let unmark = || -> io::Result<()> {
        let (root, _) = place(data, wid);
        let _family = family_lock(data, &root)?;
        let _queue = crate::queue::hold(&dir)?;
        if let Some(mut l) = link(data, wid) {
            l.paused = false;
            write_json(&dir.join("worker.json"), &l)?;
        }
        Ok(())
    };
    // Check liveness and mark `paused = true` under one lock so a concurrent `end` can't slip in.
    let before = {
        let (root, _) = place(data, wid);
        let Ok(_family) = family_lock(data, &root) else {
            return refuse("Couldn't pause the worker");
        };
        let Ok(_queue) = crate::queue::hold(&dir) else {
            return refuse("Couldn't pause the worker");
        };
        let Some(mut l) = link(data, wid) else {
            return refuse("the worker has ended");
        };
        if l.paused {
            return json!({"ok": true});
        }
        if record(data, &l.parent, wid).is_some_and(|r| r.state == "held") {
            return refuse("the worker is held waiting on quota");
        }
        if matches!(
            l.review["state"].as_str(),
            Some("running" | "glancing" | "sending")
        ) {
            return refuse("the worker is in review");
        }
        // Its reported task, or a turn the user started in it.
        if !busy(data, wid) && !crate::sessions::working(data, wid, &procs::all()) {
            return refuse("the worker isn't running");
        }
        let last = l.last.clone();
        l.paused = true;
        if let Err(e) = write_json(&dir.join("worker.json"), &l) {
            return refuse(&e.to_string());
        }
        last
    };
    if let Err(e) = halt(data, top, wid, "pause") {
        let _ = unmark();
        return refuse(&e.to_string());
    }
    // Its task ended by itself before the Pause took: its result or review goes as ever.
    let _ = super::result::write_ended(data, wid, false);
    if link(data, wid).is_some_and(|l| {
        l.last != before
            || matches!(
                l.review["state"].as_str(),
                Some("running" | "glancing" | "sending")
            )
    }) {
        let _ = unmark();
        // Its finish's merge, held off while it read paused.
        merge::unpaused(data, wid);
        return refuse("the worker finished before it could pause");
    }
    json!({"ok": true})
}

/// Queues the continue after what was held, then lets the queue go, the stopped turn not carried
/// on first: the continue is the one turn [D3049]. It stays paused when the continue can't be
/// queued.
fn resume(data: &Path, wid: &str) -> Value {
    let (root, _) = place(data, wid);
    let Ok(_family) = family_lock(data, &root) else {
        return refuse("Couldn't resume the worker");
    };
    let Some(l) = link(data, wid).filter(|l| l.paused) else {
        return json!({"ok": true});
    };
    let dir = core::session_dir(data, wid);
    if let Err(e) = super::result::told::paused(data, &l, wid) {
        return refuse(&e.to_string());
    }
    if let Err(e) = crate::queue::give_held(data, &l.parent, wid) {
        return refuse(&e.to_string());
    }
    let cid = match crate::queue::cut_off(data, wid) {
        // A cut-off turn goes on by its one recovery, or its parent's message that waits.
        Ok(true) => match crate::queue::recover(data, wid, false) {
            Ok(r) if r["ok"] == true => r["cid"].as_str().unwrap_or_default().to_string(),
            Ok(r) => return refuse(r["error"].as_str().unwrap_or("Couldn't resume the worker")),
            Err(e) => return refuse(&e.to_string()),
        },
        _ => {
            let cid = crate::control::new_cid();
            let add = ["queue", wid, "add", CONTINUE, "--qid", &cid].map(String::from);
            if let Err(e) = crate::run(data, &add) {
                return refuse(&e.to_string());
            }
            cid
        }
    };
    // Only the continue reports back, once what was held went before it: one result at the end.
    // Read again under its queue lock: a review or a peer may have changed it meanwhile.
    let wrote = crate::queue::hold(&dir).and_then(|_queue| {
        let mut l = link(data, wid).unwrap_or(l);
        if l.review["state"] == "sent" {
            let mut on = l.review["fix_on"].as_array().cloned().unwrap_or_default();
            if !on.iter().any(|x| x == &cid) {
                on.push(cid.clone().into());
            }
            l.review["fix_on"] = on.into();
        }
        (l.report, l.paused, l.last) = (vec![cid], false, Value::Null);
        write_json(&dir.join("worker.json"), &l)
    });
    if let Err(e) = wrote {
        return refuse(&e.to_string());
    }
    match crate::queue::release(&dir) {
        Ok(()) => json!({"ok": true}),
        Err(e) => refuse(&e.to_string()),
    }
}

/// While paused, its queue reads paused, so the daemon sends it nothing.
pub fn held(dir: &Path, mut queue: Value) -> Value {
    let paused =
        super::read_json::<super::Link>(&dir.join("worker.json")).is_some_and(|l| l.paused);
    if paused && queue.is_object() {
        queue["paused"] = true.into();
    }
    queue
}
