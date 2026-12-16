//! Bitbucket Cloud PR search, workspace users, PR stack, default branch, and `.gitattributes` [D1030].

use super::bitbucket::{bb_login, bb_review_decision, bb_state, bb_view_state};
use super::bitbucket_auth::{BbAccount, BbAuth, api_json, api_raw, credential, no_bb};
use super::query::{self, RepoFilter, Role, State};
use super::view::{kept_view, parse_gitattributes};
use super::{GH_SECS, Pr, Repo, err};
use crate::adapters::encode;
use serde_json::{Value, json};
use std::io;
use std::path::Path;

const PAGE: usize = 30;

fn search_node(bb: &Value) -> Value {
    let state = match bb_state(bb) {
        "merged" => "MERGED",
        "closed" => "CLOSED",
        _ => "OPEN",
    };
    let author = bb_login(&bb["author"]);
    json!({
        "number": bb["id"],
        "url": bb["links"]["html"]["href"],
        "title": bb["title"],
        "state": state,
        "isDraft": bb["draft"] == true,
        "headRefName": bb["source"]["branch"]["name"],
        "baseRefName": bb["destination"]["branch"]["name"],
        "createdAt": bb["created_on"],
        "updatedAt": bb["updated_on"],
        "mergedAt": (state == "MERGED").then(|| bb["updated_on"].clone()),
        "reviewDecision": bb_review_decision(bb),
        "additions": null,
        "deletions": null,
        "author": {"login": author},
        "commits": {"nodes": []},
        "comments": {"totalCount": bb["comment_count"].as_u64().unwrap_or(0)},
    })
}

fn bb_state_params(state: State) -> &'static str {
    match state {
        State::Open => "state=OPEN",
        State::Merged => "state=MERGED",
        State::Closed => "state=DECLINED&state=SUPERSEDED",
        State::All => "state=OPEN&state=MERGED&state=DECLINED",
    }
}

