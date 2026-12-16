//! GitLab (`glab`) MR creation and write mutations via REST v4 [D1030].

use super::create::Create;
use super::gitlab::{glab_json, viewer};
use super::write::Verdict;
use super::{GH_SECS, Repo, err};
use crate::adapters::encode;
use serde_json::{Value, json};
use std::io;

fn gh_to_gl_reaction(content: &str) -> io::Result<&'static str> {
    match content.to_ascii_uppercase().as_str() {
        "THUMBS_UP" => Ok("thumbsup"),
        "THUMBS_DOWN" => Ok("thumbsdown"),
        "LAUGH" => Ok("laughing"),
        "HOORAY" => Ok("tada"),
        "CONFUSED" => Ok("confused"),
        "HEART" => Ok("heart"),
        "ROCKET" => Ok("rocket"),
        "EYES" => Ok("eyes"),
        other => err(format!("{other} isn't a reaction GitLab has.")),
    }
}

fn parse_note_id(id: &str) -> io::Result<u64> {
    id.strip_prefix("gl_n_")
        .unwrap_or(id)
        .parse::<u64>()
        .map_err(|_| io::Error::other(format!("{id} isn't a GitLab note id.")))
}

fn strip_disc_prefix(thread: &str) -> &str {
    thread.strip_prefix("gl_disc_").unwrap_or(thread)
}

pub(super) fn create(
    repo: &Repo,
    c: &Create,
    head: &str,
    base: &str,
    committed: bool,
    pushed: bool,
) -> io::Result<Value> {
    let enc = encode(&repo.path);
    let title = if c.draft && !c.title.starts_with("Draft:") && !c.title.starts_with("WIP:") {
        format!("Draft: {}", c.title)
    } else {
        c.title.to_string()
    };
    let mut payload = json!({
        "source_branch": head,
        "title": title,
        "description": c.body,
    });
    if !base.is_empty() {
        payload["target_branch"] = json!(base);
    }
    let ep = format!("projects/{enc}/merge_requests");
    let body = payload.to_string();
    let at = repo.key();
    match glab_json(&repo.host, "POST", &ep, Some(&body), GH_SECS) {
        Ok(created) => {
            let number = created["iid"].as_u64();
            let url = created["web_url"]
                .as_str()
                .map(String::from)
                .unwrap_or_else(|| {
                    format!("{}/-/merge_requests/{}", repo.url(), number.unwrap_or(0))
                });
            Ok(json!({
                "url": url,
                "number": number,
                "ref": number.map(|n| format!("{at}#{n}")),
                "existing": false,
                "committed": committed,
                "pushed": pushed,
            }))
        }
        Err(why) => {
            let lc = why.to_ascii_lowercase();
            if lc.contains("already exists") || lc.contains("409") {
                let find_ep = format!(
                    "projects/{enc}/merge_requests?state=opened&source_branch={}&per_page=5",
                    encode(head)
                );
                if let Ok(found) = glab_json(&repo.host, "GET", &find_ep, None, GH_SECS)
                    && let Some(first) = found.as_array().and_then(|a| a.first())
                {
                    let number = first["iid"].as_u64();
                    let url = first["web_url"]
                        .as_str()
                        .map(String::from)
                        .unwrap_or_else(|| {
                            format!("{}/-/merge_requests/{}", repo.url(), number.unwrap_or(0))
                        });
                    return Ok(json!({
                        "url": url,
                        "number": number,
                        "ref": number.map(|n| format!("{at}#{n}")),
                        "existing": true,
                        "committed": committed,
                        "pushed": pushed,
                    }));
                }
            }
            err(why)
        }
    }
}

pub(super) fn comment(repo: &Repo, number: u64, body: &str) -> io::Result<()> {
    let ep = format!(
        "projects/{}/merge_requests/{number}/notes",
        encode(&repo.path)
    );
    let payload = json!({"body": body}).to_string();
    glab_json(&repo.host, "POST", &ep, Some(&payload), GH_SECS)
        .map(drop)
        .map_err(io::Error::other)
}

