//! PR row shaping and status-check rollup bucketing for `prs.json` and PR views.

use crate::adapters::iso_ms;
use serde_json::{Value, json};
use std::collections::BTreeSet;

/// Whether two git commit hashes refer to the same commit (handles short Bitbucket hashes).
pub(super) fn same_commit(a: &str, b: &str) -> bool {
    if a.len() < 7 || b.len() < 7 {
        return false;
    }
    let (short, long) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    long.get(..short.len())
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(short))
}

/// A PR's checks from its head commit's rollup, or None when the rollup is absent, null, stale,
/// or incomplete; bucketed and deduplicated as `gh pr checks` does (newest run per name, workflow
/// and event, with queued retries ahead of older completed runs).
fn checks_of_opt(pr: &Value) -> Option<Vec<Value>> {
    let commit = pr["commits"]["nodes"].as_array()?.first()?.get("commit")?;
    if let (Some(head), Some(oid)) = (
        pr["headRefOid"].as_str().filter(|s| !s.is_empty()),
        commit["oid"].as_str().filter(|s| !s.is_empty()),
    ) && !same_commit(head, oid)
    {
        return None;
    }
    let rollup = commit.get("statusCheckRollup")?;
    if rollup.is_null() {
        return None;
    }
    let nodes = rollup["contexts"]["nodes"].as_array()?;
    let mut incomplete = false;
    let mut all: Vec<Value> = Vec::with_capacity(nodes.len());
    for c in nodes {
        if !c.is_object() {
            incomplete = true;
            continue;
        }
        all.push(match c["__typename"].as_str() {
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
        });
    }
    all.sort_by(|a, b| check_sort_key(b).cmp(&check_sort_key(a)));
    let mut seen = BTreeSet::new();
    all.retain(|c| seen.insert(format!("{}\0{}\0{}", c["name"], c["workflow"], c["event"])));
    if incomplete
        && !all
            .iter()
            .any(|c| matches!(c["bucket"].as_str(), Some("fail" | "pending")))
    {
        return None;
    }
    Some(all)
}

fn check_sort_key(c: &Value) -> (bool, Option<&str>, Option<&str>) {
    (
        c["startedAt"].is_null() && c["bucket"] == "pending",
        c["startedAt"].as_str(),
        c["completedAt"].as_str(),
    )
}

/// A PR's checks from its head commit's rollup, bucketed and deduplicated as `gh pr checks` does:
/// only the newest run of each name, workflow and event, a status context by its name.
pub(super) fn checks_of(pr: &Value) -> Vec<Value> {
    checks_of_opt(pr).unwrap_or_default()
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

/// What a PR's health is told from, whichever host it is on.
pub(super) struct Facts {
    /// Its checks in each bucket, None when they weren't read.
    pub(super) failed: Option<usize>,
    pub(super) running: Option<usize>,
    pub(super) cancelled: Option<usize>,
    pub(super) conflicts: bool,
    pub(super) changes: bool,
    pub(super) behind: bool,
}

/// The one thing to say of a PR: what its author must fix comes before what only takes waiting.
pub(super) fn health(pr: &Facts) -> &'static str {
    let some = |n: Option<usize>| n.is_some_and(|n| n > 0);
    match () {
        _ if some(pr.failed) => "failed",
        _ if pr.conflicts => "conflicts",
        _ if pr.changes => "changes",
        _ if some(pr.running) => "running",
        _ if pr.behind => "behind",
        _ if some(pr.cancelled) => "cancelled",
        _ if pr.failed.is_none() || pr.running.is_none() => "unknown",
        _ => "ready",
    }
}

/// An open PR's status on its own page, in `health`'s order; any other state is its own.
pub(super) fn status<'a>(state: &'a str, pr: &Facts, review_needed: bool) -> &'a str {
    if matches!(state, "merged" | "closed" | "draft") {
        return state;
    }
    match health(pr) {
        "failed" => "checks_failed",
        "conflicts" => "conflicts",
        "changes" => "changes_requested",
        "running" => "checks_running",
        "behind" => "behind",
        _ if review_needed => "review_needed",
        _ => "ready",
    }
}

/// GitHub says a conflict in either of two fields, and one can lag behind the other.
pub(super) fn conflicting(pr: &Value) -> bool {
    pr["mergeable"] == "CONFLICTING" || pr["mergeStateStatus"] == "DIRTY"
}

/// A PR's review threads still to answer, or None where the read didn't ask.
pub(super) fn open_threads(pr: &Value) -> Option<usize> {
    let threads = pr["openThreads"]["nodes"].as_array()?;
    let open = |t: &&Value| t["isResolved"] == false && t["isOutdated"] != true;
    Some(threads.iter().filter(open).count())
}

/// Each failed check's name and its page on the host.
pub(super) fn failed_items(checks: &[Value]) -> Vec<Value> {
    (checks.iter())
        .filter(|c| c["bucket"] == "fail")
        .map(|c| json!({"name": c["name"], "url": c["link"].as_str().or(c["url"].as_str())}))
        .collect()
}

/// A PR's row as `prs.json` keeps it; an open one's checks counted, a closed one's not asked.
pub(super) fn row(pr: &Value) -> Value {
    let checks = (pr["state"] == "OPEN").then(|| checks_of_opt(pr)).flatten();
    let checks = checks.as_deref();
    let count =
        |bucket: &str| checks.map(|checks| checks.iter().filter(|c| c["bucket"] == bucket).count());
    let (failed, running) = (count("fail"), count("pending"));
    let open = pr["state"] == "OPEN";
    let state = (pr["mergeStateStatus"].as_str().filter(|_| open)).map(str::to_lowercase);
    let health = health(&Facts {
        failed,
        running,
        cancelled: count("cancel"),
        conflicts: conflicting(pr),
        changes: pr["reviewDecision"] == "CHANGES_REQUESTED",
        behind: state.as_deref() == Some("behind"),
    });
    json!({"number": pr["number"], "title": pr["title"], "url": pr["url"],
        "state": pr["state"].as_str().map(str::to_lowercase), "health": health,
        "head": pr["headRefOid"], "branch": pr["headRefName"], "mergeCommit": pr["mergeCommit"]["oid"], "base": pr["baseRefName"],
        "failed": failed, "running": running, "mergedAt": pr["mergedAt"],
        "mergedAtMs": pr["mergedAt"].as_str().and_then(iso_ms), "mergeState": state,
        "unresolved": open_threads(pr), "failedCheckItems": checks.map(failed_items),
        "reviewRequested": open && pr["asked"]["totalCount"].as_u64().is_some_and(|n| n > 0), "draft": pr["isDraft"],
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
