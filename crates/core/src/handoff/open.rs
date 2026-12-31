//! The session's own workers and where each stands, and what it left running: the user's `!`
//! commands and its background jobs. The state block reads them [D19].

use super::{head, text::clock};
use crate::archive::Entry;
use crate::{Spec, fold};
use brigadier_frames::procs;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::Path;

/// Where one of the session's own workers stands, by its record and results.
pub enum Standing {
    /// Its result comes to the session by itself.
    Working,
    /// A review under the routing switch: its findings go to that worker, not to the session.
    Reviewing(String),
    /// Finished; its result waits on its review by that worker and any fix.
    Reviewed(String),
    /// Its result is in.
    Back,
}

/// The session's worker records, oldest first.
pub(crate) fn records(dir: &Path) -> Vec<Value> {
    let mut all: Vec<Value> = (std::fs::read_dir(dir.join("workers")).into_iter())
        .flatten()
        .flatten()
        .filter_map(|w| serde_json::from_slice(&std::fs::read(w.path()).ok()?).ok())
        .collect();
    all.sort_by_key(|r| r["at"].as_u64().unwrap_or(0));
    all
}

/// Its workers' result records, by file name.
pub(crate) fn results(dir: &Path) -> Vec<(String, Value)> {
    (std::fs::read_dir(dir.join("results")).into_iter())
        .flatten()
        .flatten()
        .filter_map(|f| {
            let r = serde_json::from_slice(&std::fs::read(f.path()).ok()?).ok()?;
            Some((f.file_name().to_string_lossy().into_owned(), r))
        })
        .collect()
}

/// A worker's newest finish/end result and its file, not words to or from it while it runs
/// (`told`, `notice`, `shell`, `asks`, `board`). Its own time: delivery rewrites a record, so its
/// file's is no order (O50).
pub(crate) fn newest<'a>(results: &'a [(String, Value)], wid: &str) -> Option<&'a (String, Value)> {
    (results.iter())
        .filter(|(name, r)| {
            name.starts_with(&format!("{wid}."))
                && r["how"]
                    .as_str()
                    .is_some_and(|h| !["told", "notice", "shell", "asks", "board"].contains(&h))
        })
        .max_by_key(|(_, r)| {
            (
                r["at"].as_u64().unwrap_or(0),
                r["end"].as_u64().unwrap_or(0),
            )
        })
}

/// How a worker's result `r` says it ended, in the words its card uses; `dir` its folder, whose
/// link says whether Brigadier cut it off (issue 3). Mirrors `workers/result/report.rs`'s first
/// line and `take.rs`'s cut test, which core can't import.
pub(crate) fn ended(dir: &Path, r: &Value) -> &'static str {
    let link = std::fs::read(dir.join("worker.json")).ok();
    let link: Value = link
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let cut = link["last"]["cut"] == true && link["last"]["at"] == r["at"];
    match r["how"].as_str().unwrap_or("") {
        "finished" => "finished",
        "failed" if cut => "cut off",
        "failed" => "failed",
        "limit" => "stopped at a usage limit",
        "context" => "stopped: its context is full",
        "refused" => "refused by its provider",
        "stopped" => "stopped",
        _ => "ended",
    }
}

/// The `Checks: FAILED...` header line of a worker result text (before `Its words:` /
/// `Its last message:`), if any.
pub fn check_failed_line(text: &str) -> Option<&str> {
    let head = text
        .split_once("Its words:\n")
        .or_else(|| text.split_once("Its last message:\n"))
        .map_or(text, |(h, _)| h);
    head.lines()
        .map(str::trim)
        .find(|l| l.starts_with("Checks: FAILED"))
}

