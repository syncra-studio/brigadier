//! Adversarial review [D3026, D2042]: one review, two triggers. The agent's `start --reviewing
//! <id>|session`; and Settings › Routing's switch, which holds a worker's result when it ends with
//! commits, starts the same review as its sibling, sends it the findings as one peer message
//! [D299, D300], and delivers its one result after one fix turn, with the review's line. It never
//! blocks: a review that can't run says why in the result. Each review's note goes to the outcome
//! log (`outcomes.rs`) [D2038]. One review, one fix pass, never a loop.
//!
//! A reviewer's `worker.json` `review` is `{"of": <id> | "session", "switch": bool, "heads"}`,
//! `heads` the commits it sees, by repository; a reviewed worker's is `{"state", "by", "turn",
//! "tried", "model", "reviewer", "findings", "line"}`, its state running (its reviewer works),
//! sending (its findings go), sent (its fix turn runs), done or off (its result goes, with
//! `line`), skipped (rule A found nothing that needs one: `why`, and `head` where the next decision
//! starts) [D35, D46], glancing (a quick look decides, `glance.rs`) [D56], or agent (reviewed by
//! `--reviewing`, so the switch never reviews it again).
//! `tried`: the reviewers that failed or met their limit, each passed by for the next eligible
//! one; only when none is left does the review not run.

mod deliver;
mod glance;
mod job;
mod line;
mod plan;
mod task;
mod verify;
use deliver::{act, already, verifier};
pub(crate) use deliver::{batch, ours};

pub(crate) use job::prune as prune_reviews;
pub(crate) use job::{discovery, reserved};
pub(crate) use plan::{plan_gone, plan_held};
pub(crate) use task::{at, elsewhere, plan};

use super::{Link, git, link, records, refuse, result, write_json};
use crate::{owner, routing};
use brigadier_core::{
    self as core,
    fold::{End, Fold},
    git::needs::Need,
};
pub(super) use line::last_by;
pub(crate) use line::last_of_turn;
use line::{count, cut, reviewed, word};
use result::Of;
use serde_json::{Value, json};
use std::fs::{self, OpenOptions};
use std::io;
use std::path::Path;

/// Its brief where its agent has no review of its own to run, fixed in Rust: plain and factual,
/// read first, only the check that settles a finding, never every done-when [D43; research/review §5].
const BRIEF: &str = "Check this work against its task and the repository's rules. Read the code and trace the callers it affects first. Report only problems it introduced that can happen through real inputs and matter to a user: wrong or lost work, wrong order, broken permissions, data loss, a crash, or missing work the task asked for; not style. For each, give file:line, the condition, what happens and what should, and the evidence: a command with its output, or the code path. Run a check only when it alone settles a finding; `brigadier check \"<command>\"` reuses one already run on this exact content. No findings is a valid answer. Don't edit files or commit.";
/// Proposed: in its fixed line, the merge sentence's place, so Rust reads its count [D74].
pub(super) const FINDINGS: &str =
    "End your last message with one line: `Findings: N`, N the number of real findings.";
/// The flags only the switch's own start gives; no agent can type them. `review-tried` (read by
/// routing's pick): the reviewers passed by.
const SWITCH: &str = "review-switch";
const TRIED: &str = "review-tried";
/// A verifier's start, naming the discovery reviewer whose candidates it checks [D38].
const VERIFY: &str = "review-verify";

/// What a review starts with: its brief and title, the commit its worktree is made at (none for
/// `session`: the caller's head), the models whose work it reviews (`task::authors`), and its mark.
pub(crate) struct Plan {
    pub brief: String,
    pub title: String,
    pub base: Option<String>,
    pub authors: Vec<Value>,
    pub mark: Value,
}

/// Whether the turn a worker's limit cut, `f`'s last, was its review's fix turn, reported already:
/// it isn't carried on, a message sent since goes next [D3026].
pub(crate) fn fix_ended(l: &Link, f: &brigadier_core::fold::Fold) -> bool {
    let cut = f.last.as_ref().and_then(|t| t["cid"].as_str());
    l.review["state"] == "done" && cut.is_some_and(|c| l.report.iter().any(|r| r == c))
}

/// Whether a worker at its limit moves within its job: a reviewer and a fix turn end there [D3026].
pub(crate) fn moves(l: &Link) -> bool {
    l.review["of"].is_null() && l.review["state"] != "sent"
}

