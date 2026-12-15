//! A plan's adversarial review [§6, D385]: a Claude plan the fold holds (`to: review`) gets a
//! reviewer, a worker of its session on another agent, whose findings go back as the plan's reply
//! [D177]; its notes (`plan_review`) move the held plan on (`core::fold::plan`).

use super::line::{cut, word};
use super::{Link, Plan, lock};
use crate::owner;
use crate::workers::{link, records, refuse};
use brigadier_core as core;
use brigadier_frames::procs;
use serde_json::{Value, json};
use std::path::Path;

/// A plan its review holds, by its request's id [§6]; and the session that holds it, whose lead
/// the reviewer belongs to, as every worker and reviewer does.
pub(super) const PLAN: &str = "review-plan";
pub(super) const OF: &str = "review-plan-of";

/// The session whose plan reviewer `l` reviews: its parent, before reviewers went to the lead.
fn author(l: &Link) -> &str {
    l.review["plan_of"].as_str().unwrap_or(&l.parent)
}

/// Session `id`'s plan reviewers, of plan `request` or any: under its lead.
fn of_plan(data: &Path, id: &str, request: Option<&str>) -> (String, Vec<crate::workers::Record>) {
    let lead = crate::workers::place(data, id).0;
    let mut all = records(data, &lead);
    // One from before this rule has no `plan_of`: its parent's, the lead's own plan here.
    let of = |x: &crate::workers::Record| x.review["plan_of"].as_str().unwrap_or(&lead) == id;
    let asked = |x: &crate::workers::Record| match request {
        Some(r) => x.review["plan"] == r,
        None => x.review["plan"].is_string(),
    };
    all.retain(|x| of(x) && asked(x));
    (lead, all)
}

/// A plan's, the same asking for what to change, which its author needs to revise [§6] (F's
/// caveat: a reply without one gets a question back). Proposed.
const PLAN_BRIEF: &str = "Check this plan against its task and the code it changes. Read the code it names first. Don't report from memory or training knowledge: check each claim against the code, and anything about a library, API or version against its current docs or the installed source, now. Report only what in the plan would give wrong or lost work, broken permissions, data loss, a crash, or miss work the task asked for; not style. Give at most five, most severe first, each under its own heading, as `## 1. Step 3 deletes the only copy`, then what is wrong, the evidence (file:line, a command with its output, or the code path), and exactly what to change in the plan. No findings is a valid answer. Don't edit files or commit.";

/// A held plan's review: the plan, and the session's last user message, or a worker's own brief.
pub(super) fn plan_of(data: &Path, me: &str, mark: Value) -> Result<Plan, Value> {
    let spec = core::load(data, me).map_err(|e| refuse(&e.to_string()))?;
    let f = core::fold(&spec.dir, true).map_err(|e| refuse(&e.to_string()))?;
    let asked = (f.fold.turn.as_ref()).and_then(|t| t.asks.get(mark["plan"].as_str()?));
    let Some(plan) = asked.and_then(|r| r["body"].as_str()) else {
        return Err(refuse("The plan no longer waits."));
    };
    // A worker's plan: its reviewer's worktree at the worker's head, not its lead's.
    let worker = link(data, me).is_some();
    let base = worker
        .then(|| crate::workers::git(&spec.cwd, &["rev-parse", "HEAD"]))
        .flatten();
    let asked = match link(data, me) {
        Some(l) => format!("Its task, as it was given:\n{}", l.brief.trim_end()),
        None => last_user(data, me).map_or(String::new(), |m| {
            format!("The user's last message:\n{}", m.trim_end())
        }),
    };
    let brief = format!(
        "Review of {}'s plan, before it's built; your worktree is at its current head.\n\n{asked}\n\nThe plan:\n{}\n\n{} {PLAN_BRIEF}",
        core::share::title(&spec),
        plan.trim_end(),
        core::adapters::review::ADVERSE
    );
    Ok(Plan {
        brief,
        title: "Plan review".into(),
        base,
        authors: super::task::authors(&spec),
        mark,
    })
}

/// The daemon's pass, for session `id` whose plan `request` its review holds: starts its reviewer
/// once, or lets the plan go to its answerer saying why it can't [§6, D392 P8].
pub(crate) fn plan_held(data: &Path, id: &str, request: &str) {
    let Ok(_one) = lock(data) else { return };
    let Ok(f) = core::fold(&core::session_dir(data, id), true) else {
        return;
    };
    let held = (f.fold.turn.as_ref()).and_then(|t| t.asks.get(request));
    let now = &f.fold.plans.now;
    if held.is_none_or(|r| r["to"] != "review")
        || !matches!(now["state"].as_str(), None | Some("running" | "sent"))
    {
        return;
    }
    if now["state"] != Value::Null {
        // A restart cut its reviewer's end short: its result is written, never acted on, or its
        // findings said to go but never sent; the plan still held, no reply reached the log [D54].
        let by = now["by"].as_str().unwrap_or("");
        let lead = crate::workers::place(data, id).0;
        let ended = super::result::all(data, &lead)
            .into_iter()
            .find(|(_, x)| x.wid == by);
        match (ended, link(data, by)) {
            (Some((_, r)), Some(l)) => _ = super::act(data, &l, by, &r.turn, &r.how),
            (Some(_), None) => {
                let n = json!({"phase": "off", "why": "its reviewer's record is gone"});
                plan_note(data, id, request, n);
            }
            (None, _) => {}
        }
        return;
    }
    // Check the live Adversarial review setting before launching a reviewer: turning it off
    // mid-session lets held plans through immediately (Overnight still reviews its plans).
    if !crate::routing::review_on(data) && crate::overnight::of(data, id).is_none() {
        let n = json!({"phase": "off", "why": "Adversarial review is off in Settings › Routing"});
        plan_note(data, id, request, n);
        return;
    }
    // One a restart cut short is reserved already: taken, never a second [D54].
    let (lead, made) = of_plan(data, id, Some(request));
    let by = match made.into_iter().next() {
        Some(x) => Ok(x),
        None => {
            let flags = |k: &str| match k {
                "--reviewing" => Some("session".to_string()),
                PLAN => Some(request.to_string()),
                OF => Some(id.to_string()),
                _ => None,
            };
            let reply = crate::workers::make::ours(data, &lead, "", &flags);
            let made = (reply["id"].as_str().filter(|_| reply["ok"] == true))
                .and_then(|rid| records(data, &lead).into_iter().find(|x| x.wid == rid));
            made.ok_or_else(|| {
                let why = reply["error"].as_str().unwrap_or("its start failed");
                (why.strip_prefix("Review didn't run: ").unwrap_or(why))
                    .trim_end_matches('.')
                    .to_string()
            })
        }
    };
    let n = match by {
        Ok(x) => {
            let name = (x.pick["name"].as_str())
                .or(x.model.as_deref())
                .unwrap_or("");
            json!({"phase": "running", "by": x.wid, "name": name})
        }
        Err(why) => json!({"phase": "off", "why": why}),
    };
    plan_note(data, id, request, n);
}

