//! GitLab (`glab`) MR discovery, API transport, and pipeline checks [D1030].

mod checks;

use super::prs::{Key, kept, mark, sort};
use super::row::{ChecksRead, Facts, carry_checks, failed_items, health, tally};
use super::{GH_SECS, Pr, Repo, cache, failed, setup, tool};
use crate::adapters::{encode, iso_ms};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap};
use std::sync::atomic::AtomicBool;
use std::sync::{LazyLock, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const MAX_CONCURRENT: usize = 6;
const VIEWER_TTL: Duration = Duration::from_secs(10 * 60);

static VIEWERS: LazyLock<Mutex<HashMap<String, (String, Instant)>>> = LazyLock::new(Mutex::default);

pub(super) fn no_glab() -> String {
    "glab isn't installed, or signed in to an account that can read this repository.".into()
}

pub(super) fn glab_api(
    host: &str,
    method: &str,
    path: &str,
    body: Option<&str>,
    secs: u64,
) -> Result<String, String> {
    let bin = cache::find_cli("glab").ok_or_else(no_glab)?;
    let mut cmd = tool(&bin);
    cmd.args(["api", "--hostname", host, "-X", method]);
    if body.is_some() {
        cmd.args(["-H", "Content-Type: application/json", "--input", "-"]);
    }
    cmd.arg(path);
    let out = setup::run_fed(&mut cmd, secs, &AtomicBool::new(false), body).inspect_err(|_| {
        cache::invalidate_cli_if_missing("glab", &bin);
    })?;
    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    if cache::is_rate_limit(&combined) {
        cache::note_rate_limit(host);
    }
    if !out.status.success() {
        return Err(failed(&out));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

pub(super) fn glab_json(
    host: &str,
    method: &str,
    path: &str,
    body: Option<&str>,
    secs: u64,
) -> Result<Value, String> {
    let text = glab_api(host, method, path, body, secs)?;
    if text.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str(&text).map_err(|e| format!("Invalid JSON from GitLab: {e}"))
}

pub(super) fn glab_paginated(host: &str, path: &str, secs: u64) -> Result<Vec<Value>, String> {
    let bin = cache::find_cli("glab").ok_or_else(no_glab)?;
    let mut cmd = tool(&bin);
    cmd.args(["api", "--hostname", host, "--paginate", path]);
    let out = setup::run(&mut cmd, secs).inspect_err(|_| {
        cache::invalidate_cli_if_missing("glab", &bin);
    })?;
    if !out.status.success() {
        let combined = format!(
            "{}\n{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        if cache::is_rate_limit(&combined) {
            cache::note_rate_limit(host);
        }
        return Err(failed(&out));
    }
    let mut items = Vec::new();
    let stream = serde_json::Deserializer::from_slice(&out.stdout).into_iter::<Value>();
    for page in stream {
        match page {
            Ok(Value::Array(arr)) => items.extend(arr),
            Ok(other) => items.push(other),
            Err(e) => return Err(format!("Invalid JSON from GitLab: {e}")),
        }
    }
    Ok(items)
}

pub(super) fn viewer(host: &str) -> Option<String> {
    verified_viewer(host).ok()
}

/// A switch in glab invalidates the previous viewer even before the cache expires.
pub(super) fn verified_viewer(host: &str) -> Result<String, String> {
    let key = host.to_ascii_lowercase();
    let configured = super::accounts::logins(&super::accounts::GLAB, &key);
    if let Some((login, at)) = VIEWERS.lock().unwrap_or_else(|e| e.into_inner()).get(&key)
        && at.elapsed() < VIEWER_TTL
        && configured
            .first()
            .is_some_and(|active| active.eq_ignore_ascii_case(login))
    {
        return Ok(login.clone());
    }
    let user = glab_json(host, "GET", "user", None, GH_SECS)?;
    let login = user["username"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Couldn't verify the signed-in GitLab user on {host}."))?
        .to_string();
    VIEWERS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, (login.clone(), Instant::now()));
    Ok(login)
}

pub(super) fn gl_draft(mr: &Value) -> bool {
    mr["draft"] == true
        || mr["work_in_progress"] == true
        || mr["title"]
            .as_str()
            .is_some_and(|t| t.starts_with("Draft:") || t.starts_with("WIP:"))
}

pub(super) fn gl_state(mr: &Value) -> &'static str {
    match mr["state"].as_str().unwrap_or("") {
        "merged" => "merged",
        "closed" => "closed",
        _ => "open",
    }
}

pub(super) fn gl_view_state(mr: &Value) -> &'static str {
    match gl_state(mr) {
        "open" if gl_draft(mr) => "draft",
        s => s,
    }
}

#[allow(dead_code)]
pub(super) fn fetch_checks(repo: &Repo, iid: u64) -> Vec<Value> {
    checks::fetch_checks(repo, iid)
}

pub(super) fn fetch_checks_for_mr(repo: &Repo, mr: &Value) -> ChecksRead {
    checks::fetch_checks_for_mr(repo, mr)
}

pub(super) fn fetch_checks_for_iid(repo: &Repo, iid: u64) -> ChecksRead {
    checks::fetch_checks_for_iid(repo, iid)
}

/// An open MR's merge state in the words every host's rows share.
pub(super) fn gl_merge_state(mr: &Value) -> Option<&'static str> {
    if gl_state(mr) != "open" {
        return None;
    }
    let said = mr["detailed_merge_status"].as_str();
    Some(match said.map(str::to_ascii_lowercase).as_deref() {
        _ if mr["has_conflicts"] == true => "dirty",
        Some("conflict") => "dirty",
        Some("need_rebase") => "behind",
        Some("checking" | "unchecked" | "preparing") => "unknown",
        Some("mergeable") | None => "clean",
        Some(_) => "blocked",
    })
}

