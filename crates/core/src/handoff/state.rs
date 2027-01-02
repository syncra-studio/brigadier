//! Live worker rows for `brigadier now`, read from Brigadier's own worker and result records.

use super::Past;
use super::open::{self, Standing};
use super::text::{clock, head};
use crate::{Spec, fold::Fold};
use serde_json::Value;

/// A result not yet given to the lead, whatever its log holds.
const UNSENT: [&str; 6] = ["written", "held", "quiet", "sent", "uncertain", "dropped"];

/// The first `max` characters of `s`, cut at a word.
pub(super) fn short(s: &str, max: usize) -> String {
    let cut = head(s, max);
    match cut.strip_suffix('…').and_then(|c| c.rsplit_once(' ')) {
        Some((words, _)) => format!("{words}…"),
        None => cut,
    }
}

/// One of the session's own workers as the state says it, its result's first lines when one is
/// in: `running`, its result still to come; `undelivered`, finished but result not yet delivered;
/// `open_reason`, non-empty when a delivered finished worker still needs attention (check failed,
/// not merged, cut off, failed, limit, context full, refused).
pub(super) struct Row {
    pub wid: String,
    pub title: String,
    pub words: String,
    pub said: String,
    pub running: bool,
    pub undelivered: bool,
    pub open_reason: String,
}

/// What the worker in `dir` does now that its records don't say: none when it only runs its first
/// turn or has no turn of the session's open.
fn now(dir: &std::path::Path, back: bool) -> Option<&'static str> {
    let link = std::fs::read(dir.join("worker.json")).ok()?;
    let link: Value = serde_json::from_slice(&link).ok()?;
    if link["paused"] == true {
        return Some("paused");
    }
    let turn = crate::fold(dir, true).ok()?.fold.turn?;
    let told = |id: &str| (link["report"].as_array()).is_some_and(|r| r.iter().any(|t| t == id));
    if !told(&turn.id) && !turn.retry_of.as_deref().is_some_and(told) {
        return None;
    }
    if !brigadier_frames::lock_held(&dir.join("owner.lock")) {
        return (!back).then_some("cut off: its agent is gone");
    }
    let to = |who: &str| {
        turn.asks
            .values()
            .any(|a| a["to"].as_str().unwrap_or("") == who)
    };
    match () {
        _ if to("") => Some("waiting on the user"),
        _ if to("parent") => Some("waiting on your answer"),
        _ if turn.question.is_some() => Some("waiting on the user"),
        _ => back.then_some("running again"),
    }
}

