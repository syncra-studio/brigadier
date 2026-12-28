//! Bitbucket Cloud PR creation and write mutations via REST API 2.0 [D1030].

use super::bitbucket::bb_login;
use super::bitbucket_auth::{BbAuth, api_json, credential, no_bb};
use super::create::Create;
use super::write::Verdict;
use super::{GH_SECS, Pr, Repo, err};
use brigadier_frames::system::encode;
use serde_json::{Value, json};
use std::io;

fn auth_for(pr: &Pr, repo: &Repo) -> io::Result<BbAuth> {
    credential(&pr.data, &repo.host, pr.pick(repo)).ok_or_else(|| io::Error::other(no_bb()))
}

fn parse_comment_id(id: &str) -> io::Result<u64> {
    id.strip_prefix("bb_c_")
        .unwrap_or(id)
        .parse::<u64>()
        .map_err(|_| io::Error::other(format!("{id} isn't a Bitbucket comment id.")))
}

pub(super) fn create(
    pr: &Pr,
    repo: &Repo,
    c: &Create,
    head: &str,
    base: &str,
    committed: bool,
    pushed: bool,
) -> io::Result<Value> {
    let auth = auth_for(pr, repo)?;
    let mut payload = json!({
        "title": c.title,
        "description": c.body,
        "source": {"branch": {"name": head}},
        "draft": c.draft,
    });
    if !base.is_empty() {
        payload["destination"] = json!({"branch": {"name": base}});
    }
    let ep = format!("repositories/{}/pullrequests", repo.path);
    let body = payload.to_string();
    let at = repo.key();
    match api_json(&auth, &repo.host, "POST", &ep, Some(&body), GH_SECS) {
        Ok(created) => {
            let number = created["id"].as_u64();
            let url = created["links"]["html"]["href"]
                .as_str()
                .map(String::from)
                .unwrap_or_else(|| format!("{}/pull-requests/{}", repo.url(), number.unwrap_or(0)));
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
            if lc.contains("already") || lc.contains("existing") || lc.contains("duplicate") {
                let q = format!("source.branch.name=\"{}\"", head.replace('"', "\\\""));
                let find_ep = format!(
                    "repositories/{}/pullrequests?q={}&state=OPEN&pagelen=5",
                    repo.path,
                    encode(&q)
                );
                if let Ok(found) = api_json(&auth, &repo.host, "GET", &find_ep, None, GH_SECS)
                    && let Some(first) = found["values"].as_array().and_then(|a| a.first())
                {
                    let number = first["id"].as_u64();
                    let url = first["links"]["html"]["href"]
                        .as_str()
                        .map(String::from)
                        .unwrap_or_else(|| {
                            format!("{}/pull-requests/{}", repo.url(), number.unwrap_or(0))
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

pub(super) fn comment(pr: &Pr, repo: &Repo, number: u64, body: &str) -> io::Result<()> {
    let auth = auth_for(pr, repo)?;
    let ep = format!("repositories/{}/pullrequests/{number}/comments", repo.path);
    let payload = json!({"content": {"raw": body}}).to_string();
    api_json(&auth, &repo.host, "POST", &ep, Some(&payload), GH_SECS)
        .map(drop)
        .map_err(io::Error::other)
}

pub(super) fn comment_edit(
    pr: &Pr,
    repo: &Repo,
    number: u64,
    id: &str,
    body: &str,
) -> io::Result<()> {
    let auth = auth_for(pr, repo)?;
    let cid = parse_comment_id(id)?;
    let ep = format!(
        "repositories/{}/pullrequests/{number}/comments/{cid}",
        repo.path
    );
    let payload = json!({"content": {"raw": body}}).to_string();
    api_json(&auth, &repo.host, "PUT", &ep, Some(&payload), GH_SECS)
        .map(drop)
        .map_err(io::Error::other)
}

pub(super) fn comment_delete(pr: &Pr, repo: &Repo, number: u64, id: &str) -> io::Result<()> {
    let auth = auth_for(pr, repo)?;
    let cid = parse_comment_id(id)?;
    let ep = format!(
        "repositories/{}/pullrequests/{number}/comments/{cid}",
        repo.path
    );
    api_json(&auth, &repo.host, "DELETE", &ep, None, GH_SECS)
        .map(drop)
        .map_err(io::Error::other)
}

pub(super) fn react() -> io::Result<()> {
    err("Bitbucket Cloud doesn't support comment reactions via its API.")
}

pub(super) fn edit(
    pr: &Pr,
    repo: &Repo,
    number: u64,
    title: Option<&str>,
    body: Option<&str>,
) -> io::Result<()> {
    let auth = auth_for(pr, repo)?;
    let ep = format!("repositories/{}/pullrequests/{number}", repo.path);
    let current =
        api_json(&auth, &repo.host, "GET", &ep, None, GH_SECS).map_err(io::Error::other)?;
    let next_title = title.unwrap_or_else(|| current["title"].as_str().unwrap_or(""));
    let mut payload = json!({"title": next_title});
    if let Some(b) = body {
        payload["description"] = json!(b);
    }
    api_json(
        &auth,
        &repo.host,
        "PUT",
        &ep,
        Some(&payload.to_string()),
        GH_SECS,
    )
    .map(drop)
    .map_err(io::Error::other)
}

pub(super) fn reply(pr: &Pr, repo: &Repo, number: u64, thread: &str, body: &str) -> io::Result<()> {
    let auth = auth_for(pr, repo)?;
    let pid = parse_comment_id(thread)?;
    let ep = format!("repositories/{}/pullrequests/{number}/comments", repo.path);
    let payload = json!({"content": {"raw": body}, "parent": {"id": pid}}).to_string();
    api_json(&auth, &repo.host, "POST", &ep, Some(&payload), GH_SECS)
        .map(drop)
        .map_err(io::Error::other)
}

pub(super) fn resolve(
    pr: &Pr,
    repo: &Repo,
    number: u64,
    thread: &str,
    resolved: bool,
) -> io::Result<()> {
    let auth = auth_for(pr, repo)?;
    let cid = parse_comment_id(thread)?;
    let ep = format!(
        "repositories/{}/pullrequests/{number}/comments/{cid}/resolve",
        repo.path
    );
    let method = if resolved { "POST" } else { "DELETE" };
    api_json(&auth, &repo.host, method, &ep, None, GH_SECS)
        .map(drop)
        .map_err(io::Error::other)
}

pub(super) fn viewed() -> io::Result<()> {
    Ok(())
}

pub(super) fn pending(
    pr: &Pr,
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
    let auth = auth_for(pr, repo)?;
    let ep = format!("repositories/{}/pullrequests/{number}/comments", repo.path);
    let inline = if side == "LEFT" {
        json!({"path": path, "from": line})
    } else {
        json!({"path": path, "to": line})
    };
    let payload = json!({"content": {"raw": body}, "inline": inline}).to_string();
    api_json(&auth, &repo.host, "POST", &ep, Some(&payload), GH_SECS)
        .map(drop)
        .map_err(io::Error::other)
}

pub(super) fn review(
    pr: &Pr,
    repo: &Repo,
    number: u64,
    verdict: Verdict,
    body: &str,
) -> io::Result<()> {
    let auth = auth_for(pr, repo)?;
    let base_ep = format!("repositories/{}/pullrequests/{number}", repo.path);
    match verdict {
        Verdict::Approve => {
            api_json(
                &auth,
                &repo.host,
                "POST",
                &format!("{base_ep}/approve"),
                None,
                GH_SECS,
            )
            .map_err(io::Error::other)?;
            if !body.trim().is_empty() {
                comment(pr, repo, number, body)?;
            }
            Ok(())
        }
        Verdict::Changes => {
            api_json(
                &auth,
                &repo.host,
                "POST",
                &format!("{base_ep}/request-changes"),
                None,
                GH_SECS,
            )
            .map_err(io::Error::other)?;
            if !body.trim().is_empty() {
                comment(pr, repo, number, body)?;
            }
            Ok(())
        }
        Verdict::Comment => comment(pr, repo, number, body),
    }
}

pub(super) fn review_discard() -> io::Result<()> {
    err("Bitbucket Cloud posts review comments immediately; there is no pending review to discard.")
}

pub(super) fn reviewers(
    pr: &Pr,
    repo: &Repo,
    number: u64,
    add: bool,
    who: &[&str],
) -> io::Result<()> {
    let auth = auth_for(pr, repo)?;
    let ep = format!("repositories/{}/pullrequests/{number}", repo.path);
    let current =
        api_json(&auth, &repo.host, "GET", &ep, None, GH_SECS).map_err(io::Error::other)?;
    let mut revs: Vec<Value> = current["reviewers"].as_array().cloned().unwrap_or_default();
    if add {
        let ws = repo.path.split('/').next().unwrap_or("");
        let members = api_json(
            &auth,
            &repo.host,
            "GET",
            &format!("workspaces/{ws}/members?pagelen=100"),
            None,
            GH_SECS,
        )
        .map_err(io::Error::other)?;
        for name in who {
            let found = members["values"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|m| &m["user"])
                .find(|u| {
                    bb_login(u).is_some_and(|l| l.eq_ignore_ascii_case(name))
                        || u["account_id"].as_str() == Some(*name)
                        || u["uuid"].as_str() == Some(*name)
                });
            let Some(user) = found else {
                return err(format!(
                    "Couldn't find Bitbucket workspace member '{name}'."
                ));
            };
            let uuid = user["uuid"].as_str().unwrap_or("");
            if !uuid.is_empty() && revs.iter().all(|r| r["uuid"].as_str() != Some(uuid)) {
                revs.push(json!({"uuid": uuid}));
            }
        }
    } else {
        revs.retain(|r| {
            let login_match =
                bb_login(r).is_some_and(|l| who.iter().any(|w| w.eq_ignore_ascii_case(&l)));
            let id_match = who
                .iter()
                .any(|w| r["account_id"].as_str() == Some(*w) || r["uuid"].as_str() == Some(*w));
            !login_match && !id_match
        });
    }
    let payload = json!({
        "title": current["title"].as_str().unwrap_or(""),
        "reviewers": revs,
    })
    .to_string();
    api_json(&auth, &repo.host, "PUT", &ep, Some(&payload), GH_SECS)
        .map(drop)
        .map_err(io::Error::other)
}

pub(super) fn merge(pr: &Pr, repo: &Repo, number: u64, method: &str) -> io::Result<()> {
    let strategy = match method {
        "squash" => "squash",
        "merge" => "merge_commit",
        "rebase" => "fast_forward",
        _ => return err(format!("{method} isn't a merge method.")),
    };
    let auth = auth_for(pr, repo)?;
    let ep = format!("repositories/{}/pullrequests/{number}/merge", repo.path);
    let payload = json!({"merge_strategy": strategy}).to_string();
    api_json(&auth, &repo.host, "POST", &ep, Some(&payload), GH_SECS)
        .map(drop)
        .map_err(io::Error::other)
}

pub(super) fn update_branch() -> io::Result<()> {
    err("Bitbucket can't update a pull request's branch from here. Merge its base into it instead.")
}

pub(super) fn automerge() -> io::Result<()> {
    err("Bitbucket Cloud doesn't support auto-merge via its API.")
}

pub(super) fn state(pr: &Pr, repo: &Repo, number: u64, to: &str) -> io::Result<()> {
    let auth = auth_for(pr, repo)?;
    let ep = format!("repositories/{}/pullrequests/{number}", repo.path);
    match to {
        "close" => api_json(
            &auth,
            &repo.host,
            "POST",
            &format!("{ep}/decline"),
            None,
            GH_SECS,
        )
        .map(drop)
        .map_err(io::Error::other),
        "reopen" => err("Bitbucket Cloud doesn't allow reopening a declined pull request."),
        "draft" | "ready" => {
            let current =
                api_json(&auth, &repo.host, "GET", &ep, None, GH_SECS).map_err(io::Error::other)?;
            let payload = json!({
                "title": current["title"].as_str().unwrap_or(""),
                "draft": to == "draft",
            })
            .to_string();
            api_json(&auth, &repo.host, "PUT", &ep, Some(&payload), GH_SECS)
                .map(drop)
                .map_err(io::Error::other)
        }
        _ => err(format!("{to} isn't a PR state.")),
    }
}
