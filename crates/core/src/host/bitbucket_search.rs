//! Bitbucket Cloud PR search, workspace users, PR stack, default branch, and `.gitattributes` [D1030].

mod filter;
mod paging;

use self::filter::{Identity, MISSING_IDENTITY, bb_base_qs, resolve_identity};
use super::bitbucket::{bb_login, bb_view_state};
use super::bitbucket_auth::{BbAccount, BbAuth, api_json, api_raw, credential, no_bb};
use super::query::{self, RepoFilter, Role};
use super::view::{kept_view, parse_gitattributes};
use super::{GH_SECS, Pr, Repo, err};
use brigadier_frames::system::encode;
use serde_json::{Value, json};
use std::io;
use std::path::Path;
use std::thread;

const MAX_UNSCOPED_WORKSPACES: usize = 50;
const MAX_UNSCOPED_REPOS: usize = 20;

fn push_err(errors: &mut Vec<String>, msg: String) {
    if !msg.is_empty() && !errors.iter().any(|e| e == &msg) {
        errors.push(msg);
    }
}

fn record_outcome(
    i: usize,
    outcome: paging::EndpointOutcome,
    data: &mut Value,
    errors: &mut Vec<String>,
    ok_count: &mut usize,
) {
    if let Some(why) = outcome.error {
        data[format!("e{i}")] = why.clone().into();
        push_err(errors, why);
    }
    if let Some(page) = outcome.page {
        *ok_count += 1;
        data[format!("l{i}")] = page;
    }
}

fn record_error(i: usize, why: String, data: &mut Value, errors: &mut Vec<String>) {
    data[format!("e{i}")] = why.clone().into();
    push_err(errors, why);
}

fn missing_id_error(id_err: &Option<String>) -> String {
    id_err
        .clone()
        .unwrap_or_else(|| MISSING_IDENTITY.to_string())
}

#[derive(Clone, Copy)]
enum Scope {
    ScopedRepos,
    UnscopedAuthored,
    UnscopedRepos,
}

fn run_endpoints(
    auth: &BbAuth,
    host: &str,
    parsed: &query::SearchQuery,
    id: &Identity,
    endpoints: &[String],
    scope: Scope,
    after: Option<&str>,
) -> paging::EndpointOutcome {
    let author_scoped = matches!(scope, Scope::UnscopedAuthored);
    let per_source_page = matches!(scope, Scope::ScopedRepos);
    let base_qs = bb_base_qs(parsed, id, !author_scoped);
    let ctx = paging::SearchCtx {
        auth,
        host,
        base_qs: &base_qs,
        parsed,
        id,
        skip_author_check: author_scoped,
        per_source_page,
    };
    paging::search_endpoints(&ctx, endpoints, after)
}

fn list_workspaces(auth: &BbAuth, host: &str) -> Result<Vec<String>, String> {
    let ep = format!("user/workspaces?pagelen={MAX_UNSCOPED_WORKSPACES}");
    let val = api_json(auth, host, "GET", &ep, None, GH_SECS)?;
    if val["next"].is_string() {
        return Err(
            "Bitbucket account has too many workspaces for an unscoped search; narrow to a project or space."
                .into(),
        );
    }
    let mut workspaces = paging::dedup_paths(
        val["values"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|item| item["workspace"]["slug"].as_str().map(String::from)),
    );
    workspaces.sort_by_key(|s| s.to_ascii_lowercase());
    Ok(workspaces)
}

fn list_unscoped_repos(
    auth: &BbAuth,
    host: &str,
    workspaces: &[String],
) -> Result<Vec<String>, String> {
    if workspaces.is_empty() {
        return Ok(Vec::new());
    }
    let limit = MAX_UNSCOPED_REPOS + 1;
    let results: Vec<Result<Value, String>> = thread::scope(|s| {
        let mut out = Vec::with_capacity(workspaces.len());
        for chunk in workspaces.chunks(paging::MAX_CONCURRENT) {
            let handles: Vec<_> = chunk
                .iter()
                .map(|ws| {
                    let ep = format!(
                        "repositories/{}?sort=-updated_on&pagelen={limit}",
                        encode(ws)
                    );
                    s.spawn(move || api_json(auth, host, "GET", &ep, None, GH_SECS))
                })
                .collect();
            for h in handles {
                out.push(
                    h.join()
                        .unwrap_or_else(|_| Err("The Bitbucket repository list stopped.".into())),
                );
            }
        }
        out
    });
    let mut raw_paths = Vec::new();
    for res in results {
        let val = res?;
        if val["next"].is_string() {
            return Err(
                "Bitbucket Cloud has too many repositories for an unscoped search; narrow to a project or space."
                    .into(),
            );
        }
        for r in val["values"].as_array().into_iter().flatten() {
            if let Some(full) = r["full_name"].as_str() {
                raw_paths.push(full.to_string());
            }
        }
    }
    let mut repos = paging::dedup_paths(raw_paths);
    if repos.len() > MAX_UNSCOPED_REPOS {
        return Err(
            "Bitbucket Cloud has too many repositories for an unscoped search; narrow to a project or space."
                .into(),
        );
    }
    repos.sort_by_key(|s| s.to_ascii_lowercase());
    Ok(repos)
}