/// After `--reviewing <id>` is reserved as `rid`: its worker is marked, so the switch never reviews
/// it again and a mockup's Review follows the newest asked; the switch's own under way stays.
pub(crate) fn marked(data: &Path, plan: &Plan, rid: &str) {
    let Some(of) = plan.mark["of"].as_str().filter(|o| *o != "session") else {
        return;
    };
    if plan.mark["stage"] == "verify" {
        return;
    }
    let busy = ["glancing", "running", "sending", "sent"];
    let open = |r: &Value| !busy.contains(&r["state"].as_str().unwrap_or(""));
    if let Some(mut l) = link(data, of).filter(|l| open(&l.review) && plan.mark["switch"] != true) {
        l.review = json!({"state": "agent", "by": rid});
        let _ = save(data, of, &l);
    }
}

/// The lock for an agent's `--reviewing`, which reserves its review; the switch's, a plan's and a
/// verifier's starts come from steps that hold it already, so they take none.
pub(crate) fn hold(
    data: &Path,
    flags: &dyn Fn(&str) -> Option<String>,
) -> io::Result<Option<fs::File>> {
    let internal = [SWITCH, plan::PLAN, VERIFY];
    match flags("--reviewing").is_some() && internal.iter().all(|f| flags(f).is_none()) {
        true => lock(data).map(Some),
        false => Ok(None),
    }
}

fn save(data: &Path, id: &str, l: &Link) -> io::Result<()> {
    write_json(&core::session_dir(data, id).join("worker.json"), l)?;
    crate::relay::mockup::mirror(data, id, l);
    Ok(())
}

/// Held while a review moves on, across the daemon's pass and a parent's `wait`; a review's
/// reservation takes it once, in `make::start` or in the step that starts it, never twice.
pub(crate) fn lock(data: &Path) -> io::Result<fs::File> {
    lock_at(&data.join("review.lock"))
}

pub(super) fn lock_at(path: &Path) -> io::Result<fs::File> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)?;
    file.lock()?;
    Ok(file)
}

/// w185's review note [D2038], into `into`'s log.
fn note(data: &Path, into: &str, r: &Value, counts: [Option<u64>; 3], why: Option<&str>) {
    let [findings, fixed, rejected] = counts;
    let n = json!({"event": "outcome", "phase": "review", "id": r["id"], "reviewer": r["reviewer"], "findings": findings,
        "fixed": fixed, "rejected": rejected, "ran": why.is_none(), "why": why,
        "skipped": r["state"] == "skipped"});
    if let Ok(spec) = core::load(data, into) {
        let _ = owner::ensure(data, &spec);
        let _ = owner::call(data, into, json!({"op": "note", "data": n}));
    }
}

/// A review that won't run: its worker's result goes on now, saying why [D3026].
fn off(data: &Path, a: &mut Link, wid: &str, why: &str) {
    let why = why.trim_end_matches('.');
    let why = why.strip_prefix("Review didn't run: ").unwrap_or(why);
    (a.review["state"], a.review["line"]) =
        ("off".into(), format!("Review didn't run: {why}").into());
    note(data, wid, &a.review, [None; 3], Some(why));
}