pub(super) fn row_from_gl(mr: &Value, checks: Option<&[Value]>) -> Value {
    let state = gl_state(mr);
    let draft = gl_draft(mr);
    let count = |b: &str| checks.map(|cs| cs.iter().filter(|c| c["bucket"] == b).count());
    let (failed, running, passed, cancelled, skipped) = (
        count("fail"),
        count("pending"),
        count("pass"),
        count("cancel"),
        count("skipping"),
    );
    let merge_state = gl_merge_state(mr);
    let conflicts = merge_state == Some("dirty");
    let health = health(&Facts {
        failed,
        running,
        cancelled,
        conflicts,
        changes: false,
        behind: merge_state == Some("behind"),
    });
    let head = mr["sha"]
        .as_str()
        .or_else(|| mr["diff_refs"]["head_sha"].as_str())
        .unwrap_or("");
    json!({
        "number": mr["iid"],
        "title": mr["title"],
        "url": mr["web_url"],
        "state": state,
        "health": health,
        "head": head,
        "branch": mr["source_branch"],
        "mergeCommit": mr["merge_commit_sha"],
        "base": mr["target_branch"],
        "failed": failed,
        "running": running,
        "mergedAt": mr["merged_at"],
        "draft": draft,
        "updatedAtMs": mr["updated_at"].as_str().and_then(iso_ms),
        "failedChecks": checks.map(|cs| cs.iter().filter(|c| c["bucket"] == "fail").map(|c| c["name"].clone()).collect::<Vec<_>>()),
        "passed": passed,
        "cancelled": cancelled,
        "skipped": skipped,
        "author": mr["author"]["username"],
        "createdAtMs": mr["created_at"].as_str().and_then(iso_ms),
        "comments": mr["user_notes_count"],
        "review": null,
        "checks": checks.map(|cs| {
            let ok = cs.iter().filter(|c| matches!(c["bucket"].as_str(), Some("pass" | "skipping"))).count();
            let fail = cs.iter().filter(|c| matches!(c["bucket"].as_str(), Some("fail" | "cancel"))).count();
            tally(cs.len(), cs.len().saturating_sub(ok), fail)
        }),
        "approved": null,
        "mergeable": match merge_state {
            Some("dirty") => Some(false),
            Some("unknown") | None => None,
            Some(_) => Some(true),
        },
        "mergeState": merge_state,
        "mergedAtMs": mr["merged_at"].as_str().and_then(iso_ms),
        // The list read doesn't count an MR's open threads.
        "unresolved": null,
        "failedCheckItems": checks.map(failed_items),
        "reviewRequested": state == "open" && mr["reviewers"].as_array().is_some_and(|r| !r.is_empty()),
    })
}

