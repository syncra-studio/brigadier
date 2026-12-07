//! Adversarial review [D3026, D2042]: one review, two triggers. The agent's `start --reviewing
//! <id>|session`; and Settings › Routing's switch, which holds a worker's result when a job of its
//! ends with commits that pass the size floor, starts one reviewer as its sibling over everything
//! since its last review, sends the author its findings, at most five, as one peer message [D299,
//! D300], and delivers its one result after one fix turn, with the review's one status line. It
//! never blocks: a review that can't run or finish says "incomplete" and why, never clean. Each
//! review's note goes to the outcome log (`outcomes.rs`) [D2038]. One review, one fix pass, never a
//! loop; no second agent checks the first.
//!
//! A reviewer's `worker.json` `review` is `{"of": <id> | "session", "switch": bool, "heads",
//! "key", "spans", "rejected", "spent"}`, `heads` the commits it sees, by repository; a reviewed
//! worker's is `{"state", "by", "turn", "tried", "model", "reviewer", "findings", "verdict",
//! "spent", "line", "head", "reviewed", "rejected"}`, its state running (its reviewer works),
//! sending (its findings go), sent (its fix turn runs), done or off (its result goes, with `line`),
//! skipped (nothing that passes the floor: `why`, and `head` where the next decision starts) [D35,
//! D46], glancing (a quick look decides, `glance.rs`) [D56], or agent (reviewed by `--reviewing`,
//! so the switch never reviews it again). `reviewed`: where its last whole review ended, so the
//! next covers what came after; `rejected`: the findings its author rejected, with their reasons,
//! which no later review raises again about unchanged code.
//! `tried`: the reviewers that failed or met their limit, each passed by for the next eligible
//! one; only when none is left does the review not run.

mod deliver;
mod findings;
mod glance;
mod job;
mod line;
mod next;
mod plan;
mod task;
use deliver::{act, already, reviewed_at, spent};
pub(crate) use deliver::{batch, ours};

pub(crate) use job::prune as prune_reviews;
pub(crate) use job::{record, reserved};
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
use line::{count, cut, status, word};
use next::{again, next, past};
use result::Of;
use serde_json::{Value, json};
use std::fs::{self, OpenOptions};
use std::io;
use std::path::Path;

/// Every reviewer's brief, fixed in Rust: plain and factual, read first, only the check that
/// settles a finding, never every done-when [D43; research/review §5]; each finding anchored on a
/// line the change made, with a concrete failure, at most five, most severe first.
const BRIEF: &str = "Check this work against its task and the repository's rules. Read the code and trace the callers it affects first. Report only problems this change introduced, that can happen through real inputs and matter to a user: wrong or lost work, wrong order, broken permissions, data loss, a crash, or missing work the task asked for; not style. Give at most five, most severe first, each under its own heading:
## <n>. <path>:<line> — <title in a few words>
with <path>:<line> a line this change made (where the work spans several repositories, <path> starts with its repository's name), then these lines:
Introduced: what in this change does it; the code at its base doesn't.
Failure: the inputs or state, then the wrong result, and what should happen instead.
Evidence: a command you ran with its output; or, where you ran nothing, start it with `Not run:` and give the code path from the caller to the wrong result.
Fix: what to change.
Run a check only when it alone settles a finding; `brigadier check \"<command>\"` reuses one already run on this exact content. No findings is a valid answer. Don't edit files or commit.";
/// In its fixed line, the merge sentence's place, so Rust reads its count and its checks [D74].
pub(super) const FINDINGS: &str = "End your last message with two lines: `Checks: <each command you ran, or none>`, then `Findings: N`, N the number of findings above.";
/// The flags only the switch's own start gives; no agent can type them. `review-tried` (read by
/// routing's pick): the reviewers passed by.
const SWITCH: &str = "review-switch";
const TRIED: &str = "review-tried";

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
    l.review["state"] == "done" && cut.is_some_and(|c| l.review["fix"] == c)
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
    let busy = ["glancing", "running", "sending", "sent"];
    let open = |r: &Value| !busy.contains(&r["state"].as_str().unwrap_or(""));
    if let Some(mut l) = link(data, of).filter(|l| open(&l.review) && plan.mark["switch"] != true) {
        // What it was told before stays: its rejected findings aren't raised again.
        let was = &l.review;
        l.review = json!({"state": "agent", "by": rid, "rejected": was["rejected"],
            "reviewed": was["reviewed"], "reviewed_at": was["reviewed_at"]});
        let _ = save(data, of, &l);
    }
}

