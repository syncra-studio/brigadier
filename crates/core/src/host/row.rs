//! PR row shaping and status-check rollup bucketing for `prs.json` and PR views.

use crate::adapters::iso_ms;
use serde_json::{Value, json};
use std::collections::BTreeSet;

/// A PR's checks from its head commit's rollup, bucketed and deduplicated as `gh pr checks` does:
/// only the newest run of each name, workflow and event, a status context by its name.
pub(super) fn checks_of(pr: &Value) -> Vec<Value> {
    let nodes = &pr["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["contexts"]["nodes"];
    let mut all: Vec<Value> = (nodes.as_array().into_iter().flatten())
        .map(|c| match c["__typename"].as_str() {
            Some("CheckRun") => {
                let state = match c["status"].as_str() {
                    Some("COMPLETED") => &c["conclusion"],
                    _ => &c["status"],
                };
                let run = &c["checkSuite"]["workflowRun"];
                json!({"name": c["name"], "bucket": bucket(state), "workflow": run["workflow"]["name"],
                    "event": run["event"], "startedAt": c["startedAt"], "completedAt": c["completedAt"],
                    "link": c["detailsUrl"]})
            }
            _ => json!({"name": c["context"], "bucket": bucket(&c["state"]), "workflow": "", "event": "",
                "startedAt": c["createdAt"], "completedAt": c["createdAt"], "link": c["targetUrl"]}),
        })
        .collect();
    all.sort_by(|a, b| b["startedAt"].as_str().cmp(&a["startedAt"].as_str()));
    let mut seen = BTreeSet::new();
    all.retain(|c| seen.insert(format!("{}\0{}\0{}", c["name"], c["workflow"], c["event"])));
    all
}

/// gh's bucket for a check's state or conclusion.
fn bucket(state: &Value) -> &'static str {
    match state.as_str().unwrap_or("") {
        "SUCCESS" => "pass",
        "SKIPPED" | "NEUTRAL" => "skipping",
        "ERROR" | "FAILURE" | "TIMED_OUT" | "ACTION_REQUIRED" | "STARTUP_FAILURE" => "fail",
        "CANCELLED" => "cancel",
        _ => "pending",
    }
}

/// A PR's row as `prs.json` keeps it; an open one's checks counted, a closed one's not asked.
pub(super) fn row(pr: &Value) -> Value {
    let checks = (pr["state"] == "OPEN").then(|| checks_of(pr));
    let checks = checks.as_deref();
    let count =
        |bucket: &str| checks.map(|checks| checks.iter().filter(|c| c["bucket"] == bucket).count());
    let (failed, running) = (count("fail"), count("pending"));
    let health = if failed.is_some_and(|n| n > 0) {
        "failed"
    } else if pr["mergeable"] == "CONFLICTING" {
        "conflicts"
    } else if pr["reviewDecision"] == "CHANGES_REQUESTED" {
        "changes"
    } else if running.is_some_and(|n| n > 0) {
        "running"
    } else if count("cancel").is_some_and(|n| n > 0) {
        "cancelled"
    } else if checks.is_none() {
        "unknown"
    } else {
        "ready"
    };
    json!({"number": pr["number"], "title": pr["title"], "url": pr["url"],
        "state": pr["state"].as_str().map(str::to_lowercase), "health": health,
        "head": pr["headRefOid"], "branch": pr["headRefName"], "mergeCommit": pr["mergeCommit"]["oid"], "base": pr["baseRefName"],
        "failed": failed, "running": running, "mergedAt": pr["mergedAt"], "draft": pr["isDraft"],
        "updatedAtMs": pr["updatedAt"].as_str().and_then(iso_ms),
        "failedChecks": checks.map(|c| c.iter().filter(|c| c["bucket"] == "fail").map(|c| c["name"].clone()).collect::<Vec<_>>()), "passed": count("pass"),
        "cancelled": count("cancel"), "skipped": count("skipping"),
        "author": pr["author"]["login"], "createdAtMs": pr["createdAt"].as_str().and_then(iso_ms),
        "comments": pr["commented"]["totalCount"], "review": pr["reviewDecision"].as_str().map(str::to_lowercase),
        "checks": checks.map(|c| {
            let not = |of: &[&str]| c.iter().filter(|c| of.contains(&c["bucket"].as_str().unwrap_or(""))).count();
            tally(c.len(), c.len() - not(&["pass", "skipping"]), not(&["fail", "cancel"]))
        }),
        "approved": match pr["reviewDecision"].as_str() {
            Some("APPROVED") => Some(true), Some("REVIEW_REQUIRED" | "CHANGES_REQUESTED") => Some(false), _ => None },
        "mergeable": match pr["mergeable"].as_str() {
            Some("MERGEABLE") => Some(true), Some("CONFLICTING") => Some(false), _ => None }})
}

/// A PR's checks as GitHub's list counts them [D258]: done well (passed or skipped) of all, and
/// the mark, failed over pending over passed.
pub(super) fn tally(all: usize, not_ok: usize, failed: usize) -> Value {
    let mark = match (failed, not_ok) {
        (0, 0) => "pass",
        (0, _) => "pending",
        _ => "fail",
    };
    json!({"ok": all - not_ok, "all": all, "mark": mark})
}