/// `write_ended`'s one call, for a reported turn of `wid` that ended `how` with no result yet: the
/// end its result is written with, or none while a review holds it [D3026].
pub(super) fn holds(
    data: &Path,
    l: &mut Link,
    wid: &str,
    turn: &str,
    how: &'static str,
    f: &Fold,
) -> Option<&'static str> {
    let on = how == "finished" && routing::review_on(data);
    if l.review.is_null() && !on {
        crate::relay::mockup::unswitched(data, wid, l, how);
        return Some(how);
    }
    let _one = lock(data).ok()?;
    *l = link(data, wid)?;
    // Moved on while this waited for the lock: its fix turn reports now, or it's written [D3006].
    let path = result::path_of(data, &l.parent, wid, turn);
    if !result::reported(l, f).iter().any(|t| t == turn) || path.exists() {
        return None;
    }
    let r = l.review.clone();
    match r["state"].as_str() {
        // Its first commits, or new ones since its last review, for what it was asked after it.
        None | Some("done" | "off" | "skipped") if on && again(l, &r, turn) => {
            let past = past(&r);
            l.review = json!({"state": "running", "turn": turn, "past": past,
                "since": r["head"], "head": r["head"],
                "asked": r["at"], "at": r["at"], "line": null});
            let _ = save(data, wid, l);
            let (spans, out) = task::new_work(data, wid, &l.review, f);
            if spans.is_empty() && out.is_empty() {
                // Nothing new of its own: as it was.
                l.review = r;
                let _ = save(data, wid, l);
                return Some(how);
            }
            match task::needs(data, wid, turn, &spans, f, &out) {
                Need::Review(why) => l.review["why"] = why.into(),
                Need::Skip(why) => {
                    skip(data, l, wid, turn, &why);
                    return Some(how);
                }
                Need::Look(size) => return glance::start(data, l, wid, &size, &spans),
            }
            match next(data, l, wid) {
                Ok(by) => l.review["by"] = by.into(),
                Err(why) => off(data, l, wid, &why),
            }
            already(data, l, wid);
            let _ = save(data, wid, l);
            // Sent the batch of a review it joined: held for that fix turn as for its own.
            (!matches!(l.review["state"].as_str(), Some("running" | "sent"))).then_some(how)
        }
        // Its reviewer's result is written with its next step, under this lock: none yet, it still
        // works or is being made, its start's failure too. One whose next step a restart cut
        // short, or stopped before it was made, never hangs it, never sends twice.
        Some("running") => {
            let by = r["by"].as_str().unwrap_or("");
            let made = records(data, &l.parent).into_iter().find(|x| x.wid == by);
            let ended = result::all(data, &l.parent)
                .iter()
                .any(|(_, x)| x.wid == by);
            if !ended && made.is_some_and(|x| x.state != "stopped") {
                return None;
            }
            // Joined to a review another trigger started, maybe in another family: held till its batch.
            let job = link(data, by).and_then(|f| job::of(data, &f));
            if job.is_some_and(|j| j["batch"].is_null() && job::live(data, &j)) {
                return None;
            }
            off(data, l, wid, "interrupted");
            let _ = save(data, wid, l);
            Some(how)
        }
        Some("glancing") => glance::held(data, l, wid, how),
        // A restart cut its findings' send: the reviewer's own record says whether it went.
        Some("sending") => {
            let out = core::session_dir(data, r["by"].as_str().unwrap_or("")).join("peers/out");
            let mid = (fs::read_dir(out).into_iter().flatten().flatten())
                .filter_map(|e| super::read_json::<Value>(&e.path()))
                .find(|o| o["to"] == wid && o["state"] != "stopped")
                .and_then(|o| o["mid"].as_str().map(String::from));
            let Some(mid) = mid else {
                off(data, l, wid, "its findings couldn't be sent");
                let _ = save(data, wid, l);
                return Some(how);
            };
            (l.report, l.review["state"]) = (vec![mid], "sent".into());
            let _ = save(data, wid, l);
            None
        }
        Some("sent") => {
            let said = last_of_turn(data, wid, turn).unwrap_or_default();
            let (fixed, rejected) = (count(&said, "fixed:"), count(&said, "rejected:"));
            let mut line = reviewed(&r, fixed, rejected);
            if how != "finished" {
                line += &format!("; the fix turn {}", word(how));
            }
            (l.review["state"], l.review["line"]) = ("done".into(), line.into());
            (l.review["fixed"], l.review["rejected"], l.review["said"]) =
                (fixed.into(), rejected.into(), cut(said, 8 << 10).into());
            (l.review["head"], l.review["at"]) = task::heads(data, wid);
            note(
                data,
                wid,
                &r,
                [r["findings"].as_u64(), fixed, rejected],
                None,
            );
            let _ = save(data, wid, l);
            Some(how)
        }
        _ if l.last["how"] == "stopped" => Some("stopped"),
        _ => Some(how),
    }
}

/// Not reviewed, saying why: saved with where the next decision starts, noted as not needed.
fn skip(data: &Path, l: &mut Link, wid: &str, turn: &str, why: &str) {
    let (head, at) = task::heads(data, wid);
    l.review = json!({"state": "skipped", "turn": turn, "past": l.review["past"],
        "head": head, "at": at, "why": why, "line": format!("Not reviewed: {why}")});
    note(data, wid, &l.review, [None; 3], Some(why));
    let _ = save(data, wid, l);
}

/// Whether `turn` may be reviewed after `r`: the first, or one asked for after the last review
/// ended; a mockup's rounds are the user's to judge. An agent's own review is the only one.
fn again(l: &Link, r: &Value, turn: &str) -> bool {
    let known = r["state"] != "done" || r["head"].is_object();
    r.is_null()
        || (l.asked["mockup"].is_null() && known && r["turn"].is_string() && r["turn"] != turn)
}

