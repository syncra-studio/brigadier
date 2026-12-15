//! Tool-sealed Overnight completion receipts computed in Rust from real saved artifacts.
//! Never trusts agent memory: verifies PNG non-blankness on disk, freshness against HEAD/edits,
//! tested URL match against started previews, real review records, checks, and live invariants.

use super::{evidence, summary::review_tally, tree};
use crate::workers;
use brigadier_core::{self as core, overnight::Overnight};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::Path;
use std::time::Instant;

/// Computes a tool-sealed receipt from real saved artifacts for session `id`.
pub(crate) fn compute(
    data: &Path,
    id: &str,
    o: &Overnight,
    user_stopped: bool,
    end_why: Option<&str>,
) -> Value {
    let t0 = Instant::now();
    let dir = core::session_dir(data, id);
    let cwd = core::load(data, id).map(|s| s.cwd).unwrap_or_default();
    let wm = if cwd.is_empty() {
        tree::Watermark::default()
    } else {
        tree::watermark(&cwd)
    };

    let mut blockers: Vec<String> = vec![];
    let mut warnings: Vec<String> = vec![];

    // 1. Items & termination status
    let open = o.open();
    let left_count = o.items.iter().filter(|i| i.proof.is_none()).count();
    if o.items.is_empty() {
        blockers.push("No done list was recorded for this Overnight run.".into());
    } else if !open.is_empty() {
        blockers.push(format!("{} part(s) still open without proof.", open.len()));
    } else if left_count > 0 {
        blockers.push(format!(
            "{left_count} of {} part(s) were left unfinished.",
            o.items.len()
        ));
    }
    if user_stopped {
        blockers.push("Stopped early when you returned.".into());
    }
    if let Some(why) = end_why {
        blockers.push(why.to_string());
    }

    // 2. Started server / preview URLs during this run
    let started_urls = evidence::collect_started_urls(data, id, o.since);
    let started_ports: BTreeSet<u16> = started_urls
        .iter()
        .filter_map(|u| evidence::local_port(u))
        .collect();

    // 3. Real browser audits & screenshots (re-verified on disk!)
    let browser = evidence::inspect_browser(data, id, &dir, o, &wm, &started_urls, &started_ports);
    blockers.extend(browser.blockers);
    warnings.extend(browser.warnings);

    // 4. Verification checks (Fold.runs.last + cached checks at HEAD)
    let check_info = inspect_checks(data, id, &dir, &cwd, o.since, &wm);
    if let Some(b) = check_info.blocker {
        blockers.push(b);
    }

    // 5. Real cross-model review tally
    let review = review_tally(data, id, o, wm.head.as_deref());
    if review["incomplete"].as_u64().unwrap_or(0) > 0 && review["rounds"].as_u64().unwrap_or(0) == 0
    {
        blockers.push("Cross-model review did not finish.".into());
    }
    if review["stale"] == true {
        blockers.push("Clean cross-model review ran before the latest commit (stale).".into());
    }
    let rev_deferred = review["deferred"].as_u64().unwrap_or(0);
    let rev_rejected = review["rejected"].as_u64().unwrap_or(0);
    if rev_deferred > 0 {
        warnings.push(format!(
            "{rev_deferred} review finding(s) deferred or unaddressed."
        ));
    }
    if rev_rejected > 0 {
        warnings.push(format!(
            "{rev_rejected} review finding(s) rejected with exceptions."
        ));
    }

    // 6. "The one thing that must not break" invariant check
    let inv_json = inspect_invariant(o, &wm, &mut blockers, &mut warnings);

    // 7. Report URL check against started previews
    let report_url = o.report.as_ref().and_then(|r| r.url.clone());
    if let Some(u) = &report_url
        && !started_ports.is_empty()
        && let Some(p) = evidence::local_port(u)
        && !started_ports.contains(&p)
    {
        blockers.push(format!(
            "Reported URL {u} does not match any app server started in this run ({}).",
            started_urls.join(", ")
        ));
    }

    // 8. "Try first" concrete steps
    let mut try_first: Vec<String> = o
        .report
        .as_ref()
        .map(|r| r.try_first.clone())
        .unwrap_or_default();
    if try_first.is_empty() {
        if let Some(u) = report_url.as_ref().or_else(|| started_urls.first()) {
            try_first.push(format!("Open {u} and exercise the main flow."));
        }
        for item in o.items.iter().filter(|i| i.proof.is_some()).take(2) {
            try_first.push(format!("Verify: {}", item.title));
        }
        if let Some(inv) = &o.invariant
            && !inv.statement.is_empty()
        {
            try_first.push(format!("Confirm invariant holds: {}", inv.statement));
        }
    }

    let verdict = if !blockers.is_empty() {
        "needs_work"
    } else if !warnings.is_empty() {
        "fine"
    } else {
        "ready"
    };

    json!({
        "sealed": true,
        "at": brigadier_frames::log::now_ms(),
        "compute_ms": t0.elapsed().as_millis() as u64,
        "verdict": verdict,
        "blockers": blockers,
        "warnings": warnings,
        "head": wm.head,
        "dirty": wm.dirty,
        "try_first": try_first,
        "hero": browser.hero,
        "viewport_shots": browser.viewport_shots,
        "audit": browser.audit,
        "screenshots": browser.screenshots,
        "urls": {
            "started": started_urls,
            "tested": browser.tested_urls,
            "report": report_url,
            "matched": browser.url_matched,
        },
        "checks": check_info.json,
        "review": review,
        "invariant": inv_json,
    })
}

