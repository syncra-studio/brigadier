//! GitLab (`glab`) MR search, project users, MR stack, default branch, and `.gitattributes` [D1030].

mod page;

use self::page::{CursorState, QueryPlan, StreamPlan, execute_plans, parse_cursor};
use super::cache;
use super::gitlab::{
    gl_draft, gl_merge_state, gl_state, gl_view_state, glab_api, glab_json, no_glab, viewer,
};
use super::query::{self, RepoFilter, Role, State};
use super::view::{kept_view, parse_gitattributes};
use super::{GH_SECS, Pr, Repo, err, split_pr_url};
use crate::adapters::encode;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::io;
use std::thread;

const PAGE: usize = 30;

fn pipeline_rollup(status: &str) -> Option<&'static str> {
    match status.to_ascii_lowercase().as_str() {
        "success" => Some("SUCCESS"),
        "failed" | "canceled" => Some("FAILURE"),
        "running"
        | "pending"
        | "created"
        | "waiting_for_resource"
        | "preparing"
        | "waiting_for_callback"
        | "canceling" => Some("PENDING"),
        // skipped, manual, scheduled, and unknown statuses are neither running nor failed.
        _ => None,
    }
}

fn search_node(mr: &Value) -> Value {
    let gl_st = gl_state(mr);
    let state = match gl_st {
        "merged" => "MERGED",
        "closed" => "CLOSED",
        _ => "OPEN",
    };
    let status = mr["head_pipeline"]["status"]
        .as_str()
        .or_else(|| mr["pipeline"]["status"].as_str());
    let rollup = match status {
        Some(s) => pipeline_rollup(s),
        None if gl_st == "open"
            && mr["detailed_merge_status"]
                .as_str()
                .is_some_and(|s| s.eq_ignore_ascii_case("ci_still_running")) =>
        {
            Some("PENDING")
        }
        None => None,
    };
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

fn sort_spec(q: &query::SearchQuery) -> (&'static str, bool) {
    match q.sort.as_deref() {
        Some("created-asc") => ("created_at", true),
        Some("created-desc") => ("created_at", false),
        Some("updated-asc") => ("updated_at", true),
        _ => ("updated_at", false),
    }
}

fn mr_identity(mr: &Value) -> String {
    if let Some(url) = mr["web_url"].as_str() {
        if let Some((host, path, tail)) = split_pr_url(url) {
            let n = tail.split(['/', '?', '#']).next().unwrap_or(tail);
            return format!(
                "{}/{}#{n}",
                host.to_ascii_lowercase(),
                path.to_ascii_lowercase()
            );
        }
        if !url.is_empty() {
            return url.to_ascii_lowercase();
        }
    }
    if let Some(id) = mr["id"].as_u64() {
        return format!("id:{id}");
    }
    format!(
        "mr:{}:{}",
        mr["project_id"].as_u64().unwrap_or(0),
        mr["iid"].as_u64().unwrap_or(0)
    )
}

enum ScopeFilter {
    All,
    CreatedByMe,
    AssignedToMe,
    Reviewer(String),
}

fn role_scopes(role: Role, login: Option<&str>) -> Result<Vec<ScopeFilter>, ()> {
    let verified = || login.filter(|s| !s.is_empty()).map(String::from).ok_or(());
    Ok(match role {
        Role::Any => vec![ScopeFilter::All],
        Role::Authored => vec![ScopeFilter::CreatedByMe],
        Role::ReviewRequested => vec![ScopeFilter::Reviewer(verified()?)],
        // GitLab REST has no team-only review request filter separate from user reviewers.
        Role::TeamReviewRequested => Vec::new(),
        Role::Involves => vec![
            ScopeFilter::CreatedByMe,
            ScopeFilter::AssignedToMe,
            ScopeFilter::Reviewer(verified()?),
        ],
    })
}

fn build_gl_query_params(q: &query::SearchQuery, scope: &ScopeFilter, page: usize) -> String {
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
    match scope {
        ScopeFilter::All => parts.push("scope=all".into()),
        ScopeFilter::CreatedByMe => parts.push("scope=created_by_me".into()),
        ScopeFilter::AssignedToMe => parts.push("scope=assigned_to_me".into()),
        ScopeFilter::Reviewer(u) => {
            parts.push("scope=all".into());
            parts.push(format!("reviewer_username={}", encode(u)));
        }
    }
    if !q.labels.is_empty() {
        parts.push(format!("labels={}", encode(&q.labels.join(","))));
    }
    if !q.text.is_empty() {
        parts.push(format!("search={}", encode(&q.text)));
    }
    let (order_by, ascending) = sort_spec(q);
    parts.push(format!("order_by={order_by}"));
    parts.push(format!("sort={}", if ascending { "asc" } else { "desc" }));
    parts.join("&")
}

fn live_viewer(host: &str) -> Result<String, String> {
    let user = glab_json(host, "GET", "user", None, GH_SECS)?;
    user["username"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(String::from)
        .ok_or_else(|| format!("Couldn't verify the signed-in GitLab user on {host}."))
}

fn plan_streams(
    q: &query::SearchQuery,
    targets: &[(String, String)],
    scopes: &[ScopeFilter],
    after: Option<&str>,
) -> QueryPlan {
    if scopes.is_empty() || targets.is_empty() {
        return QueryPlan::Empty;
    }
    let total = targets.len() * scopes.len();
    let CursorState {
        streams: states,
        seen: prior_seen,
    } = match parse_cursor(after, total) {
        Ok(s) => s,
        Err(e) => return QueryPlan::Error(e),
    };
    let mut streams = Vec::with_capacity(total);
    let mut idx = 0usize;
    for (host, prefix) in targets {
        for scope in scopes {
            let (page, skip) = states[idx];
            idx += 1;
            let endpoint = if page >= 1 {
                format!("{prefix}?{}", build_gl_query_params(q, scope, page))
            } else {
                String::new()
            };
            streams.push(StreamPlan {
                host: host.clone(),
                endpoint,
                input_state: (page, skip),
            });
        }
    }
    let (order_by, ascending) = sort_spec(q);
    QueryPlan::Streams {
        order_by,
        ascending,
        streams,
        prior_seen,
    }
}

pub(super) fn search_repos(
    repos: &[&Repo],
    queries: &[&str],
    after: Option<&str>,
) -> Result<(Value, Option<String>), String> {
    if queries.is_empty() {
        return Ok((json!({}), None));
    }
    let mut seen_repos = HashSet::new();
    let targets: Vec<(String, String)> = repos
        .iter()
        .filter(|r| seen_repos.insert((r.host.to_ascii_lowercase(), r.path.to_ascii_lowercase())))
        .map(|r| {
            (
                r.host.clone(),
                format!("projects/{}/merge_requests", encode(&r.path)),
            )
        })
        .collect();
    let Some((host, _)) = targets.first() else {
        return Err("No GitLab repositories to search.".into());
    };
    let parsed: Vec<query::SearchQuery> = queries.iter().map(|q| query::parse(q)).collect();
    let needs_api = parsed.iter().any(|q| q.role != Role::TeamReviewRequested);
    if needs_api && cache::find_cli("glab").is_none() {
        return Err(no_glab());
    }
    let needs_viewer = parsed
        .iter()
        .any(|q| matches!(q.role, Role::ReviewRequested | Role::Involves));
    let active_viewer = if needs_viewer { viewer(host) } else { None };

    let mut plans = Vec::with_capacity(parsed.len());
    for q in &parsed {
        let scopes = match role_scopes(q.role, active_viewer.as_deref()) {
            Ok(s) => s,
            Err(()) => {
                plans.push(QueryPlan::Error(format!(
                    "Couldn't verify the signed-in GitLab user on {host}."
                )));
                continue;
            }
        };
        plans.push(plan_streams(q, &targets, &scopes, after));
    }
    execute_plans(plans)
}

pub(super) fn search_account(
    host: &str,
    login: &str,
    queries: &[&str],
    after: Option<&str>,
) -> Result<(Value, Option<String>), String> {
    if queries.is_empty() {
        return Ok((json!({}), None));
    }
    let parsed: Vec<(query::SearchQuery, RepoFilter)> = queries
        .iter()
        .map(|raw_q| {
            let q = query::parse(raw_q);
            let filter = match query::repo_filters_for_host(&q.repos, host) {
                RepoFilter::Only(paths) => {
                    let mut seen = HashSet::new();
                    let deduped: Vec<String> = paths
                        .into_iter()
                        .filter(|p| seen.insert(p.to_ascii_lowercase()))
                        .collect();
                    RepoFilter::Only(deduped)
                }
                other => other,
            };
            (q, filter)
        })
        .collect();

    let any_matches = parsed
        .iter()
        .any(|(_, filter)| !matches!(filter, RepoFilter::NoneMatch));
    let verified_login: Result<String, String> = if !any_matches {
        Ok(String::new())
    } else if cache::find_cli("glab").is_none() {
        Err(no_glab())
    } else {
        match viewer(host) {
            Some(active) if login.is_empty() || active.eq_ignore_ascii_case(login) => Ok(active),
            Some(_) => match live_viewer(host) {
                Ok(active) if active.eq_ignore_ascii_case(login) => Ok(active),
                Ok(active) => Err(format!(
                    "GitLab account @{login} on {host} isn't signed in (glab is active as @{active})."
                )),
                Err(why) => Err(why),
            },
            None if !login.is_empty() => Err(format!(
                "Couldn't verify the signed-in GitLab account @{login} on {host}."
            )),
            None => Err(format!(
                "Couldn't verify the signed-in GitLab user on {host}."
            )),
        }
    };

    let mut plans = Vec::with_capacity(parsed.len());
    for (q, filter) in &parsed {
        if matches!(filter, RepoFilter::NoneMatch) {
            plans.push(QueryPlan::Empty);
            continue;
        }
        let active = match &verified_login {
            Ok(u) => u.as_str(),
            Err(e) => {
                plans.push(QueryPlan::Error(e.clone()));
                continue;
            }
        };
        let scopes = match role_scopes(q.role, Some(active)) {
            Ok(s) => s,
            Err(()) => {
                plans.push(QueryPlan::Error(format!(
                    "Couldn't verify the signed-in GitLab user on {host}."
                )));
                continue;
            }
        };
        let targets: Vec<(String, String)> = match filter {
            RepoFilter::All => vec![(host.to_string(), "merge_requests".to_string())],
            RepoFilter::Only(paths) => paths
                .iter()
                .map(|p| {
                    (
                        host.to_string(),
                        format!("projects/{}/merge_requests", encode(p)),
                    )
                })
                .collect(),
            RepoFilter::NoneMatch => Vec::new(),
        };
        plans.push(plan_streams(q, &targets, &scopes, after));
    }
    execute_plans(plans)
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