/// The reviewers of its earlier reviews, so a new one never takes one of theirs.
fn past(r: &Value) -> Vec<Value> {
    let mut past = r["past"].as_array().cloned().unwrap_or_default();
    let tried = r["tried"].as_array().into_iter().flatten();
    past.extend(tried.map(|t| t["by"].clone()));
    past.extend(r["by"].is_string().then(|| r["by"].clone()));
    past
}

/// Starts the switch's reviewer of `wid`, its sibling, on the next eligible model past those
/// tried; one a restart cut short is reserved already: taken, never a second [D54]. The why it
/// can't, once none is left.
fn next(data: &Path, a: &Link, wid: &str) -> Result<String, String> {
    let tried = a.review["tried"].as_array().cloned().unwrap_or_default();
    let past = a.review["past"].as_array().cloned().unwrap_or_default();
    let new = |x: &str| tried.iter().all(|t| t["by"] != x) && past.iter().all(|p| p != x);
    let made = (records(data, &a.parent).into_iter()).find(|x| {
        x.review["of"] == wid
            && x.review["switch"] == true
            && x.review["stage"] != "verify"
            && new(&x.wid)
    });
    if let Some(x) = made {
        return Ok(x.wid);
    }
    let past = tried
        .iter()
        .map(|t| json!({"agent": t["agent"], "model": t["model"]}));
    let past = Value::from_iter(past).to_string();
    let flags = |k: &str| match k {
        "--reviewing" => Some(wid.to_string()),
        SWITCH => Some("1".into()),
        TRIED => Some(past.clone()),
        _ => None,
    };
    let reply = super::make::start(data, &a.parent, "", &flags);
    if let Some(id) = reply["id"].as_str().filter(|_| reply["ok"] == true) {
        return Ok(id.to_string());
    }
    let why = reply["error"].as_str().unwrap_or("its start failed");
    if tried.is_empty() {
        return Err(why.into());
    }
    // "qwen3:4b failed and fake-large stopped at a usage limit", then any left without room.
    let gone = tried.iter().map(|t| {
        let name = t["name"].as_str().unwrap_or("its reviewer");
        format!("{name} {}", word(t["how"].as_str().unwrap_or("")))
    });
    let mut gone = gone.collect::<Vec<_>>().join(" and ");
    let room = why.strip_prefix("Review didn't run: ");
    if let Some(room) = room.filter(|w| w.contains("has room")) {
        gone += &format!("; {room}");
    }
    Err(gone)
}

/// A reviewer's end, its start's failure too: its result, then what comes next, under the lock.
pub(super) fn after(
    data: &Path,
    l: &Link,
    wid: &str,
    turn: &str,
    how: &str,
    error: Option<&str>,
    of: Of,
) {
    let next = 'next: {
        let Ok(_one) = lock(data) else { return };
        let path = result::path_of(data, &l.parent, wid, turn);
        // Said already, unless it's a verifier whose batch is still owed.
        if path.exists() && !owed(data, l, wid) {
            return;
        }
        // A discovery pass's candidates go to a fresh verifier first; its own result waits for
        // the batch, which its verifier's end writes [D38].
        let mut l = link(data, wid).unwrap_or_else(|| l.clone());
        if l.review["stage"] == "find" && l.review["key"].is_string() && how == "finished" {
            if l.review["verify"].is_string() {
                let job = job::of(data, &l).filter(|j| j["batch"].is_string());
                if let Some(j) = job {
                    let why = j["line"]
                        .as_str()
                        .filter(|w| w.starts_with("Review didn't"));
                    deliver::found_result(data, &l, wid, l.review["findings"].as_u64(), why);
                }
                return;
            }
            l.review["held"] = turn.into();
            let _ = save(data, wid, &l);
            // It found nothing: no candidate for a fresh verifier to check, so none starts [D43].
            let said = last_of_turn(data, wid, turn);
            if said.as_deref().and_then(|t| count(t, "findings:")) == Some(0) {
                let key = l.review["key"].as_str().unwrap_or("").to_string();
                break 'next deliver::checked(data, &l, wid, &key, said, how);
            }
            match verifier(data, &l, wid) {
                Ok(_) => return,
                Err(why) => {
                    // No batch will come: the job ends here, so a later trigger starts it again.
                    if let Some(mut job) = job::of(data, &l) {
                        job["line"] =
                            format!("Review didn't finish: its verifier couldn't start ({why})")
                                .into();
                        job::store(data, &job);
                    }
                    l.review["unverified"] = why.into();
                    let _ = save(data, wid, &l);
                }
            }
        }
        if !path.exists() && result::write_as(data, &l, wid, turn, how, error, of).is_err() {
            return;
        }
        act(data, &l, wid, turn, how)
    };
    for of in next {
        let _ = result::write_ended(data, &of, false);
    }
}