pub(super) fn comment_edit(repo: &Repo, number: u64, id: &str, body: &str) -> io::Result<()> {
    let nid = parse_note_id(id)?;
    let ep = format!(
        "projects/{}/merge_requests/{number}/notes/{nid}",
        encode(&repo.path)
    );
    let payload = json!({"body": body}).to_string();
    glab_json(&repo.host, "PUT", &ep, Some(&payload), GH_SECS)
        .map(drop)
        .map_err(io::Error::other)
}

pub(super) fn comment_delete(repo: &Repo, number: u64, id: &str) -> io::Result<()> {
    let nid = parse_note_id(id)?;
    let ep = format!(
        "projects/{}/merge_requests/{number}/notes/{nid}",
        encode(&repo.path)
    );
    glab_json(&repo.host, "DELETE", &ep, None, GH_SECS)
        .map(drop)
        .map_err(io::Error::other)
}

pub(super) fn react(
    repo: &Repo,
    number: u64,
    subject: &str,
    content: &str,
    on: bool,
) -> io::Result<()> {
    let emoji = gh_to_gl_reaction(content)?;
    let enc = encode(&repo.path);
    let base = if let Some(nid_str) = subject.strip_prefix("gl_n_") {
        let nid: u64 = nid_str
            .parse()
            .map_err(|_| io::Error::other(format!("{subject} isn't a GitLab note id.")))?;
        format!("projects/{enc}/merge_requests/{number}/notes/{nid}/award_emoji")
    } else {
        format!("projects/{enc}/merge_requests/{number}/award_emoji")
    };
    if on {
        let payload = json!({"name": emoji}).to_string();
        glab_json(&repo.host, "POST", &base, Some(&payload), GH_SECS)
            .map(drop)
            .map_err(io::Error::other)
    } else {
        let me = viewer(&repo.host).unwrap_or_default();
        let list = glab_json(
            &repo.host,
            "GET",
            &format!("{base}?per_page=100"),
            None,
            GH_SECS,
        )
        .map_err(io::Error::other)?;
        let award_id = list
            .as_array()
            .into_iter()
            .flatten()
            .find(|a| {
                a["name"].as_str() == Some(emoji)
                    && (me.is_empty()
                        || a["user"]["username"]
                            .as_str()
                            .is_some_and(|u| u.eq_ignore_ascii_case(&me)))
            })
            .and_then(|a| a["id"].as_u64());
        let Some(aid) = award_id else {
            return Ok(());
        };
        glab_json(
            &repo.host,
            "DELETE",
            &format!("{base}/{aid}"),
            None,
            GH_SECS,
        )
        .map(drop)
        .map_err(io::Error::other)
    }
}

pub(super) fn edit(
    repo: &Repo,
    number: u64,
    title: Option<&str>,
    body: Option<&str>,
) -> io::Result<()> {
    let mut payload = json!({});
    if let Some(t) = title {
        payload["title"] = json!(t);
    }
    if let Some(b) = body {
        payload["description"] = json!(b);
    }
    if payload.as_object().is_none_or(|o| o.is_empty()) {
        return err("Nothing to change.");
    }
    let ep = format!("projects/{}/merge_requests/{number}", encode(&repo.path));
    glab_json(&repo.host, "PUT", &ep, Some(&payload.to_string()), GH_SECS)
        .map(drop)
        .map_err(io::Error::other)
}

pub(super) fn reply(repo: &Repo, number: u64, thread: &str, body: &str) -> io::Result<()> {
    let disc = strip_disc_prefix(thread);
    let ep = format!(
        "projects/{}/merge_requests/{number}/discussions/{}/notes",
        encode(&repo.path),
        encode(disc)
    );
    let payload = json!({"body": body}).to_string();
    glab_json(&repo.host, "POST", &ep, Some(&payload), GH_SECS)
        .map(drop)
        .map_err(io::Error::other)
}

