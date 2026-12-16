//! GitLab (`glab`) MR search, project users, MR stack, default branch, and `.gitattributes` [D1030].

use super::gitlab::{
    gl_draft, gl_merge_state, gl_state, gl_view_state, glab_api, glab_json, viewer,
};
use super::query::{self, RepoFilter, Role, State};
use super::view::{kept_view, parse_gitattributes};
use super::{GH_SECS, Pr, Repo, err};
use crate::adapters::encode;
use serde_json::{Value, json};
use std::io;
use std::thread;

const PAGE: usize = 30;

fn search_node(mr: &Value) -> Value {
    let state = match gl_state(mr) {
        "merged" => "MERGED",
        "closed" => "CLOSED",
        _ => "OPEN",
    };
    let rollup = mr["head_pipeline"]["status"].as_str().map(|s| match s {
        "success" => "SUCCESS",
        "failed" | "canceled" => "FAILURE",
        "running" | "pending" | "created" => "PENDING",
        _ => "PENDING",
    });
    let merge_state = gl_merge_state(mr);
    json!({
        "number": mr["iid"],
        "url": mr["web_url"],
        "title": mr["title"],
        "state": state,
        "isDraft": gl_draft(mr),
        "headRefName": mr["source_branch"],
        "baseRefName": mr["target_branch"],
        "createdAt": mr["created_at"],
        "updatedAt": mr["updated_at"],
        "mergedAt": mr["merged_at"],
        "mergeable": match merge_state {
            Some("dirty") => Some("CONFLICTING"),
            Some("unknown") | None => None,
            Some(_) => Some("MERGEABLE"),
        },
        "mergeStateStatus": merge_state,
        "additions": null,
        "deletions": null,
        "author": {"login": mr["author"]["username"]},
        "commits": {"nodes": rollup.map(|st| json!([{"commit": {"statusCheckRollup": {"state": st}}}])).unwrap_or_else(|| json!([]))},
        "comments": {"totalCount": mr["user_notes_count"].as_u64().unwrap_or(0)},
    })
}

