//! Bitbucket Cloud PR detail view [D1030].

use super::bitbucket::{bb_login, bb_state, bb_view_state, fetch_checks_for_pr, row_from_bb};
use super::bitbucket_auth::{api_json, credential, no_bb};
use super::row::{Facts, status};
use super::view::{keep, kept_path, now_ms};
use super::{GH_SECS, Pr, Repo};
use brigadier_frames::system::{encode, iso_ms};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io;
use std::thread;

pub(super) fn view(pr: &Pr, repo: &Repo, other: Option<&str>, number: u64) -> io::Result<Value> {
    let auth =
        credential(&pr.data, &repo.host, pr.pick(repo)).ok_or_else(|| io::Error::other(no_bb()))?;
    let base_ep = format!("repositories/{}/pullrequests/{number}", repo.path);

    let started_ms = now_ms();
    let (detail, commits_res, comments_res, activity_res) = thread::scope(|s| {
        let d = s.spawn(|| api_json(&auth, &repo.host, "GET", &base_ep, None, GH_SECS));
        let c = s.spawn(|| {
            let ep = format!("{base_ep}/commits?pagelen=100");
            api_json(&auth, &repo.host, "GET", &ep, None, GH_SECS)
        });
        let m = s.spawn(|| {
            let ep = format!("{base_ep}/comments?pagelen=100");
            api_json(&auth, &repo.host, "GET", &ep, None, GH_SECS)
        });
        // Bitbucket refuses more than 50 here.
        let a = s.spawn(|| {
            let ep = format!("{base_ep}/activity?pagelen=50");
            api_json(&auth, &repo.host, "GET", &ep, None, GH_SECS)
        });
        (
            d.join().unwrap_or_else(|_| Err("PR read stopped.".into())),
            c.join()
                .unwrap_or_else(|_| Err("Commits read stopped.".into())),
            m.join()
                .unwrap_or_else(|_| Err("Comments read stopped.".into())),
            a.join()
                .unwrap_or_else(|_| Err("Activity read stopped.".into())),
        )
    });

    let bb = detail.map_err(io::Error::other)?;
    let head_sha = bb["source"]["commit"]["hash"].as_str().unwrap_or("");
    let base_sha = bb["destination"]["commit"]["hash"].as_str().unwrap_or("");
    let branch = bb["source"]["branch"]["name"].as_str().unwrap_or("");
    let base_branch = bb["destination"]["branch"]["name"].as_str().unwrap_or("");
    let checks_started_ms = now_ms();
    let checks = fetch_checks_for_pr(&auth, repo, &bb);

    let viewer = auth.viewer().map(String::from);
    let author = bb_login(&bb["author"]);
    let authored = viewer
        .as_deref()
        .zip(author.as_deref())
        .is_some_and(|(v, a)| v.eq_ignore_ascii_case(a));

    let commits_raw = commits_res
        .ok()
        .and_then(|v| v["values"].as_array().cloned())
        .unwrap_or_default();
    let commits: Vec<Value> = commits_raw
        .iter()
        .rev()
        .map(|c| {
            let headline = c["message"]
                .as_str()
                .unwrap_or("")
                .lines()
                .next()
                .unwrap_or("");
            let who = bb_login(&c["author"]["user"])
                .or_else(|| c["author"]["raw"].as_str().map(String::from));
            json!({
                "sha": c["hash"],
                "message": headline,
                "atMs": c["date"].as_str().and_then(iso_ms),
                "author": who,
            })
        })
        .collect();

    let mut reviewers: Vec<Value> = Vec::new();
    for p in bb["participants"].as_array().into_iter().flatten() {
        let Some(login) = bb_login(&p["user"]) else {
            continue;
        };
        if author
            .as_deref()
            .is_some_and(|a| a.eq_ignore_ascii_case(&login))
        {
            continue;
        }
        let state = if p["state"].as_str() == Some("changes_requested") {
            "changes"
        } else if p["approved"] == true {
            "approved"
        } else if p["role"].as_str() == Some("REVIEWER") {
            "requested"
        } else {
            continue;
        };
        if reviewers.iter().all(|r| r["login"] != login) {
            reviewers.push(json!({"login": login, "state": state}));
        }
    }

    let raw_comments = comments_res
        .ok()
        .and_then(|v| v["values"].as_array().cloned())
        .unwrap_or_default();
    let mut parent_map: HashMap<u64, u64> = HashMap::new();
    for c in &raw_comments {
        if let (Some(id), Some(pid)) = (c["id"].as_u64(), c["parent"]["id"].as_u64()) {
            parent_map.insert(id, pid);
        }
    }
    let root_of = |mut id: u64| -> u64 {
        let mut hops = 0;
        while let Some(&p) = parent_map.get(&id) {
            id = p;
            hops += 1;
            if hops > 32 {
                break;
            }
        }
        id
    };

    let mut raw_comments = raw_comments;
    raw_comments.sort_by_key(|c| c["created_on"].as_str().and_then(iso_ms).unwrap_or(0));

    type InlineThread = (String, bool, bool, Vec<String>, u64, Option<String>);
    let mut comments: Vec<Value> = Vec::new();
    let mut inline_threads: HashMap<u64, InlineThread> = HashMap::new();
    let mut conv_items: Vec<Value> = Vec::new();

    // First pass: register inline thread roots so replies appearing out of order still attach.
    for c in &raw_comments {
        if c["deleted"] == true {
            continue;
        }
        let Some(cid) = c["id"].as_u64() else {
            continue;
        };
        if let Some(inline) = c["inline"].as_object()
            && let Some(p) = inline.get("path").and_then(Value::as_str)
        {
            let root_id = root_of(cid);
            let to_line = inline.get("to").and_then(Value::as_u64);
            let from_line = inline.get("from").and_then(Value::as_u64);
            let left = to_line.is_none() && from_line.is_some();
            let resolved = c["resolution"].is_object();
            let at_ms = c["created_on"].as_str().and_then(iso_ms).unwrap_or(0);
            let who = bb_login(&c["user"]);
            let entry = inline_threads
                .entry(root_id)
                .or_insert_with(|| (p.to_string(), resolved, left, Vec::new(), at_ms, who));
            if resolved {
                entry.1 = true;
            }
        }
    }

    for c in &raw_comments {
        if c["deleted"] == true {
            continue;
        }
        let Some(cid) = c["id"].as_u64() else {
            continue;
        };
        let who = bb_login(&c["user"]);
        let can_edit = viewer
            .as_deref()
            .zip(who.as_deref())
            .is_some_and(|(v, a)| v.eq_ignore_ascii_case(a));
        let at_ms = c["created_on"].as_str().and_then(iso_ms);
        let inline = c["inline"].as_object();
        let path = inline
            .and_then(|o| o.get("path"))
            .and_then(Value::as_str)
            .map(String::from);
        let to_line = inline.and_then(|o| o.get("to")).and_then(Value::as_u64);
        let from_line = inline.and_then(|o| o.get("from")).and_then(Value::as_u64);
        let line = to_line.or(from_line);
        let left = to_line.is_none() && from_line.is_some();
        let resolved = c["resolution"].is_object();
        let root_id = root_of(cid);
        let thread = if path.is_some() || parent_map.contains_key(&cid) {
            Some(format!("bb_c_{root_id}"))
        } else {
            None
        };
        let item_id = format!("bb_c_{cid}");
        comments.push(json!({
            "id": item_id,
            "author": who,
            "path": path,
            "line": line,
            "body": c["content"]["raw"].as_str().unwrap_or(""),
            "atMs": at_ms,
            "url": c["links"]["html"]["href"],
            "bot": false,
            "minimized": null,
            "node": item_id,
            "canEdit": can_edit,
            "canDelete": can_edit,
            "reactions": [],
            "thread": thread,
            "resolved": path.is_some().then_some(resolved),
            "pending": false,
        }));
        if let Some(p) = path {
            let entry = inline_threads.entry(root_id).or_insert_with(|| {
                (
                    p,
                    resolved,
                    left,
                    Vec::new(),
                    at_ms.unwrap_or(0),
                    who.clone(),
                )
            });
            if resolved {
                entry.1 = true;
            }
            entry.3.push(item_id);
        } else if !parent_map.contains_key(&cid) {
            conv_items.push(json!({"kind": "comment", "id": item_id, "atMs": at_ms}));
        } else if let Some(entry) = inline_threads.get_mut(&root_id) {
            entry.3.push(item_id);
        } else {
            conv_items.push(json!({"kind": "comment", "id": item_id, "atMs": at_ms}));
        }
    }
    comments.sort_by_key(|c| c["atMs"].as_u64());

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
    timeline.extend(conv_items);
    for (root_id, (path, resolved, left, cids, at_ms, who)) in inline_threads {
        timeline.push(json!({
            "kind": "review",
            "id": format!("bb_t_{root_id}"),
            "atMs": at_ms,
            "actor": who,
            "bot": false,
            "state": "commented",
            "was": null,
            "said": false,
            "threads": [{
                "id": format!("bb_c_{root_id}"),
                "path": path,
                "resolved": resolved,
                "outdated": false,
                "left": left,
                "comments": cids,
            }],
            "minimized": null,
        }));
    }

    let activities = activity_res
        .ok()
        .and_then(|v| v["values"].as_array().cloned())
        .unwrap_or_default();
    for (idx, act) in activities.iter().enumerate() {
        if let Some(ap) = act.get("approval").and_then(Value::as_object) {
            let at_ms = ap.get("date").and_then(Value::as_str).and_then(iso_ms);
            let who = ap.get("user").and_then(bb_login);
            let eid = format!("bb_ap_{idx}");
            events.push(
                json!({"id": eid, "atMs": at_ms, "kind": "approved", "actor": who, "detail": null}),
            );
            timeline.push(json!({
                "kind": "review", "id": eid, "atMs": at_ms, "actor": who, "bot": false,
                "state": "approved", "was": null, "said": false, "threads": [], "minimized": null
            }));
        } else if let Some(cr) = act.get("changes_requested").and_then(Value::as_object) {
            let at_ms = cr.get("date").and_then(Value::as_str).and_then(iso_ms);
            let who = cr.get("user").and_then(bb_login);
            let eid = format!("bb_cr_{idx}");
            events.push(json!({"id": eid, "atMs": at_ms, "kind": "changes_requested", "actor": who, "detail": null}));
            timeline.push(json!({
                "kind": "review", "id": eid, "atMs": at_ms, "actor": who, "bot": false,
                "state": "changes", "was": null, "said": false, "threads": [], "minimized": null
            }));
        } else if let Some(up) = act.get("update").and_then(Value::as_object) {
            let st = up.get("state").and_then(Value::as_str).unwrap_or("");
            let at_ms = up.get("date").and_then(Value::as_str).and_then(iso_ms);
            let who = up.get("author").and_then(bb_login);
            let eid = format!("bb_up_{idx}");
            match st {
                "MERGED" => {
                    events.push(json!({"id": eid, "atMs": at_ms, "kind": "merged", "actor": who, "detail": null}));
                    timeline.push(json!({"kind": "merged", "id": eid, "atMs": at_ms, "actor": who, "bot": false, "sha": bb["merge_commit"]["hash"], "base": base_branch}));
                }
                "DECLINED" => {
                    events.push(json!({"id": eid, "atMs": at_ms, "kind": "closed", "actor": who, "detail": null}));
                    timeline.push(json!({"kind": "closed", "id": eid, "atMs": at_ms, "actor": who, "bot": false}));
                }
                _ => {}
            }
        }
    }
    events.sort_by_key(|e| std::cmp::Reverse(e["atMs"].as_u64()));
    timeline.sort_by_key(|t| t["atMs"].as_u64());

    let state = bb_view_state(&bb);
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
    let changes_by: Vec<Value> = reviewers
        .iter()
        .filter(|r| r["state"] == "changes")
        .map(|r| r["login"].clone())
        .collect();
    let facts = Facts {
        failed: (checks.complete || failed > 0).then_some(failed),
        running: (checks.complete || running > 0).then_some(running),
        cancelled: None,
        conflicts: false,
        changes: !changes_by.is_empty(),
        behind: false,
    };
    let problem = if bb_state(&bb) == "open" {
        checks.problem.or(checks.error)
    } else {
        checks.error
    };
    let status = status(state, &facts, false);
    let blocked = failed > 0 || !changes_by.is_empty();
    let mine = other.is_none() && !pr.branch.is_empty() && branch == pr.branch;
    if mine && matches!(state, "open" | "draft") {
        super::note_open(&pr.id, &pr.branch, Some(number));
    } else if mine && super::open_pr(&pr.id, &pr.branch) == Some(number) {
        super::note_open(&pr.id, &pr.branch, None);
    }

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
    let view = json!({
        "id": number.to_string(),
        "number": number,
        "title": bb["title"],
        "url": bb["links"]["html"]["href"],
        "ref": format!("{}/{}#{number}", repo.host, repo.path),
        "node": format!("bb_pr_{number}"),
        "viewer": viewer,
        "canEdit": authored,
        "authored": authored,
        "reactions": [],
        "pending": null,
        "autoMerge": null,
        "body": bb["description"].as_str().unwrap_or(""),
        "host": repo.name(),
        "repo": repo.path,
        "state": state,
        "status": status,
        "labels": [],
        "blockers": blocked.then(|| json!({"failedChecks": failed, "changesBy": changes_by, "conflicts": false})),
        "mergeState": (bb_state(&bb) == "open").then_some("clean"),
        "head": head_sha,
        "baseSha": base_sha,
        "branch": branch,
        "base": base_branch,
        "onBranch": mine,
        "openedBy": author,
        "openedAtMs": bb["created_on"].as_str().and_then(iso_ms),
        "links": {
            "author": bb["author"]["links"]["html"]["href"],
            "repo": repo_url,
            "branch": (!branch.is_empty()).then(|| format!("{repo_url}/branch/{}", encode(branch))),
        },
        "checkedAtMs": now_ms(),
        "problem": problem,
        "additions": null,
        "deletions": null,
        "files": null,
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
        (bb_state(&bb) == "open" && checks.complete).then_some(checks.items.as_slice());
    pr.keep_row_value_with_checks_at(
        row_from_bb(&bb, row_checks),
        json!(head_sha),
        mine,
        started_ms,
        checks_started_ms,
    );
    Ok(view)
}