pub(super) fn resolve(repo: &Repo, number: u64, thread: &str, resolved: bool) -> io::Result<()> {
    let disc = strip_disc_prefix(thread);
    let ep = format!(
        "projects/{}/merge_requests/{number}/discussions/{}",
        encode(&repo.path),
        encode(disc)
    );
    let payload = json!({"resolved": resolved}).to_string();
    glab_json(&repo.host, "PUT", &ep, Some(&payload), GH_SECS)
        .map(drop)
        .map_err(io::Error::other)
}

pub(super) fn viewed() -> io::Result<()> {
    Ok(())
}

pub(super) fn pending(
    repo: &Repo,
    number: u64,
    path: &str,
    (line, _start): (u64, Option<u64>),
    side: &str,
    body: &str,
) -> io::Result<()> {
    let side = side.to_ascii_uppercase();
    if !matches!(side.as_str(), "LEFT" | "RIGHT") {
        return err("A side is LEFT or RIGHT.");
    }
    let enc = encode(&repo.path);
    let mr_ep = format!("projects/{enc}/merge_requests/{number}");
    let mr = glab_json(&repo.host, "GET", &mr_ep, None, GH_SECS).map_err(io::Error::other)?;
    let refs = &mr["diff_refs"];
    let mut pos = json!({
        "position_type": "text",
        "base_sha": refs["base_sha"],
        "start_sha": refs["start_sha"],
        "head_sha": refs["head_sha"],
        "old_path": path,
        "new_path": path,
    });
    if side == "LEFT" {
        pos["old_line"] = json!(line);
    } else {
        pos["new_line"] = json!(line);
    }
    let ep = format!("{mr_ep}/discussions");
    let payload = json!({"body": body, "position": pos}).to_string();
    glab_json(&repo.host, "POST", &ep, Some(&payload), GH_SECS)
        .map(drop)
        .map_err(io::Error::other)
}

pub(super) fn review(repo: &Repo, number: u64, verdict: Verdict, body: &str) -> io::Result<()> {
    let enc = encode(&repo.path);
    match verdict {
        Verdict::Approve => {
            let ep = format!("projects/{enc}/merge_requests/{number}/approve");
            glab_json(&repo.host, "POST", &ep, None, GH_SECS).map_err(io::Error::other)?;
            if !body.trim().is_empty() {
                comment(repo, number, body)?;
            }
            Ok(())
        }
        Verdict::Changes => {
            let ep = format!("projects/{enc}/merge_requests/{number}/unapprove");
            let _ = glab_json(&repo.host, "POST", &ep, None, GH_SECS);
            if !body.trim().is_empty() {
                comment(repo, number, body)?;
            }
            Ok(())
        }
        Verdict::Comment => comment(repo, number, body),
    }
}

pub(super) fn review_discard() -> io::Result<()> {
    err("GitLab posts review comments immediately; there is no pending review to discard.")
}

pub(super) fn reviewers(repo: &Repo, number: u64, add: bool, who: &[&str]) -> io::Result<()> {
    let enc = encode(&repo.path);
    let ep = format!("projects/{enc}/merge_requests/{number}");
    let mr = glab_json(&repo.host, "GET", &ep, None, GH_SECS).map_err(io::Error::other)?;
    let mut ids: Vec<u64> = mr["reviewers"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|u| u["id"].as_u64())
        .collect();
    for name in who {
        let lookup = format!("users?username={}", encode(name));
        let found =
            glab_json(&repo.host, "GET", &lookup, None, GH_SECS).map_err(io::Error::other)?;
        let Some(uid) = found
            .as_array()
            .and_then(|a| a.first())
            .and_then(|u| u["id"].as_u64())
        else {
            return err(format!("Couldn't find GitLab user '{name}'."));
        };
        if add {
            if !ids.contains(&uid) {
                ids.push(uid);
            }
        } else {
            ids.retain(|&x| x != uid);
        }
    }
    let payload = json!({"reviewer_ids": ids}).to_string();
    glab_json(&repo.host, "PUT", &ep, Some(&payload), GH_SECS)
        .map(drop)
        .map_err(io::Error::other)
}