pub(super) fn read_branch_and_touched(
    pr: &Pr,
    repo: &Repo,
    found: Vec<Key>,
) -> Result<(Vec<Value>, Option<String>), String> {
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

    let (open_mrs, merged_mrs, mut missed) = if chat {
        (Vec::new(), Vec::new(), None)
    } else {
        let enc_repo = encode(&repo.path);
        let enc_branch = encode(&pr.branch);
        let (open_res, merged_res) = thread::scope(|s| {
            let o = s.spawn(|| {
                let ep = format!(
                    "projects/{enc_repo}/merge_requests?state=opened&source_branch={enc_branch}&per_page=10&order_by=updated_at&sort=desc"
                );
                glab_json(&repo.host, "GET", &ep, None, GH_SECS)
            });
            let m = s.spawn(|| {
                let ep = format!(
                    "projects/{enc_repo}/merge_requests?state=merged&source_branch={enc_branch}&per_page=10&order_by=updated_at&sort=desc"
                );
                glab_json(&repo.host, "GET", &ep, None, GH_SECS)
            });
            (
                o.join()
                    .unwrap_or_else(|_| Err("GitLab open MR read stopped.".into())),
                m.join()
                    .unwrap_or_else(|_| Err("GitLab merged MR read stopped.".into())),
            )
        });
        let open_list = open_res?
            .as_array()
            .cloned()
            .ok_or_else(|| "The host didn't list this branch's MRs.".to_string())?;
        let (merged_list, merged_err) = match merged_res {
            Ok(v) => (v.as_array().cloned().unwrap_or_default(), None),
            Err(why) => (Vec::new(), Some(why)),
        };
        (open_list, merged_list, merged_err)
    };

    let local_head = (!chat).then(|| pr.local_head()).flatten();
    let mine_open: Vec<&Value> = open_mrs
        .iter()
        .filter(|m| {
            gl_state(m) == "open" && checks::gl_belongs(m, repo, &pr.branch, local_head.as_deref())
        })
        .collect();
    let exact = |m: &&&Value| checks::gl_exact(m, local_head.as_deref());
    let open = mine_open
        .iter()
        .filter(exact)
        .find(|m| m["target_branch"] == pr.base)
        .or_else(|| mine_open.iter().find(|m| m["target_branch"] == pr.base))
        .or_else(|| mine_open.iter().find(exact))
        .or_else(|| mine_open.first())
        .copied();
    if !chat {
        super::note_open(&pr.id, &pr.branch, open.and_then(|m| m["iid"].as_u64()));
    }
    for m in merged_mrs.iter().filter(|m| {
        gl_state(m) == "merged" && checks::gl_belongs(m, repo, &pr.branch, local_head.as_deref())
    }) {
        if let (Some(h), Some(c), Some(b)) = (
            m["sha"].as_str(),
            m["merge_commit_sha"].as_str(),
            m["target_branch"].as_str(),
        ) {
            pr.record_merge_oid(h, c, b);
        }
    }

    let mut to_fetch: Vec<Key> = Vec::new();
    for k in numbers.iter().rev() {
        let (r, n) = k;
        if r.is_none() && open.is_some_and(|m| m["iid"].as_u64() == Some(*n)) {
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
                    s.spawn(move || {
                        let ep = format!("projects/{}/merge_requests/{n}", encode(&target.path));
                        (
                            k.clone(),
                            glab_json(&target.host, "GET", &ep, None, GH_SECS),
                        )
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
    if let Some(m) = open {
        raw_items.push((repo.clone(), m.clone()));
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
                .map(|(target, mr)| {
                    let home = &home;
                    s.spawn(move || {
                        // When this poll began reading the checks it got, for `keep_at`.
                        let (checks, err, at) = if gl_state(mr) == "open" {
                            let at = brigadier_frames::log::now_ms();
                            let read = checks::fetch_checks_for_mr(target, mr);
                            let at = read.complete.then_some(at);
                            (read.complete.then_some(read.items), read.error, at)
                        } else {
                            (None, None, None)
                        };
                        (mark(row_from_gl(mr, checks.as_deref()), home), err, at)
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