/// Repo-scoped Bitbucket PR search for the PR tab / folder project.
pub(super) fn search_repos(
    pr: &Pr,
    repos: &[&Repo],
    queries: &[&str],
    after: Option<&str>,
) -> Result<(Value, Option<String>), String> {
    let Some(first) = repos.first() else {
        return Err("No Bitbucket repositories to search.".into());
    };
    let host = &first.host;
    let auth = credential(&pr.data, host, pr.pick(first)).ok_or_else(no_bb)?;
    let endpoints: Vec<String> = paging::dedup_paths(repos.iter().map(|r| r.path.clone()))
        .into_iter()
        .map(|p| format!("repositories/{p}/pullrequests"))
        .collect();
    let parsed_queries: Vec<query::SearchQuery> = queries.iter().map(|q| query::parse(q)).collect();
    let need_id = parsed_queries.iter().any(|q| q.role != Role::Any);
    let (id, id_err) = resolve_identity(&auth, None, host, need_id);
    let mut data = json!({});
    let mut errors = Vec::new();
    let mut ok_count = 0usize;
    for (i, parsed) in parsed_queries.iter().enumerate() {
        if parsed.role != Role::Any && !id.has_canonical() {
            record_error(i, missing_id_error(&id_err), &mut data, &mut errors);
            continue;
        }
        if parsed.role == Role::TeamReviewRequested {
            ok_count += 1;
            data[format!("l{i}")] = paging::empty_page();
            continue;
        }
        let outcome = run_endpoints(
            &auth,
            host,
            parsed,
            &id,
            &endpoints,
            Scope::ScopedRepos,
            after,
        );
        record_outcome(i, outcome, &mut data, &mut errors, &mut ok_count);
    }
    if ok_count == 0 && !queries.is_empty() {
        return Err(errors.join("\n"));
    }
    Ok((data, (!errors.is_empty()).then(|| errors.join("\n"))))
}

/// Account-wide Bitbucket `@` inbox search via workspace/repository REST 2.0 endpoints.
pub(super) fn search_account(
    auth: &BbAuth,
    account: Option<&BbAccount>,
    host: &str,
    queries: &[&str],
    after: Option<&str>,
) -> Result<(Value, Option<String>), String> {
    let parsed_queries: Vec<(query::SearchQuery, RepoFilter)> = queries
        .iter()
        .map(|raw_q| {
            let parsed = query::parse(raw_q);
            let filter = query::repo_filters_for_host(&parsed.repos, host);
            (parsed, filter)
        })
        .collect();
    let need_id = parsed_queries
        .iter()
        .any(|(q, filter)| *filter != RepoFilter::NoneMatch && q.role != Role::Any);
    let (id, id_err) = resolve_identity(auth, account, host, need_id);
    let mut cached_workspaces: Option<Result<Vec<String>, String>> = None;
    let mut cached_unscoped_repos: Option<Result<Vec<String>, String>> = None;
    let mut data = json!({});
    let mut errors = Vec::new();
    let mut ok_count = 0usize;
    for (i, (parsed, filter)) in parsed_queries.iter().enumerate() {
        if *filter == RepoFilter::NoneMatch {
            ok_count += 1;
            data[format!("l{i}")] = paging::empty_page();
            continue;
        }
        if parsed.role != Role::Any && !id.has_canonical() {
            record_error(i, missing_id_error(&id_err), &mut data, &mut errors);
            continue;
        }
        if parsed.role == Role::TeamReviewRequested {
            ok_count += 1;
            data[format!("l{i}")] = paging::empty_page();
            continue;
        }
        match filter {
            RepoFilter::NoneMatch => continue,
            RepoFilter::Only(raw_paths) => {
                let endpoints: Vec<String> = paging::dedup_paths(raw_paths.iter().cloned())
                    .into_iter()
                    .map(|p| format!("repositories/{p}/pullrequests"))
                    .collect();
                let outcome = run_endpoints(
                    auth,
                    host,
                    parsed,
                    &id,
                    &endpoints,
                    Scope::ScopedRepos,
                    after,
                );
                record_outcome(i, outcome, &mut data, &mut errors, &mut ok_count);
            }
            RepoFilter::All => {
                let ws_res = cached_workspaces.get_or_insert_with(|| list_workspaces(auth, host));
                let workspaces = match ws_res {
                    Ok(ws) => ws,
                    Err(e) => {
                        record_error(i, e.clone(), &mut data, &mut errors);
                        continue;
                    }
                };
                if parsed.role == Role::Authored {
                    let Some(selected) = id.selected() else {
                        record_error(i, missing_id_error(&id_err), &mut data, &mut errors);
                        continue;
                    };
                    let enc_user = encode(selected);
                    let endpoints: Vec<String> = workspaces
                        .iter()
                        .map(|ws| format!("workspaces/{}/pullrequests/{enc_user}", encode(ws)))
                        .collect();
                    let outcome = run_endpoints(
                        auth,
                        host,
                        parsed,
                        &id,
                        &endpoints,
                        Scope::UnscopedAuthored,
                        after,
                    );
                    record_outcome(i, outcome, &mut data, &mut errors, &mut ok_count);
                } else {
                    let repos_res = cached_unscoped_repos
                        .get_or_insert_with(|| list_unscoped_repos(auth, host, workspaces));
                    let repo_paths = match repos_res {
                        Ok(list) => list,
                        Err(e) => {
                            record_error(i, e.clone(), &mut data, &mut errors);
                            continue;
                        }
                    };
                    let endpoints: Vec<String> = repo_paths
                        .iter()
                        .map(|p| format!("repositories/{p}/pullrequests"))
                        .collect();
                    let outcome = run_endpoints(
                        auth,
                        host,
                        parsed,
                        &id,
                        &endpoints,
                        Scope::UnscopedRepos,
                        after,
                    );
                    record_outcome(i, outcome, &mut data, &mut errors, &mut ok_count);
                }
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