/// Returns only the evidence-integrity blockers that refuse `brigadier overnight report`
/// unless `--accept-downgrade` is passed.
pub(crate) fn report_gate_blockers(receipt: &Value) -> Vec<String> {
    receipt["blockers"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|b| {
            let l = b.to_ascii_lowercase();
            l.contains("stale")
                || l.contains("blank")
                || l.contains("single-color")
                || l.contains("corrupt")
                || l.contains("does not match")
                || l.contains("browser audit found")
                || l.contains("must-not-break")
                || l.contains("invariant")
                || l.contains("failed with exit")
                || l.contains("no verified screenshot")
        })
        .map(String::from)
        .collect()
}

struct CheckInfo {
    json: Value,
    blocker: Option<String>,
}

fn inspect_checks(
    data: &Path,
    id: &str,
    dir: &Path,
    cwd: &str,
    since: u64,
    wm: &tree::Watermark,
) -> CheckInfo {
    let mut best: Option<(u64, String, Option<i64>, bool)> = None;
    let mut dirs = vec![dir.to_path_buf()];
    for w in workers::below(data, id) {
        if w.at >= since {
            dirs.push(core::session_dir(data, &w.wid));
        }
    }
    for d in dirs {
        if let Ok(folded) = core::fold(&d, true)
            && let Some(run) = folded.fold.runs.last
            && run.at >= since
        {
            let stale =
                !run.after.is_empty() || (wm.latest_edit_ms > 0 && run.at < wm.latest_edit_ms);
            if best.as_ref().is_none_or(|b| run.at > b.0) {
                best = Some((run.at, run.command, run.exit, stale));
            }
        }
    }
    if let Some(head) = &wm.head
        && !wm.dirty
        && !cwd.is_empty()
    {
        let cached = crate::check::kept_at(Path::new(cwd), head);
        if !cached.is_empty() {
            let any_fail = cached.iter().any(|line| !line.ends_with("exited 0"));
            let cmd = cached[0].clone();
            let exit = if any_fail { 1 } else { 0 };
            return CheckInfo {
                json: json!({"status": if any_fail { "failed" } else { "passed" }, "command": cmd, "exit": exit, "fresh": true}),
                blocker: any_fail.then(|| format!("Cached verification check failed: {cmd}")),
            };
        }
    }
    let Some((at, cmd, exit, stale)) = best else {
        return CheckInfo {
            json: json!({"status": "none", "fresh": false}),
            blocker: None,
        };
    };
    if exit.is_some_and(|c| c != 0) {
        let code = exit.unwrap_or(1);
        return CheckInfo {
            json: json!({"status": "failed", "command": cmd, "exit": code, "at": at, "fresh": !stale}),
            blocker: Some(format!(
                "Verification check `{cmd}` failed with exit {code}."
            )),
        };
    }
    if stale {
        return CheckInfo {
            json: json!({"status": "stale", "command": cmd, "exit": exit, "at": at, "fresh": false}),
            blocker: Some(format!(
                "Verification check `{cmd}` is stale (edited after check ran)."
            )),
        };
    }
    CheckInfo {
        json: json!({"status": if exit == Some(0) { "passed" } else { "unverified" }, "command": cmd, "exit": exit, "at": at, "fresh": true}),
        blocker: None,
    }
}

fn inspect_invariant(
    o: &Overnight,
    wm: &tree::Watermark,
    blockers: &mut Vec<String>,
    warnings: &mut Vec<String>,
) -> Value {
    let Some(inv) = &o.invariant else {
        warnings.push("No \"must not break\" invariant check was run.".into());
        return json!({"status": "missing"});
    };
    if inv.command.is_none() {
        blockers.push(format!(
            "Must-not-break invariant \"{}\" was declared but never verified live.",
            inv.statement
        ));
        return json!({"status": "unverified", "statement": inv.statement});
    }
    if !inv.passed {
        let why = if !inv.repo_clean {
            "left untracked or modified files in the repository"
        } else if inv.negative_exit == Some(0) {
            "broken-case probe exited 0 (rubber-stamp)"
        } else {
            "live check exited non-zero"
        };
        blockers.push(format!(
            "Must-not-break check failed ({why}): {}",
            inv.statement
        ));
        return json!({
            "status": "failed",
            "statement": inv.statement,
            "positive_exit": inv.positive_exit,
            "negative_exit": inv.negative_exit,
            "repo_clean": inv.repo_clean,
            "duration_ms": inv.duration_ms,
            "reason": why,
        });
    }
    if let Err(why) = tree::is_fresh(inv.head.as_deref(), Some(&inv.tree_hash), inv.at, wm) {
        blockers.push(format!(
            "Must-not-break check is stale ({why}): {}",
            inv.statement
        ));
        return json!({
            "status": "stale",
            "statement": inv.statement,
            "positive_exit": inv.positive_exit,
            "negative_exit": inv.negative_exit,
            "repo_clean": inv.repo_clean,
            "duration_ms": inv.duration_ms,
            "reason": why,
        });
    }
    json!({
        "status": "passed",
        "statement": inv.statement,
        "positive_exit": inv.positive_exit,
        "negative_exit": inv.negative_exit,
        "repo_clean": inv.repo_clean,
        "duration_ms": inv.duration_ms,
        "at": inv.at,
        "head": inv.head,
    })
}
