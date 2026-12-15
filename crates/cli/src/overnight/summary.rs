//! Real cross-model review tallies from saved review records, and the Morning Summary list
//! across all Overnight sessions (`brigadier overnight summary`).

use crate::workers;
use brigadier_core::{self as core, overnight::Overnight, projects, session};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::fs;
use std::io;
use std::path::Path;

/// Reads real cross-model review records for session `id` during the night (`since` onward)
/// from `<data>/reviews/<key>.json`, `worker.json.review`, and `outcome` log notes.
pub(crate) fn review_tally(data: &Path, id: &str, o: &Overnight, now_head: Option<&str>) -> Value {
    let mut flagged = 0u64;
    let mut fixed = 0u64;
    let mut deferred = 0u64;
    let mut rejected = 0u64;
    let mut rounds = 0u64;
    let mut incomplete = 0u64;
    let mut stale = false;
    let mut seen_keys = BTreeSet::new();
    let mut reviewers = vec![];

    // Collect every non-plan reviewer below `id` created during this night (or referenced by `item.rounds`).
    let mut round_ids: BTreeSet<String> = o
        .items
        .iter()
        .flat_map(|i| i.rounds.iter().cloned())
        .collect();
    for rec in workers::below(data, id) {
        if rec.at >= o.since {
            round_ids.insert(rec.wid);
        }
    }

    for wid in round_ids {
        let Some(link) = workers::link(data, &wid) else {
            continue;
        };
        if link.review.is_null() || !link.review["plan"].is_null() {
            continue;
        }
        let key = link.review["key"].as_str().unwrap_or("").to_string();
        if !key.is_empty() && !seen_keys.insert(key.clone()) {
            continue;
        }
        let job = if key.is_empty() {
            None
        } else {
            fs::read(data.join("reviews").join(format!("{key}.json")))
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        };
        let of = link.review["of"].as_str().unwrap_or("");
        let reviewed_link = (!of.is_empty() && of != "session")
            .then(|| workers::link(data, of))
            .flatten();

        let verdict = job
            .as_ref()
            .and_then(|j| j["verdict"].as_str())
            .or_else(|| {
                reviewed_link
                    .as_ref()
                    .and_then(|a| a.review["verdict"].as_str())
            })
            .unwrap_or("unknown");

        let found_n = job
            .as_ref()
            .and_then(|j| j["kept"].as_u64().or_else(|| j["found"].as_u64()))
            .or_else(|| {
                if link.review["switch"] == true {
                    reviewed_link
                        .as_ref()
                        .and_then(|a| a.review["findings"].as_u64())
                } else {
                    let into = if of == "session" { wid.as_str() } else { of };
                    let mine = format!("{wid}.");
                    workers::outcomes(data, into)
                        .into_iter()
                        .rev()
                        .find(|n| {
                            n["phase"] == "review"
                                && n["id"].as_str().is_some_and(|s| s.starts_with(&mine))
                        })
                        .and_then(|n| n["findings"].as_u64())
                }
            })
            .or_else(|| link.review["findings"].as_u64())
            .unwrap_or(0);

        let mut fx = job.as_ref().and_then(|j| j["fixed"].as_u64()).unwrap_or(0);
        let mut rj = job
            .as_ref()
            .and_then(|j| j["rejected"].as_u64())
            .unwrap_or(0);
        let mut ac = job
            .as_ref()
            .and_then(|j| j["accepted"].as_u64())
            .unwrap_or(0);

        if fx == 0 && rj == 0 && ac == 0 {
            if let Some(a) = &reviewed_link
                && a.review["by"] == wid
            {
                fx = a.review["fixed"].as_u64().unwrap_or(0);
                rj = a.review["rejected_n"].as_u64().unwrap_or(0);
                ac = a.review["accepted"].as_u64().unwrap_or(0);
            } else {
                // Check outcomes logged on session/reviewer or proven exceptions from `overnight.json`.
                let into = if of == "session" { wid.as_str() } else { of };
                let mine = format!("{wid}.");
                if let Some(n) = workers::outcomes(data, into).into_iter().rev().find(|n| {
                    n["phase"] == "review" && n["id"].as_str().is_some_and(|s| s.starts_with(&mine))
                }) {
                    fx = n["fixed"].as_u64().unwrap_or(0);
                    rj = n["rejected"].as_u64().unwrap_or(0);
                    ac = n["accepted"].as_u64().unwrap_or(0);
                }
            }
        }
        // Also count commit-verified `--fixed` / `--rejected` answers recorded by `overnight proven` for this round.
        if fx == 0 && rj == 0 && found_n > 0 {
            for item in &o.items {
                if item.rounds.last().is_some_and(|r| r == &wid)
                    && let Some(p) = &item.proof
                {
                    for line in p.text.lines() {
                        if line.starts_with("- finding ")
                            && line.contains(" fixed after its review:")
                        {
                            fx += 1;
                        } else if line.starts_with("- finding ") && line.contains(" rejected:") {
                            rj += 1;
                        }
                    }
                }
            }
        }

        let answered = fx + rj + ac;
        let def = ac + found_n.saturating_sub(answered);

        // If a clean review ran against a different HEAD than current, flag stale.
        if found_n == 0
            && verdict == "nothing"
            && let Some(curr) = now_head
            && let Some(heads) = link.review["heads"].as_object()
            && heads
                .values()
                .any(|h| h.as_str().is_some_and(|s| !s.is_empty() && s != curr))
        {
            stale = true;
        }
        if verdict == "incomplete" {
            incomplete += 1;
        } else {
            rounds += 1;
        }
        flagged += found_n;
        fixed += fx;
        deferred += def;
        rejected += rj;

        let model = link.ran["model"]
            .as_str()
            .or_else(|| link.ran["name"].as_str())
            .unwrap_or("");
        let agent = link.ran["agent"].as_str().unwrap_or("");
        reviewers.push(json!({
            "id": wid,
            "agent": agent,
            "model": model,
            "verdict": verdict,
            "flagged": found_n,
            "fixed": fx,
            "deferred": def,
            "rejected": rj,
        }));
    }

    json!({
        "rounds": rounds,
        "incomplete": incomplete,
        "flagged": flagged,
        "fixed": fixed,
        "deferred": deferred,
        "rejected": rejected,
        "stale": stale,
        "reviewers": reviewers,
    })
}