/// The daemon's pass for session `id`: a plan reviewer still working once its plan no longer
/// waits on it (its turn stopped, the session closed, or it was answered without the review) is
/// stopped as `brigadier stop` does; its one result is written as any stopped reviewer's [D385].
pub(crate) fn plan_gone(data: &Path, id: &str) {
    let (lead, mut open) = of_plan(data, id, None);
    open.retain(|x| x.state == "started");
    if open.is_empty() {
        return;
    }
    let ended = super::result::all(data, &lead);
    open.retain(|x| ended.iter().all(|(_, r)| r.wid != x.wid));
    if open.is_empty() {
        return;
    }
    let Ok(f) = core::fold(&core::session_dir(data, id), true) else {
        return;
    };
    let all = procs::all();
    for x in open {
        let asked = (f.fold.turn.as_ref()).and_then(|t| t.asks.get(x.review["plan"].as_str()?));
        if asked.is_some_and(|r| r["to"] == "review")
            || !crate::sessions::working(data, &x.wid, &all)
        {
            continue;
        }
        if crate::workers::end(data, &lead, &x.wid, "user").is_ok() {
            crate::workers::ended(data, &lead, &[x.wid], "user");
        }
    }
}

fn plan_note(data: &Path, id: &str, request: &str, mut n: Value) {
    (n["event"], n["id"]) = ("plan_review".into(), request.into());
    if let Ok(spec) = core::load(data, id) {
        let _ = owner::ensure(data, &spec);
        let _ = owner::call(data, id, json!({"op": "note", "data": n}));
    }
}

/// A plan reviewer's end: its findings go back as the plan's reply, framed so its author revises
/// and counts what it fixed [D177, D357]; or the plan goes to its answerer, with no findings or
/// saying why the review didn't run [§6].
pub(super) fn reviewed(
    data: &Path,
    l: &Link,
    how: &str,
    said: Option<String>,
    findings: Option<u64>,
) {
    let (of, request) = (author(l), l.review["plan"].as_str().unwrap_or(""));
    let name = (l.ran["name"].as_str()).or(l.ran["model"].as_str());
    let name = name.unwrap_or("another model");
    let off = |why: &str| plan_note(data, of, request, json!({"phase": "off", "why": why}));
    let said = match (how, findings, said) {
        ("finished", Some(0), _) => {
            let n = json!({"phase": "done", "findings": 0, "name": name});
            return plan_note(data, of, request, n);
        }
        ("finished", _, Some(said)) => said,
        ("finished", _, None) => return off("the reviewer ended without a message"),
        // Stopped or out of context, it ran: the plan's line says it didn't finish [NH-A11].
        (how @ ("stopped" | "context"), ..) => {
            let why = format!("the reviewer {}", word(how));
            return plan_note(
                data,
                of,
                request,
                json!({"phase": "off", "why": why, "ran": true}),
            );
        }
        (how, ..) => return off(&format!("the reviewer {}", word(how))),
    };
    let n = json!({"phase": "sent", "findings": findings, "name": name});
    plan_note(data, of, request, n);
    let text = format!(
        "{}\n\nAbove are the findings {name}, a reviewer, made reviewing your plan adversarially. Revise the plan: change it for each valid one, and for each one you reject, give the reason in the plan. Then ask again to build it, ending the revised plan with one line: `Fixed: N, rejected: M`.",
        cut(said, 15 << 10)
    );
    match crate::control::reply(data, of, &text, &Value::Null, None, Some("review")) {
        Ok(Some(_)) => {}
        _ => off("its findings couldn't be sent"),
    }
}

/// The session's last message from its user.
fn last_user(data: &Path, id: &str) -> Option<String> {
    let mut thread = core::thread::Thread::default();
    let _ = core::rewind::read_active(&core::session_dir(data, id), |i| thread.push(i));
    let items = thread.session(id, "", None, None)["items"].take();
    (items.as_array().into_iter().flatten().rev())
        .find(|i| i["kind"] == "message" && i["role"] == "user" && i["origin"] == "user")
        .and_then(|i| i["text"].as_str().map(String::from))
}