/// The session's own workers, oldest first, and how many reviews reported to their workers.
pub(super) fn rows(spec: &Spec, f: &Fold, p: &Past) -> (Vec<Row>, usize) {
    let (records, results) = (open::records(&spec.dir), open::results(&spec.dir));
    let record = |wid: &str| {
        records
            .iter()
            .find(|r| r["wid"] == wid)
            .unwrap_or(&Value::Null)
    };
    let mine = open::workers(&spec.dir, &p.entries);
    let back = |wid: &str| {
        mine.iter()
            .any(|(w, _, s)| w == wid && matches!(s, Standing::Back))
    };
    let stopped = |wid: &str| {
        let dir = spec.dir.with_file_name(wid);
        let link = std::fs::read(dir.join("worker.json")).ok();
        let link: Option<Value> = link.and_then(|b| serde_json::from_slice(&b).ok());
        link.is_some_and(|l| l["last"]["how"] == "stopped")
            && crate::fold(&dir, true).is_ok_and(|f| f.fold.turn.is_none())
    };
    let at = |r: Option<&Value>, k: &str| clock(r.and_then(|r| r[k].as_u64()).unwrap_or(0), p.end);
    let (mut rows, mut reviews) = (vec![], 0);
    let mut active_ids = std::collections::HashSet::new();
    for (wid, title, s) in &mine {
        let (r, file) = (record(wid), open::newest(&results, wid));
        let res = file.map(|(_, x)| x);
        let dir = spec.dir.with_file_name(wid);
        let (mut running, mut undelivered) = (true, false);
        let words = match s {
            Standing::Reviewing(of) => format!("review of {of}: reports to it, not you; running"),
            Standing::Working if stopped(wid) => {
                running = false;
                "stopped; no result".into()
            }
            Standing::Working => format!(
                "{}; its result comes to you by itself",
                now(&dir, false).unwrap_or("running")
            ),
            Standing::Reviewed(by) if !back(by) => format!(
                "finished; its result comes after its review {by} (since {})",
                at(Some(record(by)), "at")
            ),
            Standing::Reviewed(by) => format!(
                "its review {by} sent it findings at {}; no result from it since",
                at(open::newest(&results, by).map(|(_, x)| x), "at")
            ),
            Standing::Back if r["review"]["switch"] == true && r["review"]["of"].is_string() => {
                reviews += 1;
                continue;
            }
            Standing::Back => {
                let again = now(&dir, true);
                running = again.is_some();
                let after = res.and_then(|x| x["at"].as_u64()).unwrap_or(0);
                let state = res.map_or("", |x| x["state"].as_str().unwrap_or(""));
                let going = res.map_or("", |x| x["going"].as_str().unwrap_or(""));
                let logged = (p.entries.iter().rev())
                    .find(|e| e.from == "worker" && e.who == *wid && e.ts >= after)
                    .filter(|_| !UNSENT.contains(&state))
                    .map(|e| e.ts);
                let waited = state == "taken" && going.is_empty();
                let carried = matches!(state, "taken" | "quiet")
                    && f.cids.contains_key(going)
                    && open::settled(f, going, "") == Some("delivered");
                let took = file.filter(|_| waited || carried).and_then(|(name, _)| {
                    let file = std::fs::metadata(spec.dir.join("results").join(name)).ok()?;
                    let at = file
                        .modified()
                        .ok()?
                        .duration_since(std::time::UNIX_EPOCH)
                        .ok()?;
                    Some(at.as_millis() as u64)
                });
                let how = res.map_or("finished", |x| open::ended(&dir, x));
                let last = match (logged.or(took), res) {
                    (Some(ts), _) => {
                        format!("{how}, result delivered to you at {}", clock(ts, p.end))
                    }
                    (None, Some(x)) => {
                        undelivered = !running;
                        format!(
                            "{how} at {}; result {}, not delivered to you",
                            at(Some(x), "end"),
                            if matches!(state, "uncertain" | "dropped") {
                                state
                            } else {
                                "written"
                            }
                        )
                    }
                    (None, None) => {
                        format!("{}, no result", r["state"].as_str().unwrap_or("ended"))
                    }
                };
                match again {
                    Some(now) => {
                        format!("{now}; its next result comes to you by itself; before: {last}")
                    }
                    None => last,
                }
            }
        };
        let said_raw = res
            .filter(|x| !running && x["how"] != "asks")
            .and_then(|x| x["text"].as_str())
            .unwrap_or("");
        let said_body = said_raw
            .split_once("Its words:\n")
            .or_else(|| said_raw.split_once("Its last message:\n"))
            .map_or(said_raw, |(_, m)| m);
        let said = super::skeleton::strip_worker_boilerplate(said_body)
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .take(3)
            .collect::<Vec<_>>()
            .join(" ");
        if running || undelivered || !matches!(s, Standing::Back) {
            active_ids.insert(wid.clone());
        }
        rows.push(Row {
            wid: wid.clone(),
            title: title.clone(),
            words,
            said,
            running,
            undelivered,
            open_reason: String::new(),
        });
    }
    let left = open::left_after_end(&spec.dir, &records, &results, &active_ids);
    for row in &mut rows {
        if let Some((reason, _)) = left.get(&row.wid) {
            row.open_reason = reason.clone();
        }
    }
    (rows, reviews)
}