pub(super) fn merge(repo: &Repo, number: u64, method: &str, head: &str) -> io::Result<()> {
    if !matches!(method, "squash" | "merge" | "rebase") {
        return err(format!("{method} isn't a merge method."));
    }
    let ep = format!(
        "projects/{}/merge_requests/{number}/merge",
        encode(&repo.path)
    );
    let mut payload = json!({"squash": method == "squash"});
    if head.len() >= 7 && head.chars().all(|c| c.is_ascii_hexdigit()) {
        payload["sha"] = json!(head);
    }
    glab_json(&repo.host, "PUT", &ep, Some(&payload.to_string()), GH_SECS)
        .map(drop)
        .map_err(io::Error::other)
}

pub(super) fn update_branch(repo: &Repo, number: u64, head: Option<&str>) -> io::Result<()> {
    let ep = format!("projects/{}/merge_requests/{number}", encode(&repo.path));
    // A rebase takes no expected head of its own.
    if let Some(head) = head {
        let mr = glab_json(&repo.host, "GET", &ep, None, GH_SECS).map_err(io::Error::other)?;
        if mr["sha"] != head {
            return err("The branch has new commits. Look at them, then update it again.");
        }
    }
    glab_json(&repo.host, "PUT", &format!("{ep}/rebase"), None, GH_SECS)
        .map(drop)
        .map_err(io::Error::other)
}

pub(super) fn automerge(repo: &Repo, number: u64, method: Option<&str>) -> io::Result<()> {
    let enc = encode(&repo.path);
    match method {
        Some(m) => {
            if !matches!(m, "squash" | "merge" | "rebase") {
                return err(format!("{m} isn't a merge method."));
            }
            let ep = format!("projects/{enc}/merge_requests/{number}/merge");
            let payload = json!({
                "merge_when_pipeline_succeeds": true,
                "squash": m == "squash",
            })
            .to_string();
            glab_json(&repo.host, "PUT", &ep, Some(&payload), GH_SECS)
                .map(drop)
                .map_err(io::Error::other)
        }
        None => {
            let ep = format!(
                "projects/{enc}/merge_requests/{number}/cancel_merge_when_pipeline_succeeds"
            );
            glab_json(&repo.host, "POST", &ep, None, GH_SECS)
                .map(drop)
                .map_err(io::Error::other)
        }
    }
}

pub(super) fn state(repo: &Repo, number: u64, to: &str) -> io::Result<()> {
    let ep = format!("projects/{}/merge_requests/{number}", encode(&repo.path));
    match to {
        "close" | "reopen" => {
            let payload = json!({"state_event": to}).to_string();
            glab_json(&repo.host, "PUT", &ep, Some(&payload), GH_SECS)
                .map(drop)
                .map_err(io::Error::other)
        }
        "draft" | "ready" => {
            let mr = glab_json(&repo.host, "GET", &ep, None, GH_SECS).map_err(io::Error::other)?;
            let cur = mr["title"].as_str().unwrap_or("");
            let next = if to == "draft" {
                if cur.starts_with("Draft:") || cur.starts_with("WIP:") {
                    cur.to_string()
                } else {
                    format!("Draft: {cur}")
                }
            } else {
                cur.trim_start_matches("Draft:")
                    .trim_start_matches("WIP:")
                    .trim_start()
                    .to_string()
            };
            let payload = json!({"title": next}).to_string();
            glab_json(&repo.host, "PUT", &ep, Some(&payload), GH_SECS)
                .map(drop)
                .map_err(io::Error::other)
        }
        _ => err(format!("{to} isn't an MR state.")),
    }
}
