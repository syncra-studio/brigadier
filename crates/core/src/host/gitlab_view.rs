//! GitLab (`glab`) MR detail view [D1030].

use super::gitlab::{
    fetch_checks_for_iid, fetch_checks_for_mr, gl_merge_state, gl_state, gl_view_state, glab_json,
    part, row_from_gl, viewer,
};
use super::row::{Facts, status};
use super::view::{keep, kept_path, now_ms};
use super::{GH_SECS, Pr, Repo};
use brigadier_frames::system::{encode, iso_ms};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io;
use std::thread;

pub(super) fn gl_to_gh_reaction(name: &str) -> Option<&'static str> {
    match name {
        "thumbsup" | "+1" => Some("THUMBS_UP"),
        "thumbsdown" | "-1" => Some("THUMBS_DOWN"),
        "laughing" | "smile" => Some("LAUGH"),
        "tada" => Some("HOORAY"),
        "confused" => Some("CONFUSED"),
        "heart" => Some("HEART"),
        "rocket" => Some("ROCKET"),
        "eyes" => Some("EYES"),
        _ => None,
    }
}

fn shape_awards(awards: &[Value], viewer: Option<&str>) -> Vec<Value> {
    let mut counts: BTreeMap<&'static str, (u64, bool)> = BTreeMap::new();
    for a in awards {
        let Some(name) = a["name"].as_str().and_then(gl_to_gh_reaction) else {
            continue;
        };
        let entry = counts.entry(name).or_insert((0, false));
        entry.0 += 1;
        if viewer.is_some_and(|v| {
            a["user"]["username"]
                .as_str()
                .is_some_and(|u| u.eq_ignore_ascii_case(v))
        }) {
            entry.1 = true;
        }
    }
    counts
        .into_iter()
        .map(|(content, (count, mine))| json!({"content": content, "count": count, "mine": mine}))
        .collect()
}