/// Lists all Overnight runs (completed morning receipts + currently active nights) for the
/// Morning Summary / Comparison view (`brigadier overnight summary [--json]`).
pub(crate) fn list(data: &Path) -> io::Result<Value> {
    let proj_list = projects::list(data).unwrap_or_default();
    let mut runs = vec![];
    for id in core::ids(data) {
        let dir = core::session_dir(data, &id);
        let o = core::overnight::load(&dir);
        if o.morning.is_none() && !o.night() {
            continue;
        }
        if workers::link(data, &id).is_some() {
            continue;
        }
        if session::lifecycle(&dir) != (None, Value::Null) {
            continue;
        }
        let Ok(spec) = core::load(data, &id) else {
            continue;
        };
        let title = fs::read_to_string(dir.join("title"))
            .ok()
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| {
                o.words
                    .split(['.', '\n'])
                    .next()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| s.chars().take(60).collect())
                    .unwrap_or_else(|| spec.id.clone())
            });
        let project = spec.project.as_ref().and_then(|pid| {
            proj_list
                .iter()
                .find(|p| p.id == *pid)
                .map(|p| json!({"id": pid, "name": p.name, "tint": p.colour}))
        });
        let branch = workers::git(&spec.cwd, &["rev-parse", "--abbrev-ref", "HEAD"])
            .map(|b| b.trim().to_string())
            .filter(|b| !b.is_empty() && b != "HEAD");

        if o.night() {
            let live_receipt = super::receipt::compute(data, &id, &o, false, None);
            runs.push(json!({
                "id": id,
                "title": title,
                "state": "night",
                "since": o.since,
                "at": brigadier_frames::log::now_ms(),
                "ms": brigadier_frames::log::now_ms().saturating_sub(o.since),
                "summary": o.words,
                "project": project,
                "branch": branch,
                "done_count": o.done(),
                "total_count": o.items.len(),
                "decided_count": o.decided.len(),
                "receipt": live_receipt,
            }));
        } else if let Some(m) = &o.morning {
            let receipt = m.receipt.clone().unwrap_or_else(|| {
                super::receipt::compute(data, &id, &o, m.summary.is_none(), None)
            });
            let summary = m
                .summary
                .clone()
                .or_else(|| receipt["summary"].as_str().map(String::from))
                .unwrap_or_else(|| o.words.clone());
            runs.push(json!({
                "id": id,
                "title": title,
                "state": "done",
                "since": m.since,
                "at": m.at,
                "ms": m.at.saturating_sub(m.since),
                "summary": summary,
                "project": project,
                "branch": branch,
                "done_count": o.done(),
                "total_count": o.items.len(),
                "decided_count": o.decided.len(),
                "receipt": receipt,
            }));
        }
    }
    runs.sort_by(|a, b| {
        let ta = a["at"].as_u64().unwrap_or(0);
        let tb = b["at"].as_u64().unwrap_or(0);
        tb.cmp(&ta)
    });
    Ok(json!({"ok": true, "runs": runs}))
}
