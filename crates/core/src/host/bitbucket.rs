//! Bitbucket Cloud PR discovery, checks, search, stack, users, and default branch [D1030].

mod checks;

use super::bitbucket_auth::{BbAuth, api_json, credential, no_bb};
use super::prs::{Key, kept, mark, sort};
use super::row::{ChecksRead, Facts, carry_checks, failed_items, health, tally};
use super::{GH_SECS, Pr, Repo};
use crate::adapters::{encode, iso_ms};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::thread;

const MAX_CONCURRENT: usize = 6;

pub(super) fn bb_login(user: &Value) -> Option<String> {
    user["username"]
        .as_str()
        .filter(|s| !s.is_empty())
        .or_else(|| user["nickname"].as_str().filter(|s| !s.is_empty()))
        .or_else(|| user["display_name"].as_str().filter(|s| !s.is_empty()))
        .map(String::from)
}

pub(super) fn bb_state(bb: &Value) -> &'static str {
    match bb["state"].as_str().unwrap_or("") {
        "MERGED" => "merged",
        "DECLINED" | "SUPERSEDED" => "closed",
        _ => "open",
    }
}

pub(super) fn bb_view_state(bb: &Value) -> &'static str {
    match bb_state(bb) {
        "open" if bb["draft"] == true => "draft",
        s => s,
    }
}

pub(super) fn bb_review_decision(bb: &Value) -> Option<&'static str> {
    let parts = bb["participants"].as_array()?;
    let mut approved = false;
    for p in parts {
        if p["state"].as_str() == Some("changes_requested") {
            return Some("changes_requested");
        }
        if p["approved"] == true {
            approved = true;
        }
    }
    if approved {
        Some("approved")
    } else if parts.iter().any(|p| p["role"] == "REVIEWER") {
        Some("review_required")
    } else {
        None
    }
}

/// Fetches commit build statuses for `sha` on Bitbucket and shapes them into check items.
#[allow(dead_code)]
pub(super) fn fetch_checks(auth: &BbAuth, repo: &Repo, sha: &str) -> Vec<Value> {
    checks::fetch_checks(auth, repo, sha)
}

pub(super) fn fetch_checks_for_pr(auth: &BbAuth, repo: &Repo, bb: &Value) -> ChecksRead {
    checks::fetch_checks_for_pr(auth, repo, bb)
}

#[allow(dead_code)]
pub(super) fn checks_from_statuses(val: &Value) -> Vec<Value> {
    checks::checks_from_statuses(val)
}

/// Builds a `prs.json` row from a Bitbucket PR object + optional head commit checks.
pub(super) fn row_from_bb(bb: &Value, checks: Option<&[Value]>) -> Value {
    let state = bb_state(bb);
    let draft = bb["draft"] == true;
    let count = |b: &str| checks.map(|cs| cs.iter().filter(|c| c["bucket"] == b).count());
    let (failed, running, passed) = (count("fail"), count("pending"), count("pass"));
    let review = bb_review_decision(bb);
    // Bitbucket's own reply says nothing of conflicts or of a branch being behind.
    let health = health(&Facts {
        failed,
        running,
        cancelled: None,
        conflicts: false,
        changes: review == Some("changes_requested"),
        behind: false,
    });
    let head = bb["source"]["commit"]["hash"].as_str().unwrap_or("");
    let branch = bb["source"]["branch"]["name"].as_str().unwrap_or("");
    let base = bb["destination"]["branch"]["name"].as_str().unwrap_or("");
    let merge_commit = bb["merge_commit"]["hash"].as_str();
    let updated_ms = bb["updated_on"].as_str().and_then(iso_ms);
    let created_ms = bb["created_on"].as_str().and_then(iso_ms);
    let merged_at = (state == "merged").then(|| bb["updated_on"].clone());
    json!({
        "number": bb["id"],
        "title": bb["title"],
        "url": bb["links"]["html"]["href"],
        "state": state,
        "health": health,
        "head": head,
        "branch": branch,
        "mergeCommit": merge_commit,
        "base": base,
        "failed": failed,
        "running": running,
        "mergedAt": merged_at,
        "draft": draft,
        "updatedAtMs": updated_ms,
        "failedChecks": checks.map(|cs| cs.iter().filter(|c| c["bucket"] == "fail").map(|c| c["name"].clone()).collect::<Vec<_>>()),
        "passed": passed,
        "cancelled": checks.map(|_| 0usize),
        "skipped": checks.map(|_| 0usize),
        "author": bb_login(&bb["author"]),
        "createdAtMs": created_ms,
        "comments": bb["comment_count"],
        "review": review,
        "checks": checks.map(|cs| {
            let ok = cs.iter().filter(|c| c["bucket"] == "pass").count();
            let fail = cs.iter().filter(|c| c["bucket"] == "fail").count();
            tally(cs.len(), cs.len().saturating_sub(ok), fail)
        }),
        "approved": match review {
            Some("approved") => Some(true),
            Some("changes_requested" | "review_required") => Some(false),
            _ => None,
        },
        "mergeable": (state == "open").then_some(true),
        "mergeState": null,
        "mergedAtMs": merged_at.as_ref().and_then(Value::as_str).and_then(iso_ms),
        "unresolved": null,
        "failedCheckItems": checks.map(failed_items),
        "reviewRequested": state == "open" && review == Some("review_required"),
    })
}