pub(super) fn view(pr: &Pr, repo: &Repo, other: Option<&str>, number: u64) -> io::Result<Value> {
    let enc = part(&repo.path);
    let base_ep = format!("projects/{enc}/merge_requests/{number}");
    let started_ms = now_ms();
    let (mr_res, commits_res, discs_res, approvals_res, me, awards_res) = thread::scope(|s| {
        let d = s.spawn(|| glab_json(&repo.host, "GET", &base_ep, None, GH_SECS));
        let c = s.spawn(|| {
            let ep = format!("{base_ep}/commits?per_page=100");
            glab_json(&repo.host, "GET", &ep, None, GH_SECS)
        });
        let ds = s.spawn(|| {
            let ep = format!("{base_ep}/discussions?per_page=100");
            glab_json(&repo.host, "GET", &ep, None, GH_SECS)
        });
        let ap = s.spawn(|| {
            let ep = format!("{base_ep}/approvals");
            glab_json(&repo.host, "GET", &ep, None, GH_SECS)
        });
        let vw = s.spawn(|| viewer(&repo.host));
        let aw = s.spawn(|| {
            let ep = format!("{base_ep}/award_emoji?per_page=100");
            glab_json(&repo.host, "GET", &ep, None, GH_SECS)
        });
        (
            d.join().unwrap_or_else(|_| Err("MR read stopped.".into())),
            c.join()
                .unwrap_or_else(|_| Err("Commits read stopped.".into())),
            ds.join()
                .unwrap_or_else(|_| Err("Discussions read stopped.".into())),
            ap.join()
                .unwrap_or_else(|_| Err("Approvals read stopped.".into())),
            vw.join().unwrap_or_default(),
            aw.join()
                .unwrap_or_else(|_| Err("Awards read stopped.".into())),
        )
    });

    let mr = mr_res.map_err(io::Error::other)?;
    let checks_started_ms = now_ms();
    let checks = if gl_state(&mr) == "open" {
        fetch_checks_for_mr(repo, &mr)
    } else {
        fetch_checks_for_iid(repo, number)
    };
    let head_sha = mr["sha"]
        .as_str()
        .or_else(|| mr["diff_refs"]["head_sha"].as_str())
        .unwrap_or("");
    let base_sha = mr["diff_refs"]["base_sha"].as_str().unwrap_or("");
    let branch = mr["source_branch"].as_str().unwrap_or("");
    let base_branch = mr["target_branch"].as_str().unwrap_or("");
    let author = mr["author"]["username"].as_str().map(String::from);
    let authored = me
        .as_deref()
        .zip(author.as_deref())
        .is_some_and(|(v, a)| v.eq_ignore_ascii_case(a));

    let commits_raw = commits_res
        .ok()
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    let commits: Vec<Value> = commits_raw
        .iter()
        .rev()
        .map(|c| {
            json!({
                "sha": c["id"],
                "message": c["title"],
                "atMs": c["committed_date"].as_str().or_else(|| c["created_at"].as_str()).and_then(iso_ms),
                "author": c["author_name"],
            })
        })
        .collect();

    let mut reviewers: Vec<Value> = Vec::new();
    let approved_by: Vec<String> = approvals_res
        .ok()
        .and_then(|v| v["approved_by"].as_array().cloned())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|a| a["user"]["username"].as_str().map(String::from))
        .collect();
    for login in &approved_by {
        if author
            .as_deref()
            .is_none_or(|a| !a.eq_ignore_ascii_case(login))
            && reviewers.iter().all(|r| r["login"] != *login)
        {
            reviewers.push(json!({"login": login, "state": "approved"}));
        }
    }
    for r in mr["reviewers"].as_array().into_iter().flatten() {
        if let Some(login) = r["username"].as_str()
            && author
                .as_deref()
                .is_none_or(|a| !a.eq_ignore_ascii_case(login))
            && reviewers.iter().all(|x| x["login"] != login)
        {
            reviewers.push(json!({"login": login, "state": "requested"}));
        }
    }

    let mut comments: Vec<Value> = Vec::new();
    let mut events: Vec<Value> = Vec::new();
    let mut timeline: Vec<Value> = Vec::new();
    for c in &commits {
        timeline.push(json!({
            "kind": "commits",
            "id": c["sha"],
            "atMs": c["atMs"],
            "actor": c["author"],
            "commits": [c],
        }));
    }

    let web_url = mr["web_url"].as_str().unwrap_or("");
    let discs = discs_res
        .ok()
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    for disc in &discs {
        let disc_id = disc["id"].as_str().unwrap_or("");
        let notes = disc["notes"].as_array().cloned().unwrap_or_default();
        let mut diff_cids: Vec<String> = Vec::new();
        let mut diff_meta: Option<(String, bool, bool, u64, Option<String>)> = None;
        for note in &notes {
            let nid = note["id"].as_u64().unwrap_or(0);
            let at_ms = note["created_at"].as_str().and_then(iso_ms);
            let who = note["author"]["username"].as_str().map(String::from);
            let body = note["body"].as_str().unwrap_or("");
            if note["system"] == true {
                let lc = body.to_ascii_lowercase();
                let kind = if lc.contains("approved this merge request") {
                    Some("approved")
                } else if lc.starts_with("merged") {
                    Some("merged")
                } else if lc.starts_with("closed") {
                    Some("closed")
                } else if lc.starts_with("reopened") {
                    Some("reopened")
                } else if lc.contains("marked this merge request as **draft**") {
                    Some("draft")
                } else if lc.contains("marked this merge request as **ready**") {
                    Some("ready")
                } else if lc.contains("requested review") {
                    Some("review_requested")
                } else {
                    None
                };
                if let Some(k) = kind {
                    let eid = format!("gl_e_{nid}");
                    events.push(
                        json!({"id": eid, "atMs": at_ms, "kind": k, "actor": who, "detail": null}),
                    );
                    let t_item = match k {
                        "approved" => {
                            json!({"kind": "review", "id": eid, "atMs": at_ms, "actor": who, "bot": false, "state": "approved", "was": null, "said": false, "threads": [], "minimized": null})
                        }
                        "merged" => {
                            json!({"kind": "merged", "id": eid, "atMs": at_ms, "actor": who, "bot": false, "sha": mr["merge_commit_sha"], "base": base_branch})
                        }
                        "review_requested" => {
                            json!({"kind": "requested", "id": eid, "atMs": at_ms, "actor": who, "bot": false, "who": []})
                        }
                        other => {
                            json!({"kind": other, "id": eid, "atMs": at_ms, "actor": who, "bot": false})
                        }
                    };
                    timeline.push(t_item);
                }
                continue;
            }
            let can_edit = me
                .as_deref()
                .zip(who.as_deref())
                .is_some_and(|(v, a)| v.eq_ignore_ascii_case(a));
            let pos = note["position"].as_object();
            let path = pos
                .and_then(|p| {
                    p.get("new_path")
                        .and_then(Value::as_str)
                        .or_else(|| p.get("old_path").and_then(Value::as_str))
                })
                .map(String::from);
            let new_line = pos.and_then(|p| p.get("new_line")).and_then(Value::as_u64);
            let old_line = pos.and_then(|p| p.get("old_line")).and_then(Value::as_u64);
            let line = new_line.or(old_line);
            let left = new_line.is_none() && old_line.is_some();
            let resolvable = note["resolvable"] == true;
            let resolved = resolvable.then(|| note["resolved"] == true);
            let item_id = format!("gl_n_{nid}");
            let thread_id =
                if !disc_id.is_empty() && (path.is_some() || resolvable || notes.len() > 1) {
                    Some(format!("gl_disc_{disc_id}"))
                } else {
                    None
                };
            comments.push(json!({
                "id": item_id,
                "author": who,
                "path": path,
                "line": line,
                "body": body,
                "atMs": at_ms,
                "url": (!web_url.is_empty()).then(|| format!("{web_url}#note_{nid}")),
                "bot": note["author"]["bot"] == true,
                "minimized": null,
                "node": item_id,
                "canEdit": can_edit,
                "canDelete": can_edit,
                "reactions": [],
                "thread": thread_id,
                "resolved": resolved,
                "pending": false,
            }));
            if let Some(p) = path {
                diff_cids.push(item_id);
                let meta = diff_meta.get_or_insert((p, false, left, at_ms.unwrap_or(0), who));
                if note["resolved"] == true {
                    meta.1 = true;
                }
            } else if !diff_cids.is_empty() {
                diff_cids.push(item_id);
            } else {
                timeline.push(json!({"kind": "comment", "id": item_id, "atMs": at_ms}));
            }
        }
        if let Some((path, resolved, left, at_ms, who)) = diff_meta {
            timeline.push(json!({
                "kind": "review",
                "id": format!("gl_disc_{disc_id}"),
                "atMs": at_ms,
                "actor": who,
                "bot": false,
                "state": "commented",
                "was": null,
                "said": false,
                "threads": [{
                    "id": format!("gl_disc_{disc_id}"),
                    "path": path,
                    "resolved": resolved,
                    "outdated": false,
                    "left": left,
                    "comments": diff_cids,
                }],
                "minimized": null,
            }));
        }
    }
    comments.sort_by_key(|c| c["atMs"].as_u64());
    events.sort_by_key(|e| std::cmp::Reverse(e["atMs"].as_u64()));
    timeline.sort_by_key(|t| t["atMs"].as_u64());

    let state = gl_view_state(&mr);
    let failed = checks
        .items
        .iter()
        .filter(|c| c["state"] == "failed")
        .count();
    let running = checks
        .items
        .iter()
        .filter(|c| c["state"] == "running")
        .count();
    let merge_state = gl_merge_state(&mr);
    let conflicts = merge_state == Some("dirty");
    let facts = Facts {
        failed: (checks.complete || failed > 0).then_some(failed),
        running: (checks.complete || running > 0).then_some(running),
        cancelled: None,
        conflicts,
        changes: false,
        behind: merge_state == Some("behind"),
    };
    let problem = if gl_state(&mr) == "open" {
        checks.problem.or(checks.error)
    } else {
        checks.error
    };
    let status = status(state, &facts, false);
    let blocked = failed > 0 || conflicts;
    let mine = other.is_none() && !pr.branch.is_empty() && branch == pr.branch;
    if mine && matches!(state, "open" | "draft") {
        super::note_open(&pr.id, &pr.branch, Some(number));
    } else if mine && super::open_pr(&pr.id, &pr.branch) == Some(number) {
        super::note_open(&pr.id, &pr.branch, None);
    }

    let auto_merge = (mr["merge_when_pipeline_succeeds"] == true
        || mr["auto_merge_enabled"] == true)
        .then(|| json!({"method": "merge", "by": mr["merge_user"]["username"]}));
    let awards = awards_res
        .ok()
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    let check_items: Vec<Value> = checks
        .items
        .iter()
        .map(|c| {
            json!({
                "id": c["id"], "name": c["name"], "state": c["state"],
                "durationMs": c["durationMs"], "logTail": null, "url": c["url"], "atMs": c["atMs"]
            })
        })
        .collect();
    let repo_url = repo.url();
    let files_count = mr["changes_count"]
        .as_str()
        .and_then(|s| s.trim_end_matches('+').parse::<u64>().ok())
        .or_else(|| mr["changes_count"].as_u64());

    let view = json!({
        "id": number.to_string(),
        "number": number,
        "title": mr["title"],
        "url": web_url,
        "ref": format!("{}/{}#{number}", repo.host, repo.path),
        "node": format!("gl_mr_{number}"),
        "viewer": me,
        "canEdit": mr["user_can_merge"] == true || authored,
        "authored": authored,
        "reactions": shape_awards(&awards, me.as_deref()),
        "pending": null,
        "autoMerge": auto_merge,
        "body": mr["description"].as_str().unwrap_or(""),
        "host": repo.name(),
        "repo": repo.path,
        "state": state,
        "status": status,
        "labels": mr["labels"].as_array().cloned().unwrap_or_default(),
        "blockers": blocked.then(|| json!({"failedChecks": failed, "changesBy": [], "conflicts": conflicts})),
        "mergeState": merge_state,
        "head": head_sha,
        "baseSha": base_sha,
        "branch": branch,
        "base": base_branch,
        "onBranch": mine,
        "openedBy": author,
        "openedAtMs": mr["created_at"].as_str().and_then(iso_ms),
        "links": {
            "author": mr["author"]["web_url"],
            "repo": repo_url,
            "branch": (!branch.is_empty()).then(|| format!("{repo_url}/-/tree/{}", encode(branch))),
        },
        "checkedAtMs": now_ms(),
        "problem": problem,
        "additions": null,
        "deletions": null,
        "files": files_count,
        "commitCount": commits.len(),
        "commits": commits,
        "reviewers": reviewers,
        "checks": check_items,
        "comments": comments,
        "events": events,
        "timeline": timeline,
        "drafts": [],
    });
    keep(&kept_path(&pr.dir, other, number, "json"), &view);
    let row_checks =
        (gl_state(&mr) == "open" && checks.complete).then_some(checks.items.as_slice());
    pr.keep_row_value_with_checks_at(
        row_from_gl(&mr, row_checks),
        json!(head_sha),
        mine,
        started_ms,
        checks_started_ms,
    );
    Ok(view)
}