/// The lock for an agent's `--reviewing`, which reserves its review; the switch's and a plan's
/// starts come from steps that hold it already, so they take none.
pub(crate) fn hold(
    data: &Path,
    flags: &dyn Fn(&str) -> Option<String>,
) -> io::Result<Option<fs::File>> {
    let internal = [SWITCH, plan::PLAN];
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

/// A review that won't run or finish: incomplete, never clean; its worker's result goes on now,
/// saying why [D3026]. Where its last whole review ended stays, so the next covers this too.
fn off(data: &Path, a: &mut Link, wid: &str, why: &str) {
    let why = why.trim_end_matches('.');
    let why = why.strip_prefix("Review didn't run: ").unwrap_or(why);
    (a.review["state"], a.review["verdict"]) = ("off".into(), "incomplete".into());
    let spent = line::spent(&a.review["spent"]);
    a.review["line"] = format!("Review incomplete: {why}{spent}").into();
    // Its record says so too, where its reviewer never answered.
    let by = link(data, a.review["by"].as_str().unwrap_or(""));
    if let Some(key) = by.as_ref().and_then(|r| r.review["key"].as_str()) {
        job::ended(data, key, why, &a.review["spent"]);
    }
    note(data, wid, &a.review, [None; 3], Some(why));
}

/// A new review covers everything since its worker's last whole review, not only this job's:
/// saved before its reviewer starts, as its brief is made from the saved record.
fn widen(data: &Path, l: &mut Link, wid: &str) {
    (l.review["since"], l.review["asked"]) = (
        l.review["reviewed"].clone(),
        l.review["reviewed_at"].clone(),
    );
    let _ = save(data, wid, l);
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
        // A job of its own that ended: its first commits, or new ones since its last decision. Its
        // review's own fix turn never starts one.
        None | Some("done" | "off" | "skipped") if on && again(l, &r, turn) => {
            let past = past(&r);
            // A record from before kept no `reviewed`: its last decision's head stands for it.
            let (reviewed, reviewed_at) = match r.get("reviewed") {
                Some(v) => (v.clone(), r["reviewed_at"].clone()),
                None => (r["head"].clone(), r["at"].clone()),
            };
            l.review = json!({"state": "running", "turn": turn, "past": past,
                "since": r["head"], "head": r["head"],
                "asked": r["at"], "at": r["at"], "line": null, "reviewed": reviewed,
                "reviewed_at": reviewed_at, "rejected": r["rejected"]});
            let _ = save(data, wid, l);
            let (spans, out) = task::new_work(data, wid, &l.review, f);
            if spans.is_empty() && out.is_empty() {
                // Nothing new of its own: as it was.
                l.review = r;
                let _ = save(data, wid, l);
                return Some(how);
            }
            // What this job added decides; the review then covers all since the last one.
            match task::needs(data, wid, turn, &spans, f, &out) {
                Need::Review(why) => {
                    l.review["why"] = why.into();
                    widen(data, l, wid);
                }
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
            l.review["fix"] = mid.clone().into();
            (l.report, l.review["state"]) = (vec![mid], "sent".into());
            let _ = save(data, wid, l);
            None
        }
        // Its fix turn ended: its answer to each finding is kept with the review, its rejected
        // ones remembered for the next review, and its one status line goes.
        Some("sent") => {
            let said = last_of_turn(data, wid, turn).unwrap_or_default();
            let mut job =
                link(data, r["by"].as_str().unwrap_or("")).and_then(|f| job::of(data, &f));
            let list = (job.as_ref())
                .and_then(|j| j["findings"].as_array().cloned())
                .unwrap_or_default();
            let answered = findings::outcomes(&said, &list);
            let n = |how: &str| {
                let n = answered.iter().filter(|f| f["outcome"] == how).count() as u64;
                answered
                    .iter()
                    .any(|f| f["outcome"].is_string())
                    .then_some(n)
            };
            let fixed = count(&said, "fixed:").or(n("fixed"));
            let rejected = count(&said, "rejected:").or(n("rejected"));
            let mut line = status(&r, fixed, rejected);
            if how != "finished" {
                line += &format!("; the fix turn {}", word(how));
            }
            (l.review["state"], l.review["line"]) = ("done".into(), line.into());
            (l.review["fixed"], l.review["rejected_n"], l.review["said"]) = (
                fixed.into(),
                rejected.into(),
                cut(said.clone(), 8 << 10).into(),
            );
            reviewed_at(data, l, wid);
            let mut kept = l.review["rejected"].as_array().cloned().unwrap_or_default();
            for f in answered.iter().filter(|f| f["outcome"] == "rejected") {
                let mut f = f.clone();
                f["head"] = l.review["head"][f["repo"].as_str().unwrap_or("")].clone();
                kept.push(f);
            }
            l.review["rejected"] = kept.into();
            if let Some(j) = job.as_mut() {
                (j["findings"], j["fixed"], j["rejected"]) =
                    (answered.into(), fixed.into(), rejected.into());
                j["answer"] = cut(said, 8 << 10).into();
                job::store(data, j);
            }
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
    let r = &l.review;
    l.review = json!({"state": "skipped", "turn": turn, "past": r["past"],
        "head": head, "at": at, "why": why, "line": format!("Not reviewed: {why}"),
        "reviewed": r["reviewed"], "reviewed_at": r["reviewed_at"], "rejected": r["rejected"]});
    note(data, wid, &l.review, [None; 3], Some(why));
    let _ = save(data, wid, l);
}

/// A reviewer's end, its start's failure too: its result, then what comes next, under the lock;
/// then its worktree and host go, its session kept for `brigadier read`.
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
        if path.exists() {
            return;
        }
        let mut l = link(data, wid).unwrap_or_else(|| l.clone());
        l.review["spent"] = spent(data, wid, &l, turn);
        let _ = save(data, wid, &l);
        // A finished reviewer's answer is its review's one batch, to all who asked; its own
        // result is written with it.
        let key = l.review["key"].as_str().map(String::from);
        if let Some(key) = key.clone().filter(|_| how == "finished") {
            l.review["held"] = turn.into();
            let _ = save(data, wid, &l);
            let said = last_of_turn(data, wid, turn);
            break 'next deliver::checked(data, wid, &key, said);
        }
        // An asked-for review that ended unfinished: its record says incomplete, with its time.
        if let Some(key) = key.as_deref().filter(|_| l.review["switch"] != true) {
            let why = format!("the reviewer {}", word(how));
            job::ended(data, key, &why, &l.review["spent"]);
            l.review["line"] = format!(
                "Review incomplete: {why}{}",
                line::spent(&l.review["spent"])
            )
            .into();
            let _ = save(data, wid, &l);
        }
        if result::write_as(data, &l, wid, turn, how, error, of).is_err() {
            return;
        }
        act(data, &l, wid, turn, how)
    };
    for of in next {
        let _ = result::write_ended(data, &of, false);
    }
    // One an agent asked for that failed may be carried on with `send`: it stays as it is.
    if how == "finished" || ours(l) {
        let (data, wid) = (data.to_path_buf(), wid.to_string());
        std::thread::spawn(move || crate::sessions::freed::reviewed(&data, &wid));
    }
}

/// A reviewer says its findings once: the switch's or a plan's is over at its first end, an agent's
/// at the one that said them, so one that failed is heard again. Leaves `ends` up to that one.
pub(super) fn once(data: &Path, l: &Link, wid: &str, turn: &str, ends: &mut Vec<End>) {
    let says = |e: &End| {
        let said = || last_by(data, wid, turn, e.at);
        e.how == "done" && said().is_some_and(|m| found(&m))
    };
    if ours(l) || l.review["key"].is_string() {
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
    // Its reviewer ends as it did, by the same hand [C76]; a quick look has none. Not a review it
    // joined, which others asked for too.
    let own = link(data, &by).filter(|f| f.review["of"] == wid && f.review["switch"] == true);
    if own.is_some() {
        let _ = super::end(data, top, &by, ended);
    }
    let _ = result::write_ended(data, wid, false);
}

/// What a reviewed worker's result says of its review, onto `text`: its one status line, the full
/// findings left in the review's record. After a fix turn, the last message its result carries is
/// the one of the turn its review held, not the fix turn's triage: given back.
pub(super) fn said(
    data: &Path,
    l: &Link,
    wid: &str,
    turn: &str,
    text: &mut String,
) -> Option<String> {
    let r = &l.review;
    // Only the result of the job it decided, or of its fix turn: never a later job's.
    let line = (r["line"].as_str()).filter(|_| r["turn"] == turn || r["fix"] == turn)?;
    *text += &format!("{line}.\n");
    let held = r["turn"]
        .as_str()
        .filter(|_| r["fix"] == turn && r["state"] == "done");
    held.and_then(|t| last_of_turn(data, wid, t))
}