/// A verifier whose result was written but whose batch wasn't, as a restart cut it short: it still
/// makes it, as its discovery reviewer and the authors wait on it.
pub(super) fn owed(data: &Path, l: &Link, wid: &str) -> bool {
    l.review["stage"] == "verify"
        && job::of(data, l).is_some_and(|j| j["batch"].is_null() && j["verify"] == wid)
}

/// A reviewer says its findings once: the switch's or a plan's is over at its first end, an agent's
/// at the one that said them, so one that failed is heard again. Leaves `ends` up to that one.
pub(super) fn once(data: &Path, l: &Link, wid: &str, turn: &str, ends: &mut Vec<End>) {
    let says = |e: &End| {
        let said = || last_by(data, wid, turn, e.at);
        e.how == "done" && said().is_some_and(|m| found(&m))
    };
    if l.review["switch"] == true || l.review["plan"].is_string() || l.review["key"].is_string() {
        ends.truncate(1);
    } else if ends.len() > 1
        && let Some(i) = ends.iter().position(says)
    {
        ends.truncate(i + 1);
    }
}

pub(super) fn found(text: &str) -> bool {
    count(text, "findings:").is_some()
}

/// The note of the review an agent started, by its reviewer's turn: `outcomes` counts the last, and
/// one already noted isn't again.
fn own(data: &Path, l: &Link, wid: &str, turn: &str, findings: Option<u64>, why: Option<&str>) {
    let of = l.review["of"].as_str().unwrap_or("");
    let into = if of == "session" { wid } else { of };
    let r = json!({"id": format!("{wid}.{turn}"),
        "reviewer": {"agent": l.ran["agent"], "model": l.ran["model"]}});
    let same = |n: &Value| {
        n["id"] == r["id"] && n["ran"] == why.is_none() && n["findings"] == json!(findings)
    };
    if !super::outcomes(data, into).iter().any(same) {
        note(data, into, &r, [findings, None, None], why);
    }
    crate::relay::mockup::asked(data, of, wid, findings, why);
}

/// A reviewer heard again finished: it ran after all; noted before its result, so a kill never loses it.
pub(super) fn ran(data: &Path, l: &Link, wid: &str, turn: &str, end: u64) {
    if l.review["of"].is_string() {
        let findings = last_by(data, wid, turn, end).and_then(|t| count(&t, "findings:"));
        own(data, l, wid, turn, findings, None);
    }
}

/// A stop of a worker waiting on its review stops its reviewer too, and its own result goes on,
/// quietly as any stop's [D330].
pub(super) fn stop(data: &Path, top: &str, wid: &str, ended: &str) {
    let by = {
        let Ok(_one) = lock(data) else { return };
        let waits = |a: &Link| matches!(a.review["state"].as_str(), Some("running" | "glancing"));
        let Some(mut a) = link(data, wid).filter(waits) else {
            return;
        };
        off(data, &mut a, wid, "it was stopped");
        let _ = save(data, wid, &a);
        a.review["by"].as_str().unwrap_or("").to_string()
    };
    // Its reviewer and verifier end as it did, by the same hand [C76]; a quick look has none. Not
    // a review it joined, which others asked for too.
    let own = link(data, &by).filter(|f| f.review["of"] == wid && f.review["switch"] == true);
    let verifier = own
        .as_ref()
        .and_then(|f| f.review["verify"].as_str().map(String::from));
    for id in [own.map(|_| by), verifier].into_iter().flatten() {
        let _ = super::end(data, top, &id, ended);
    }
    let _ = result::write_ended(data, wid, false);
}

/// What a reviewed worker's result says of its review: the line, then, after a fix turn, the
/// last message of the turn its review held.
pub(super) fn said(data: &Path, l: &Link, wid: &str, turn: &str) -> String {
    let Some(line) = l.review["line"].as_str() else {
        return String::new();
    };
    let held = l.review["turn"]
        .as_str()
        .filter(|t| *t != turn && l.review["state"] == "done");
    // The candidates its verifier dropped, or the unverified ones: the receipt, last [D38].
    let receipt = l.review["receipt"].as_str().unwrap_or("");
    match held.and_then(|t| last_of_turn(data, wid, t)) {
        Some(m) => format!(
            "{line}.\n{receipt}Its last message before the review:\n{}\n",
            cut(m, 8 << 10).trim_end()
        ),
        None => format!("{line}.\n{receipt}"),
    }
}