fn build_gl_query_params(q: &query::SearchQuery, login: Option<&str>, page: usize) -> String {
    let mut parts = vec![format!("per_page={PAGE}"), format!("page={page}")];
    let state = match q.state {
        State::Open => "opened",
        State::Merged => "merged",
        State::Closed => "closed",
        State::All => "all",
    };
    parts.push(format!("state={state}"));
    if let Some(d) = q.draft {
        parts.push(format!("wip={}", if d { "yes" } else { "no" }));
    }
    match q.role {
        Role::Authored => parts.push("scope=created_by_me".into()),
        Role::ReviewRequested | Role::TeamReviewRequested => {
            parts.push("scope=all".into());
            if let Some(u) = login.filter(|s| !s.is_empty()) {
                parts.push(format!("reviewer_username={}", encode(u)));
            }
        }
        Role::Involves | Role::Any => parts.push("scope=all".into()),
    }
    if !q.labels.is_empty() {
        parts.push(format!("labels={}", encode(&q.labels.join(","))));
    }
    if !q.text.is_empty() {
        parts.push(format!("search={}", encode(&q.text)));
    }
    let (order_by, dir) = match q.sort.as_deref() {
        Some("created-asc") => ("created_at", "asc"),
        Some("created-desc") => ("created_at", "desc"),
        Some("updated-asc") => ("updated_at", "asc"),
        _ => ("updated_at", "desc"),
    };
    parts.push(format!("order_by={order_by}"));
    parts.push(format!("sort={dir}"));
    parts.join("&")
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

fn build_search_page(nodes: Vec<Value>, page: usize, skip: usize) -> Value {
    let has_next = nodes.len() >= PAGE;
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

pub(super) fn search_repos(
    repos: &[&Repo],
    queries: &[&str],
    after: Option<&str>,
) -> Result<(Value, Option<String>), String> {
    let host = &repos[0].host;
    let login = viewer(host);
    let (page, skip) = parse_cursor(after);
    let mut data = json!({});
    let mut errors = Vec::new();
    let mut ok_count = 0usize;
    for (i, raw_q) in queries.iter().enumerate() {
        let parsed = query::parse(raw_q);
        let qs = build_gl_query_params(&parsed, login.as_deref(), page);
        let mut nodes = Vec::new();
        let mut q_err = None;
        for r in repos {
            let ep = format!("projects/{}/merge_requests?{qs}", encode(&r.path));
            match glab_json(&r.host, "GET", &ep, None, GH_SECS) {
                Ok(val) => {
                    for mr in val.as_array().into_iter().flatten() {
                        nodes.push(search_node(mr));
                    }
                }
                Err(e) => q_err = Some(e),
            }
        }
        if nodes.is_empty()
            && let Some(e) = q_err
        {
            data[format!("e{i}")] = e.clone().into();
            errors.push(e);
        } else {
            ok_count += 1;
            data[format!("l{i}")] = build_search_page(nodes, page, skip);
        }
    }
    if ok_count == 0 && !queries.is_empty() {
        return Err(errors.join("\n"));
    }
    Ok((data, (!errors.is_empty()).then(|| errors.join("\n"))))
}

pub(super) fn search_account(
    host: &str,
    login: &str,
    queries: &[&str],
    after: Option<&str>,
) -> Result<(Value, Option<String>), String> {
    let (page, skip) = parse_cursor(after);
    let effective_login = if login.is_empty() {
        viewer(host)
    } else {
        Some(login.to_string())
    };
    let mut data = json!({});
    let mut errors = Vec::new();
    let mut ok_count = 0usize;
    for (i, raw_q) in queries.iter().enumerate() {
        let parsed = query::parse(raw_q);
        let qs = build_gl_query_params(&parsed, effective_login.as_deref(), page);
        match query::repo_filters_for_host(&parsed.repos, host) {
            RepoFilter::NoneMatch => {
                ok_count += 1;
                data[format!("l{i}")] = build_search_page(Vec::new(), page, 0);
            }
            RepoFilter::Only(paths) => {
                let mut nodes = Vec::new();
                for p in &paths {
                    let ep = format!("projects/{}/merge_requests?{qs}", encode(p));
                    if let Ok(val) = glab_json(host, "GET", &ep, None, GH_SECS) {
                        for mr in val.as_array().into_iter().flatten() {
                            nodes.push(search_node(mr));
                        }
                    }
                }
                ok_count += 1;
                data[format!("l{i}")] = build_search_page(nodes, page, skip);
            }
            RepoFilter::All => {
                let ep = format!("merge_requests?{qs}");
                match glab_json(host, "GET", &ep, None, GH_SECS) {
                    Ok(val) => {
                        ok_count += 1;
                        let nodes: Vec<Value> = val
                            .as_array()
                            .into_iter()
                            .flatten()
                            .map(search_node)
                            .collect();
                        data[format!("l{i}")] = build_search_page(nodes, page, skip);
                    }
                    Err(e) => {
                        data[format!("e{i}")] = e.clone().into();
                        errors.push(e);
                    }
                }
            }
        }
    }
    if ok_count == 0 && !queries.is_empty() {
        return Err(errors.join("\n"));
    }
    Ok((data, (!errors.is_empty()).then(|| errors.join("\n"))))
}

pub(super) fn learn(repo: &Repo) -> String {
    let ep = format!("projects/{}", encode(&repo.path));
    glab_json(&repo.host, "GET", &ep, None, GH_SECS)
        .ok()
        .and_then(|v| v["default_branch"].as_str().map(String::from))
        .filter(|s| !s.is_empty() && !s.starts_with('-'))
        .unwrap_or_default()
}

pub(super) fn users(repo: &Repo, text: &str) -> io::Result<Value> {
    let ep = format!(
        "projects/{}/users?search={}&per_page=20",
        encode(&repo.path),
        encode(text)
    );
    let val = glab_json(&repo.host, "GET", &ep, None, GH_SECS).map_err(io::Error::other)?;
    let list: Vec<Value> = val
        .as_array()
        .into_iter()
        .flatten()
        .map(|u| json!({"login": u["username"], "name": u["name"]}))
        .collect();
    Ok(json!(list))
}

pub(super) fn stack(pr: &Pr, repo: &Repo, at: &str, number: u64) -> io::Result<Value> {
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
    let enc = encode(&repo.path);
    let (head, base) = match cached {
        Some(pair) => pair,
        None => {
            let ep = format!("projects/{enc}/merge_requests/{number}");
            let mr = glab_json(&repo.host, "GET", &ep, None, GH_SECS).map_err(io::Error::other)?;
            (
                mr["source_branch"].as_str().unwrap_or("").to_string(),
                mr["target_branch"].as_str().unwrap_or("").to_string(),
            )
        }
    };
    let (below_res, above_res) = thread::scope(|s| {
        let b = s.spawn(|| {
            let ep = format!(
                "projects/{enc}/merge_requests?state=opened&source_branch={}&per_page=5",
                encode(&base)
            );
            glab_json(&repo.host, "GET", &ep, None, GH_SECS)
        });
        let a = s.spawn(|| {
            let ep = format!(
                "projects/{enc}/merge_requests?state=opened&target_branch={}&per_page=20",
                encode(&head)
            );
            glab_json(&repo.host, "GET", &ep, None, GH_SECS)
        });
        (
            b.join()
                .unwrap_or_else(|_| Err("Stack read stopped.".into())),
            a.join()
                .unwrap_or_else(|_| Err("Stack read stopped.".into())),
        )
    });
    let shape = |m: &Value| {
        json!({
            "ref": format!("{at}#{}", m["iid"]),
            "number": m["iid"],
            "title": m["title"],
            "url": m["web_url"],
            "state": gl_view_state(m),
            "head": m["source_branch"],
            "base": m["target_branch"],
        })
    };
    let below: Vec<Value> = below_res
        .ok()
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .map(shape)
        .collect();
    let above: Vec<Value> = above_res
        .ok()
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .map(shape)
        .collect();
    Ok(json!({"below": below, "above": above}))
}

pub(super) fn generated(repo: &Repo, number: u64) -> io::Result<Value> {
    let enc = encode(&repo.path);
    let ep = format!("projects/{enc}/merge_requests/{number}");
    let mr = glab_json(&repo.host, "GET", &ep, None, GH_SECS).map_err(io::Error::other)?;
    let Some(head) = mr["sha"].as_str() else {
        return Ok(json!([]));
    };
    let file_ep = format!(
        "projects/{enc}/repository/files/.gitattributes/raw?ref={}",
        encode(head)
    );
    match glab_api(&repo.host, "GET", &file_ep, None, GH_SECS) {
        Ok(text) => Ok(json!(parse_gitattributes(&text))),
        Err(why) if why.contains("404") || why.contains("Not Found") => Ok(json!([])),
        Err(why) => err(why),
    }
}
