//! PR row shaping and status-check rollup bucketing for `prs.json` and PR views.

use brigadier_frames::system::iso_ms;
use serde_json::{Value, json};
use std::collections::BTreeSet;

/// Result of reading a PR/MR's checks: fetched items for display, whether the count is complete
/// enough to trust for session rows, any API/transport error, and any detail-view problem note.
pub(super) struct ChecksRead {
    pub(super) items: Vec<Value>,
    pub(super) complete: bool,
    pub(super) error: Option<String>,
    pub(super) problem: Option<String>,
}

impl ChecksRead {
    pub(super) fn ok(items: Vec<Value>) -> Self {
        Self {
            items,
            complete: true,
            error: None,
            problem: None,
        }
    }

    pub(super) fn incomplete(items: Vec<Value>, problem: impl Into<String>) -> Self {
        Self {
            items,
            complete: false,
            error: None,
            problem: Some(problem.into()),
        }
    }

    pub(super) fn failed(why: String) -> Self {
        Self::failed_with(Vec::new(), why)
    }

    pub(super) fn failed_with(items: Vec<Value>, why: String) -> Self {
        Self {
            items,
            complete: false,
            error: Some(why.clone()),
            problem: Some(why),
        }
    }
}

/// Preserves prior same-head check fields on a fresh open row whose checks were unavailable,
/// keeping all fresh merge/review facts and recomputing `health` from them.
pub(super) fn carry_checks(row: &mut Value, was: &Value) {
    if row["state"] != "open" || !row["failed"].is_null() || was["failed"].is_null() {
        return;
    }
    if !row["head"].as_str().is_some_and(|h| !h.is_empty()) || was["head"] != row["head"] {
        return;
    }
    for field in [
        "failed",
        "running",
        "passed",
        "cancelled",
        "skipped",
        "checks",
        "failedChecks",
        "failedCheckItems",
    ] {
        row[field] = was[field].clone();
    }
    let count = |field: &str| row[field].as_u64().map(|n| n as usize);
    let next = health(&Facts {
        failed: count("failed"),
        running: count("running"),
        cancelled: count("cancelled"),
        conflicts: row["mergeState"] == "dirty" || row["mergeable"] == false,
        changes: row["review"] == "changes_requested",
        behind: row["mergeState"] == "behind",
    });
    row["health"] = next.into();
}

/// Whether two git commit hashes refer to the same commit (handles short Bitbucket hashes).
pub(super) fn same_commit(a: &str, b: &str) -> bool {
    if a.len() < 7 || b.len() < 7 {
        return false;
    }
    let (short, long) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    long.get(..short.len())
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(short))
}

/// A PR's checks from its head commit's rollup, with completeness and any problem note; bucketed
/// and deduplicated as `gh pr checks` does (newest run per name, workflow and event, with queued
/// retries ahead of older completed runs).
pub(super) fn checks_of(pr: &Value) -> ChecksRead {
    let Some(commit) = pr["commits"]["nodes"]
        .as_array()
        .and_then(|nodes| nodes.first())
        .and_then(|node| node.get("commit"))
        .filter(|commit| commit.is_object())
    else {
        return ChecksRead::incomplete(
            Vec::new(),
            "Checks for the latest commit aren't ready yet.",
        );
    };
    let head = pr["headRefOid"].as_str().filter(|s| !s.is_empty());
    let oid = commit["oid"].as_str().filter(|s| !s.is_empty());
    if !matches!((head, oid), (Some(h), Some(o)) if same_commit(h, o)) {
        return ChecksRead::incomplete(
            Vec::new(),
            "Checks for the latest commit aren't ready yet.",
        );
    }
    let Some(rollup) = commit.get("statusCheckRollup") else {
        return ChecksRead::incomplete(Vec::new(), "Checks couldn't be read.");
    };
    if rollup.is_null() {
        let settled = matches!(pr["mergeable"].as_str(), Some("MERGEABLE" | "CONFLICTING"))
            && matches!(
                pr["mergeStateStatus"].as_str(),
                Some("CLEAN" | "HAS_HOOKS" | "BEHIND" | "DIRTY" | "DRAFT")
            );
        return if settled {
            ChecksRead::ok(Vec::new())
        } else {
            ChecksRead::incomplete(Vec::new(), "Checks for the latest commit aren't ready yet.")
        };
    }
    let Some(nodes) = rollup["contexts"]["nodes"].as_array() else {
        return ChecksRead::incomplete(Vec::new(), "Checks couldn't be read.");
    };
    let has_next_page = rollup["contexts"]["pageInfo"]["hasNextPage"].as_bool();
    let mut null_node = false;
    let mut all: Vec<Value> = Vec::with_capacity(nodes.len());
    for c in nodes {
        if !c.is_object() {
            null_node = true;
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
    let known_active = all
        .iter()
        .any(|c| matches!(c["bucket"].as_str(), Some("fail" | "pending")));
    if has_next_page == Some(true) {
        return ChecksRead {
            items: if known_active { all } else { Vec::new() },
            complete: false,
            error: None,
            problem: None,
        };
    }
    if null_node || has_next_page.is_none() {
        return ChecksRead::incomplete(
            if known_active { all } else { Vec::new() },
            "Some checks couldn't be read.",
        );
    }
    ChecksRead::ok(all)
}

fn check_sort_key(c: &Value) -> (bool, Option<&str>, Option<&str>) {
    (
        c["startedAt"].is_null() && c["bucket"] == "pending",
        c["startedAt"].as_str(),
        c["completedAt"].as_str(),
    )
}

/// Checks for `prs.json` rows: complete reads as-is, or incomplete reads only when a failing or
/// pending check is already known so partial passing rollups never appear ready.
fn checks_of_opt(pr: &Value) -> Option<Vec<Value>> {
    let read = checks_of(pr);
    (read.complete || !read.items.is_empty()).then_some(read.items)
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
        "unknown" => "unknown",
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