fn matches_query(
    bb: &Value,
    q: &query::SearchQuery,
    viewer: Option<&str>,
    account_id: Option<&str>,
) -> bool {
    if let Some(d) = q.draft
        && (bb["draft"] == true) != d
    {
        return false;
    }
    if !q.text.is_empty() {
        let needle = q.text.to_ascii_lowercase();
        let hay = format!(
            "{} {} {}",
            bb["title"].as_str().unwrap_or(""),
            bb["source"]["branch"]["name"].as_str().unwrap_or(""),
            bb["id"]
        )
        .to_ascii_lowercase();
        if !needle.split_whitespace().all(|w| hay.contains(w)) {
            return false;
        }
    }
    let is_me = |u: &Value| {
        if let Some(aid) = account_id.filter(|s| !s.is_empty())
            && u["account_id"].as_str() == Some(aid)
        {
            return true;
        }
        viewer.is_some_and(|v| bb_login(u).is_some_and(|l| l.eq_ignore_ascii_case(v)))
    };
    match q.role {
        Role::Authored => is_me(&bb["author"]),
        Role::ReviewRequested | Role::TeamReviewRequested => {
            !is_me(&bb["author"])
                && (bb["reviewers"].as_array().into_iter().flatten().any(is_me)
                    || bb["participants"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .any(|p| p["role"] == "REVIEWER" && is_me(&p["user"])))
        }
        Role::Involves | Role::Any => true,
    }
}

fn build_search_page(nodes: Vec<Value>, page: usize, skip: usize, has_next: bool) -> Value {
    let remaining: Vec<Value> = nodes.into_iter().skip(skip).collect();
    let edges: Vec<Value> = (0..remaining.len())
        .map(|j| json!({"cursor": format!("p{page}:{}", skip + j)}))
        .collect();
    json!({
        "nodes": remaining,
        "edges": edges,
        "pageInfo": {
            "hasNextPage": has_next,
            "endCursor": has_next.then(|| (page + 1).to_string())
        }
    })
}

fn parse_cursor(after: Option<&str>) -> (usize, usize) {
    let Some(s) = after else { return (1, 0) };
    let rest = s.strip_prefix('p').unwrap_or(s);
    if let Some((p, idx)) = rest.split_once(':') {
        let page = p.parse::<usize>().ok().filter(|&n| n >= 1).unwrap_or(1);
        let skip = idx.parse::<usize>().map(|i| i + 1).unwrap_or(0);
        return (page, skip);
    }
    let page = rest.parse::<usize>().ok().filter(|&n| n >= 1).unwrap_or(1);
    (page, 0)
}

/// Repo-scoped Bitbucket PR search for the PR tab / folder project.
pub(super) fn search_repos(
    pr: &Pr,
    repos: &[&Repo],
    queries: &[&str],
    after: Option<&str>,
) -> Result<(Value, Option<String>), String> {
    let host = &repos[0].host;
    let auth = credential(&pr.data, host, pr.pick(repos[0])).ok_or_else(no_bb)?;
    let viewer = auth.viewer().map(String::from);
    let account_id = match &auth {
        BbAuth::Token(a) if !a.account_id.is_empty() => Some(a.account_id.clone()),
        _ => None,
    };
    let (page, skip) = parse_cursor(after);
    let mut data = json!({});
    let mut errors = Vec::new();
    let mut ok_count = 0usize;
    for (i, raw_q) in queries.iter().enumerate() {
        let parsed = query::parse(raw_q);
        let state_p = bb_state_params(parsed.state);
        let mut all_nodes = Vec::new();
        let mut has_next = false;
        let mut q_err = None;
        for r in repos {
            let path = format!(
                "repositories/{}/pullrequests?{state_p}&pagelen={PAGE}&page={page}",
                r.path
            );
            match api_json(&auth, &r.host, "GET", &path, None, GH_SECS) {
                Ok(val) => {
                    if val["next"].is_string() {
                        has_next = true;
                    }
                    for bb in val["values"].as_array().into_iter().flatten() {
                        if matches_query(bb, &parsed, viewer.as_deref(), account_id.as_deref()) {
                            all_nodes.push(search_node(bb));
                        }
                    }
                }
                Err(e) => q_err = Some(e),
            }
        }
        if all_nodes.is_empty()
            && let Some(e) = q_err
        {
            data[format!("e{i}")] = e.clone().into();
            errors.push(e);
        } else {
            ok_count += 1;
            data[format!("l{i}")] = build_search_page(all_nodes, page, skip, has_next);
        }
    }
    if ok_count == 0 && !queries.is_empty() {
        return Err(errors.join("\n"));
    }
    Ok((data, (!errors.is_empty()).then(|| errors.join("\n"))))
}

/// Account-wide Bitbucket `@` inbox search via `/2.0/pullrequests/{selected_user}`.
pub(super) fn search_account(
    auth: &BbAuth,
    account: Option<&BbAccount>,
    host: &str,
    queries: &[&str],
    after: Option<&str>,
) -> Result<(Value, Option<String>), String> {
    let selected = account
        .map(|a| {
            if !a.account_id.is_empty() {
                a.account_id.as_str()
            } else if !a.uuid.is_empty() {
                a.uuid.as_str()
            } else {
                a.login.as_str()
            }
        })
        .or_else(|| auth.viewer())
        .unwrap_or("");
    let viewer = account.map(|a| a.login.as_str()).or_else(|| auth.viewer());
    let account_id = account
        .map(|a| a.account_id.as_str())
        .filter(|s| !s.is_empty());
    let (page, skip) = parse_cursor(after);
    let mut data = json!({});
    let mut errors = Vec::new();
    let mut ok_count = 0usize;
    for (i, raw_q) in queries.iter().enumerate() {
        let parsed = query::parse(raw_q);
        match query::repo_filters_for_host(&parsed.repos, host) {
            RepoFilter::NoneMatch => {
                ok_count += 1;
                data[format!("l{i}")] = build_search_page(Vec::new(), page, 0, false);
                continue;
            }
            RepoFilter::Only(paths) => {
                let state_p = bb_state_params(parsed.state);
                let mut nodes = Vec::new();
                let mut has_next = false;
                for p in &paths {
                    let ep = format!(
                        "repositories/{p}/pullrequests?{state_p}&pagelen={PAGE}&page={page}"
                    );
                    if let Ok(val) = api_json(auth, host, "GET", &ep, None, GH_SECS) {
                        if val["next"].is_string() {
                            has_next = true;
                        }
                        for bb in val["values"].as_array().into_iter().flatten() {
                            if matches_query(bb, &parsed, viewer, account_id) {
                                nodes.push(search_node(bb));
                            }
                        }
                    }
                }
                ok_count += 1;
                data[format!("l{i}")] = build_search_page(nodes, page, skip, has_next);
                continue;
            }
            RepoFilter::All => {}
        }
        if selected.is_empty() {
            ok_count += 1;
            data[format!("l{i}")] = build_search_page(Vec::new(), page, 0, false);
            continue;
        }
        let state_p = bb_state_params(parsed.state);
        let ep = format!(
            "pullrequests/{}?{state_p}&pagelen={PAGE}&page={page}",
            encode(selected)
        );
        match api_json(auth, host, "GET", &ep, None, GH_SECS) {
            Ok(val) => {
                ok_count += 1;
                let has_next = val["next"].is_string();
                let nodes: Vec<Value> = val["values"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|bb| matches_query(bb, &parsed, viewer, account_id))
                    .map(search_node)
                    .collect();
                data[format!("l{i}")] = build_search_page(nodes, page, skip, has_next);
            }
            Err(e) => {
                data[format!("e{i}")] = e.clone().into();
                errors.push(e);
            }
        }
    }
    if ok_count == 0 && !queries.is_empty() {
        return Err(errors.join("\n"));
    }
    Ok((data, (!errors.is_empty()).then(|| errors.join("\n"))))
}

pub(super) fn learn(data: &Path, repo: &Repo, pick: Option<&str>) -> String {
    let Some(auth) = credential(data, &repo.host, pick) else {
        return String::new();
    };
    let path = format!("repositories/{}", repo.path);
    api_json(&auth, &repo.host, "GET", &path, None, GH_SECS)
        .ok()
        .and_then(|v| v["mainbranch"]["name"].as_str().map(String::from))
        .filter(|s| !s.is_empty() && !s.starts_with('-'))
        .unwrap_or_default()
}

pub(super) fn users(pr: &Pr, repo: &Repo, text: &str) -> io::Result<Value> {
    let auth =
        credential(&pr.data, &repo.host, pr.pick(repo)).ok_or_else(|| io::Error::other(no_bb()))?;
    let ws = repo.path.split('/').next().unwrap_or("");
    let ep = format!("workspaces/{ws}/members?pagelen=50");
    let val = api_json(&auth, &repo.host, "GET", &ep, None, GH_SECS).map_err(io::Error::other)?;
    let needle = text.to_ascii_lowercase();
    let list: Vec<Value> = val["values"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| {
            let u = &m["user"];
            let login = bb_login(u)?;
            let name = u["display_name"].as_str().unwrap_or("");
            if !needle.is_empty()
                && !login.to_ascii_lowercase().contains(&needle)
                && !name.to_ascii_lowercase().contains(&needle)
            {
                return None;
            }
            Some(json!({"login": login, "name": name}))
        })
        .collect();
    Ok(json!(list))
}

pub(super) fn stack(pr: &Pr, repo: &Repo, at: &str, number: u64) -> io::Result<Value> {
    let auth =
        credential(&pr.data, &repo.host, pr.pick(repo)).ok_or_else(|| io::Error::other(no_bb()))?;
    let cached = [Some(at), None].into_iter().find_map(|other| {
        if other.is_none()
            && !pr
                .repo
                .as_ref()
                .is_some_and(|r| r.key().eq_ignore_ascii_case(at))
        {
            return None;
        }
        let k = kept_view(&pr.dir, other, number);
        Some((
            k["branch"].as_str().filter(|s| !s.is_empty())?.to_string(),
            k["base"].as_str().filter(|s| !s.is_empty())?.to_string(),
        ))
    });
    let (head, base) = match cached {
        Some(pair) => pair,
        None => {
            let ep = format!("repositories/{}/pullrequests/{number}", repo.path);
            let bb =
                api_json(&auth, &repo.host, "GET", &ep, None, GH_SECS).map_err(io::Error::other)?;
            (
                bb["source"]["branch"]["name"]
                    .as_str()
                    .unwrap_or("")
                    .to_string(),
                bb["destination"]["branch"]["name"]
                    .as_str()
                    .unwrap_or("")
                    .to_string(),
            )
        }
    };
    let ep = format!(
        "repositories/{}/pullrequests?state=OPEN&pagelen=50",
        repo.path
    );
    let list = api_json(&auth, &repo.host, "GET", &ep, None, GH_SECS).map_err(io::Error::other)?;
    let shape = |p: &Value| {
        json!({
            "ref": format!("{at}#{}", p["id"]),
            "number": p["id"],
            "title": p["title"],
            "url": p["links"]["html"]["href"],
            "state": bb_view_state(p),
            "head": p["source"]["branch"]["name"],
            "base": p["destination"]["branch"]["name"],
        })
    };
    let vals = list["values"].as_array().cloned().unwrap_or_default();
    let below: Vec<Value> = vals
        .iter()
        .filter(|p| p["source"]["branch"]["name"].as_str() == Some(base.as_str()))
        .map(shape)
        .collect();
    let above: Vec<Value> = vals
        .iter()
        .filter(|p| p["destination"]["branch"]["name"].as_str() == Some(head.as_str()))
        .map(shape)
        .collect();
    Ok(json!({"below": below, "above": above}))
}

pub(super) fn generated(pr: &Pr, repo: &Repo, number: u64) -> io::Result<Value> {
    let auth =
        credential(&pr.data, &repo.host, pr.pick(repo)).ok_or_else(|| io::Error::other(no_bb()))?;
    let ep = format!("repositories/{}/pullrequests/{number}", repo.path);
    let bb = api_json(&auth, &repo.host, "GET", &ep, None, GH_SECS).map_err(io::Error::other)?;
    let Some(head) = bb["source"]["commit"]["hash"].as_str() else {
        return Ok(json!([]));
    };
    let file_ep = format!("repositories/{}/src/{head}/.gitattributes", repo.path);
    let (status, text) = api_raw(&auth, &repo.host, &file_ep, GH_SECS).map_err(io::Error::other)?;
    if status == 404 {
        return Ok(json!([]));
    }
    if !(200..300).contains(&status) {
        return err(format!(
            "Bitbucket ({status}): couldn't read .gitattributes"
        ));
    }
    Ok(json!(parse_gitattributes(&text)))
}