/// Reads the branch's PRs and any touched/attached PRs on Bitbucket for `prs.json`.
pub(super) fn read_branch_and_touched(
    pr: &Pr,
    repo: &Repo,
    found: Vec<Key>,
) -> Result<(Vec<Value>, Option<String>), String> {
    let auth = credential(&pr.data, &repo.host, pr.account.as_deref()).ok_or_else(no_bb)?;
    let old = kept(&pr.dir);
    let chat = pr.branch.is_empty();
    let web = format!("https://{}/", repo.host);
    let old_rows: Vec<&Value> = old["prs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|p| !chat || p["url"].as_str().is_some_and(|u| u.starts_with(&web)))
        .collect();
    let numbers: BTreeSet<Key> = old_rows
        .iter()
        .filter(|p| p["live"] == true || p["state"] == "open" || !p["repo"].is_null())
        .map(|p| {
            (
                p["repo"].as_str().map(str::to_ascii_lowercase),
                p["number"].as_u64().unwrap_or(0),
            )
        })
        .chain(
            found
                .into_iter()
                .map(|(r, n)| (r.map(|s| s.to_ascii_lowercase()), n)),
        )
        .chain(super::create::attached(&pr.dir))
        .filter(|(_, n)| *n > 0)
        .collect();
    let merged_was = |k: &Key| {
        old_rows.iter().find(|p| {
            (
                p["repo"].as_str().map(str::to_ascii_lowercase),
                p["number"].as_u64().unwrap_or(0),
            ) == *k
                && p["state"] == "merged"
        })
    };

    let (open_prs, merged_prs, mut missed) = if chat {
        (Vec::new(), Vec::new(), None)
    } else {
        let escaped = pr.branch.replace('\\', "\\\\").replace('"', "\\\"");
        let q = encode(&format!("source.branch.name=\"{escaped}\""));
        let (open_res, merged_res) = thread::scope(|s| {
            let auth = &auth;
            let o = s.spawn(|| {
                let path = format!(
                    "repositories/{}/pullrequests?q={q}&state=OPEN&sort=-updated_on&pagelen=10&fields=%2Bvalues.participants",
                    repo.path
                );
                api_json(auth, &repo.host, "GET", &path, None, GH_SECS)
            });
            let m = s.spawn(|| {
                let path = format!(
                    "repositories/{}/pullrequests?q={q}&state=MERGED&sort=-updated_on&pagelen=10",
                    repo.path
                );
                api_json(auth, &repo.host, "GET", &path, None, GH_SECS)
            });
            (
                o.join()
                    .unwrap_or_else(|_| Err("Bitbucket open PR read stopped.".into())),
                m.join()
                    .unwrap_or_else(|_| Err("Bitbucket merged PR read stopped.".into())),
            )
        });
        let open_list = open_res?["values"]
            .as_array()
            .cloned()
            .ok_or_else(|| "The host didn't list this branch's PRs.".to_string())?;
        let (merged_list, merged_err) = match merged_res {
            Ok(v) => (v["values"].as_array().cloned().unwrap_or_default(), None),
            Err(why) => (Vec::new(), Some(why)),
        };
        (open_list, merged_list, merged_err)
    };

    let local_head = (!chat).then(|| pr.local_head()).flatten();
    let mine_open: Vec<&Value> = open_prs
        .iter()
        .filter(|p| {
            bb_state(p) == "open" && checks::bb_belongs(p, repo, &pr.branch, local_head.as_deref())
        })
        .collect();
    let exact = |p: &&&Value| checks::bb_exact(p, repo, local_head.as_deref());
    let open = mine_open
        .iter()
        .filter(exact)
        .find(|p| p["destination"]["branch"]["name"] == pr.base)
        .or_else(|| {
            mine_open
                .iter()
                .find(|p| p["destination"]["branch"]["name"] == pr.base)
        })
        .or_else(|| mine_open.iter().find(exact))
        .or_else(|| mine_open.first())
        .copied();
    if !chat {
        super::note_open(&pr.id, &pr.branch, open.and_then(|p| p["id"].as_u64()));
    }
    for p in merged_prs.iter().filter(|p| {
        bb_state(p) == "merged" && checks::bb_belongs(p, repo, &pr.branch, local_head.as_deref())
    }) {
        if let (Some(h), Some(c), Some(b)) = (
            p["source"]["commit"]["hash"].as_str(),
            p["merge_commit"]["hash"].as_str(),
            p["destination"]["branch"]["name"].as_str(),
        ) {
            pr.record_merge_oid(h, c, b);
        }
    }

    let mut to_fetch: Vec<Key> = Vec::new();
    for k in numbers.iter().rev() {
        let (r, n) = k;
        if r.is_none() && open.is_some_and(|p| p["id"].as_u64() == Some(*n)) {
            continue;
        }
        if merged_was(k).is_none() {
            to_fetch.push(k.clone());
        }
    }

    let fetched: Vec<(Key, Result<Value, String>)> = thread::scope(|s| {
        let mut out = Vec::new();
        for chunk in to_fetch.chunks(MAX_CONCURRENT) {
            let handles: Vec<_> = chunk
                .iter()
                .map(|k| {
                    let target = match &k.0 {
                        Some(other) => repo.at(other),
                        None => repo.clone(),
                    };
                    let n = k.1;
                    let auth = &auth;
                    s.spawn(move || {
                        let path = format!("repositories/{}/pullrequests/{n}", target.path);
                        let res = api_json(auth, &target.host, "GET", &path, None, GH_SECS);
                        (k.clone(), res)
                    })
                })
                .collect();
            for h in handles {
                if let Ok(item) = h.join() {
                    out.push(item);
                }
            }
        }
        out
    });

    let mut raw_items: Vec<(Repo, Value)> = Vec::new();
    if let Some(p) = open {
        raw_items.push((repo.clone(), p.clone()));
    }
    let mut rows: Vec<Value> = Vec::new();
    for k in numbers.iter().rev() {
        if let Some(was) = merged_was(k) {
            rows.push((*was).clone());
            continue;
        }
        if let Some((_, res)) = fetched.iter().find(|(fk, _)| fk == k) {
            match res {
                Ok(val) => {
                    let target = match &k.0 {
                        Some(other) => repo.at(other),
                        None => repo.clone(),
                    };
                    raw_items.push((target, val.clone()));
                }
                Err(why) => {
                    let was = old_rows.iter().find(|p| {
                        (
                            p["repo"].as_str().map(str::to_ascii_lowercase),
                            p["number"].as_u64().unwrap_or(0),
                        ) == *k
                    });
                    if let Some(was) = was {
                        rows.push((*was).clone());
                        missed.get_or_insert_with(|| why.clone());
                    }
                }
            }
        }
    }

    let home = if chat { repo.at("") } else { repo.clone() };
    let checked: Vec<(Value, Option<String>, Option<u64>)> = thread::scope(|s| {
        let mut out = Vec::new();
        for chunk in raw_items.chunks(MAX_CONCURRENT) {
            let handles: Vec<_> = chunk
                .iter()
                .map(|(target, bb)| {
                    let auth = &auth;
                    let home = &home;
                    s.spawn(move || {
                        // When this poll began reading the checks it got, for `keep_at`.
                        let (checks, err, at) = if bb_state(bb) == "open" {
                            let at = brigadier_frames::log::now_ms();
                            let read = checks::fetch_checks_for_pr(auth, target, bb);
                            let at = read.complete.then_some(at);
                            (read.complete.then_some(read.items), read.error, at)
                        } else {
                            (None, None, None)
                        };
                        (mark(row_from_bb(bb, checks.as_deref()), home), err, at)
                    })
                })
                .collect();
            for h in handles {
                if let Ok(item) = h.join() {
                    out.push(item);
                }
            }
        }
        out
    });
    for (row, err, checks_at) in checked {
        if let Some(at) = checks_at {
            pr.note_checks_read(&row, at);
        }
        rows.push(row);
        if let Some(why) = err {
            missed.get_or_insert(why);
        }
    }
    for p in &mut rows {
        let pk = (
            p["repo"].as_str().map(str::to_ascii_lowercase),
            p["number"].as_u64().unwrap_or(0),
        );
        let was = old_rows.iter().find(|o| {
            (
                o["repo"].as_str().map(str::to_ascii_lowercase),
                o["number"].as_u64().unwrap_or(0),
            ) == pk
        });
        if let Some(was) = was {
            carry_checks(p, was);
        }
        if p["state"] == "open" || was.is_some_and(|o| o["live"] == true || o["state"] == "open") {
            p["live"] = true.into();
        }
    }
    sort(&mut rows);
    Ok((rows, missed))
}