fn open_reason(
    dir: &Path,
    how: &str,
    res: Option<&Value>,
    rec_state: &str,
    failed_check: bool,
) -> String {
    let mut reasons: Vec<&str> = Vec::new();
    match how {
        "cut off" => reasons.push("cut off"),
        "failed" => reasons.push("failed"),
        "stopped at a usage limit" => reasons.push("usage limit"),
        "stopped: its context is full" => reasons.push("context full"),
        "refused by its provider" => reasons.push("refused"),
        _ if res.is_none() && rec_state == "failed" => reasons.push("failed"),
        _ => {}
    }
    if failed_check {
        reasons.push("check failed");
    }
    let link: Value = std::fs::read(dir.join("worker.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let last = &link["last"];
    let unmerged = (last["landed"] == false && last["merged"] != true)
        || (last["landed"].is_null()
            && last["merged"] != true
            && res
                .and_then(|x| x["merge"].as_str())
                .is_some_and(|m| m.starts_with("unmerged=")));
    if unmerged {
        reasons.push("not merged");
    }
    reasons.join(", ")
}

/// Returns the set of earlier worker IDs whose failure/cut-off was explicitly superseded by a
/// later retry worker (linked via `retry.retry_of` or `retry.chain` in `workers/<wid>.json`) that
/// ended cleanly and landed/merged. Never guesses from titles or prose.
fn retry_solved(records: &[Value], clean_finished: &HashSet<String>) -> HashSet<String> {
    let mut parent_of: HashMap<&str, (&str, &str)> = HashMap::new();
    for r in records {
        if let Some(wid) = r["wid"].as_str() {
            let of = r["retry"]["retry_of"].as_str().unwrap_or("");
            let chain = r["retry"]["chain"].as_str().unwrap_or("");
            if !of.is_empty() || !chain.is_empty() {
                parent_of.insert(wid, (of, chain));
            }
        }
    }
    let mut solved = HashSet::new();
    for wid in clean_finished {
        let mut cur = wid.as_str();
        for _ in 0..16 {
            let Some(&(of, chain)) = parent_of.get(cur) else {
                break;
            };
            if !chain.is_empty() && chain != wid.as_str() {
                solved.insert(chain.to_string());
            }
            if of.is_empty() || of == cur || !solved.insert(of.to_string()) {
                break;
            }
            cur = of;
        }
    }
    solved
}

/// Shared rule for both the hand-off and `brigadier sessions`: returns each non-active, delivered
/// worker that ended with something left (failed check, unmerged commits, cut off, failed, limit,
/// context full, refused — excluding failures solved by a linked clean retry) mapped to
/// `(reason, failed_check_line)`. Workers without a check and nothing to merge are excluded.
pub fn left_after_end(
    parent_dir: &Path,
    records: &[Value],
    results: &[(String, Value)],
    active: &HashSet<String>,
) -> HashMap<String, (String, Option<String>)> {
    let mut clean_finished = HashSet::new();
    let mut left: HashMap<String, (String, Option<String>)> = HashMap::new();
    for r in records {
        let Some(wid) = r["wid"].as_str() else {
            continue;
        };
        if active.contains(wid) || (r["review"]["switch"] == true && r["review"]["of"].is_string())
        {
            continue;
        }
        let res = newest(results, wid).map(|(_, x)| x);
        let wdir = parent_dir.with_file_name(wid);
        let how = res.map_or("finished", |x| ended(&wdir, x));
        let check_line = res
            .and_then(|x| x["text"].as_str())
            .and_then(check_failed_line)
            .map(str::to_string);
        let reason = open_reason(
            &wdir,
            how,
            res,
            r["state"].as_str().unwrap_or(""),
            check_line.is_some(),
        );
        if reason.is_empty() && how == "finished" && res.is_some() {
            clean_finished.insert(wid.to_string());
        } else if !reason.is_empty() {
            left.insert(wid.to_string(), (reason, check_line));
        }
    }
    let solved = retry_solved(records, &clean_finished);
    left.retain(|wid, (reason, _)| !(solved.contains(wid) && !reason.contains("not merged")));
    left
}

/// Same as `left_after_end`, reading `workers/` and `results/` for `parent_dir` directly.
pub fn ended_with_left(
    parent_dir: &Path,
    active: &HashSet<String>,
) -> HashMap<String, (String, Option<String>)> {
    left_after_end(
        parent_dir,
        &records(parent_dir),
        &results(parent_dir),
        active,
    )
}

/// How an input logged under `id` came out, by the session's fold and state; none while open. One
/// sent again came out as its last resend did [D66].
pub fn settled<'a>(f: &'a fold::Fold, mut id: &'a str, state: &str) -> Option<&'static str> {
    for _ in 0..16 {
        let next = f.replies.get(id).filter(|r| r["how"] == "resent");
        let Some(next) = next.and_then(|r| r["as"].as_str()) else {
            break;
        };
        id = next;
    }
    let turn = f.turns().find(|t| t.id == id);
    let last = f.last.as_ref().filter(|l| l["id"] == id);
    Some(match (turn, last) {
        (Some(t), _) if t.delivered.is_some() => "delivered",
        // The agent may have taken it or not, and it isn't due to go again by itself [D54, D82].
        (Some(_), _) if matches!(state, "uncertain" | "undelivered") => "uncertain",
        // The turn before it was cut off: one that carries that on is `state` a moment behind.
        (Some(t), _) if state == "interrupted" && f.turn.as_ref().is_some_and(|o| o.id != t.id) => {
            "uncertain"
        }
        (Some(_), _) => return None,
        (None, Some(l)) if l["delivered"] == true => "delivered",
        (None, Some(_)) => "uncertain",
        // No turn of its own, or one long over: its agent's word on it, still to come from a live one.
        (None, None) if f.acking.contains_key(id) => {
            let to = &f.acking[id]["child"];
            let live = (f.child.as_ref())
                .is_some_and(|c| !c.exited && (to.is_null() || *to == c.start_us));
            return (!live).then_some("uncertain");
        }
        (None, None) if f.replies.get(id).is_some_and(|r| r["error"].is_string()) => "uncertain",
        (None, None) => "delivered",
    })
}

/// The session's own workers (`dir` its folder), oldest first, each with its title and where it stands; a
/// worker with no result record is back when `entries` hold its result.
pub fn workers(dir: &Path, entries: &[Entry]) -> Vec<(String, String, Standing)> {
    let (records, results) = (records(dir), results(dir));
    // Its ends only: a question it asked, or a note only the user saw, never ends it.
    let ends: Vec<(String, Value)> = (results.iter())
        .filter(|(_, r)| r["state"] != "noted" && r["how"] != "asks")
        .cloned()
        .collect();
    let switch = |r: &Value| r["review"]["switch"] == true;
    (records.iter())
        .filter_map(|r| {
            let wid = r["wid"].as_str()?;
            // Its newest record, written before its delivery, says it ended, unless it's a question
            // it asked and waits on (O50).
            // shortcut: a worker told again after a result reads as done; a note says it runs
            // (`state::now`), a restart's timing doesn't.
            let back = newest(&ends, wid).is_some()
                || newest(&results, wid).is_none()
                    && entries.iter().any(|e| e.from == "worker" && e.who == wid);
            // The newest: one that failed or met its limit is followed by the next one tried.
            let by = (records.iter())
                .filter(|x| switch(x) && x["review"]["of"] == wid)
                .max_by_key(|x| x["at"].as_u64().unwrap_or(0));
            // A review that holds its result now, by its own link, whatever its records say.
            let link = std::fs::read(dir.with_file_name(wid).join("worker.json")).ok();
            let link: Value = link
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or_default();
            let held = matches!(
                link["review"]["state"].as_str(),
                Some("glancing" | "running" | "sending" | "sent")
            );
            let held = (link["review"]["by"].as_str()).filter(|b| held && !b.is_empty());
            let started = r["state"] == "started" && !back;
            let standing = match (started, r["review"]["of"].as_str(), held) {
                (true, Some(of), _) if switch(r) => Standing::Reviewing(of.into()),
                (_, _, Some(by)) => Standing::Reviewed(by.into()),
                (false, _, _) => Standing::Back,
                _ => match by.and_then(|b| b["wid"].as_str()) {
                    Some(by) => Standing::Reviewed(by.into()),
                    None => Standing::Working,
                },
            };
            Some((
                wid.into(),
                r["title"].as_str().unwrap_or("").into(),
                standing,
            ))
        })
        .collect()
}

/// The user's `!` commands still running, by their marks: the line and its terminal.
pub(super) fn commands(spec: &Spec) -> Vec<(String, String)> {
    let marks = std::fs::read_dir(spec.dir.join("commands"))
        .into_iter()
        .flatten()
        .flatten();
    (marks.filter_map(|c| {
        let mark = std::fs::read_to_string(c.path()).ok()?;
        let line = head(mark.strip_prefix('!')?, 300);
        Some((line, c.file_name().to_string_lossy().into_owned()))
    }))
    .collect()
}

/// A background job left running: (label, pid, start).
type Left = (String, i32, u64);

/// What its turns started in the background and left running [A-3]; and what of it ends with the
/// hand-off, nothing in a live `view`: (label, its CLI's id).
pub(super) fn jobs(
    spec: &Spec,
    f: &fold::Fold,
    view: bool,
) -> (Vec<Left>, Vec<(String, Option<String>)>) {
    // A child still running is replaced, which ends its process groups (Runner::stop "handoff"):
    // only what left them, as a daemon does, outlives the hand-off.
    let all = procs::all();
    let alive = (f.child.as_ref())
        .is_some_and(|c| !view && !c.exited && procs::same_in(&all, c.pid, c.start_us).is_some());
    let ends: Vec<i32> = (fold::live_groups(f, &all).iter())
        .filter(|_| alive)
        .map(|g| g.0)
        .collect();
    let ending = |p: &procs::Proc| ends.contains(&p.pgid);
    // (label, pid, start) of each job that outlives it, and in a job whose root ends, the topmost
    // of what it started in a group of its own.
    let (mut left, mut ended) = (Vec::<Left>::new(), vec![]);
    for j in fold::live(f, fold::Owner::Alive, &spec.dir, &all).left {
        let root = (all.iter()).find(|p| (p.pid, p.start_us) == (j.pid, j.start_us));
        if !root.is_some_and(ending) {
            left.push((j.label, j.pid, j.start_us));
            continue;
        }
        ended.push((j.label, j.task));
        let tree = procs::descendants(&all, j.pid);
        let gone: Vec<i32> = (tree.iter()).filter(|p| ending(p)).map(|p| p.pid).collect();
        for p in tree
            .iter()
            .filter(|p| !ending(p) && (p.ppid == j.pid || gone.contains(&p.ppid)))
        {
            let argv = procs::args(p.pid)
                .map(|a| a.0.join(" "))
                .unwrap_or_default();
            left.push((argv, p.pid, p.start_us));
        }
    }
    (left, ended)
}

/// One job's words: `label` (pid p), started at its clock against `end`.
pub(super) fn job((label, pid, start): &Left, end: u64) -> String {
    let label = head(label.lines().next().unwrap_or(""), 200);
    let at = procs::wall_us(*start) / 1000;
    format!("`{label}` (pid {pid}), started {}", clock(at, end))
}
