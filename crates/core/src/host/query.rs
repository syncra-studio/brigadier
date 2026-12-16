//! Shared PR/MR search query parser and host-aware `repo:` rewriter [D1030].

use super::row::open_threads;
use super::{hosted_slug, slug, split_pr_url};
use crate::adapters::iso_ms;
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum State {
    Open,
    Closed,
    Merged,
    All,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Role {
    Authored,
    ReviewRequested,
    TeamReviewRequested,
    Involves,
    Any,
}

#[derive(Clone, Debug)]
pub(super) struct SearchQuery {
    pub state: State,
    pub draft: Option<bool>,
    pub role: Role,
    pub repos: Vec<String>,
    pub labels: Vec<String>,
    pub text: String,
    pub sort: Option<String>,
    #[allow(dead_code)]
    pub raw: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum RepoFilter {
    All,
    NoneMatch,
    Only(Vec<String>),
}

/// Splits a query into shell-like tokens while keeping quoted phrases intact.
fn tokenize(input: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote = None;
    for ch in input.chars() {
        match (quote, ch) {
            (Some(q), c) if c == q => {
                quote = None;
                cur.push(c);
            }
            (Some(_), c) => cur.push(c),
            (None, '"' | '\'') => {
                quote = Some(ch);
                cur.push(ch);
            }
            (None, c) if c.is_whitespace() => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            (None, c) => cur.push(c),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn unquote(s: &str) -> &str {
    s.strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .or_else(|| s.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')))
        .unwrap_or(s)
}

/// Parses an inbox or tab search query into structured qualifiers + free text.
pub(super) fn parse(raw: &str) -> SearchQuery {
    let mut state = State::All;
    let mut saw_unmerged = false;
    let mut draft = None;
    let mut authored = false;
    let mut rev_req = false;
    let mut user_rev_req = false;
    let mut neg_user_rev_req = false;
    let mut involves = false;
    let mut repos = Vec::new();
    let mut labels = Vec::new();
    let mut words = Vec::new();
    let mut sort = None;

    for tok in tokenize(raw) {
        let neg = tok.starts_with('-');
        let body = if neg { &tok[1..] } else { &tok };
        let Some((k, v)) = body.split_once(':') else {
            words.push(unquote(&tok).to_string());
            continue;
        };
        let key = k.to_ascii_lowercase();
        let val = unquote(v);
        let val_lc = val.to_ascii_lowercase();
        match key.as_str() {
            "is" => match (neg, val_lc.as_str()) {
                (false, "open") => state = State::Open,
                (false, "merged") => state = State::Merged,
                (false, "closed") => {
                    if state != State::Merged {
                        state = State::Closed;
                    }
                }
                (false, "unmerged") => saw_unmerged = true,
                (false, "draft") => draft = Some(true),
                (true, "draft") => draft = Some(false),
                (false, "pr" | "pull-request" | "mr" | "issue") => {}
                _ => {}
            },
            "draft" => match val_lc.as_str() {
                "true" => draft = Some(!neg),
                "false" => draft = Some(neg),
                _ => {}
            },
            "author" if !neg && val_lc == "@me" => authored = true,
            "user-review-requested" if val_lc == "@me" => {
                if neg {
                    neg_user_rev_req = true;
                } else {
                    user_rev_req = true;
                }
            }
            "review-requested" if !neg && val_lc == "@me" => rev_req = true,
            "involves" if !neg && val_lc == "@me" => involves = true,
            "repo" if !neg && !val.is_empty() => {
                let cleaned = val.trim_matches('/');
                if slug(cleaned) || hosted_slug(cleaned) {
                    repos.push(cleaned.to_string());
                }
            }
            "label" if !neg && !val.is_empty() => labels.push(val.to_string()),
            "sort" if !neg && !val.is_empty() => sort = Some(val_lc),
            "author" | "assignee" | "reviewed-by" | "commenter" | "mentions" | "base" | "head"
            | "org" | "user" | "status" | "review" | "archived" | "state" => {}
            _ => words.push(unquote(&tok).to_string()),
        }
    }

    if saw_unmerged && matches!(state, State::All | State::Merged) {
        state = State::Closed;
    }

    let role = if authored {
        Role::Authored
    } else if rev_req && neg_user_rev_req {
        Role::TeamReviewRequested
    } else if user_rev_req || rev_req {
        Role::ReviewRequested
    } else if involves {
        Role::Involves
    } else {
        Role::Any
    };

    SearchQuery {
        state,
        draft,
        role,
        repos,
        labels,
        text: words.join(" "),
        sort,
        raw: raw.to_string(),
    }
}

/// Filters `repo:` entries in `raw` to those belonging to GitHub `host` (stripping a matching
/// `host/` prefix into `repo:owner/name`). Returns `None` when the query explicitly scoped itself
/// to repositories on other hosts only.
pub(super) fn rewrite_for_github(raw: &str, host: &str) -> Option<String> {
    let tokens = tokenize(raw);
    let mut saw_repo = false;
    let mut kept_repo = false;
    let mut out = Vec::with_capacity(tokens.len());
    for tok in tokens {
        if let Some((k, v)) = tok.split_once(':')
            && k.eq_ignore_ascii_case("repo")
        {
            saw_repo = true;
            let val = unquote(v).trim_matches('/');
            if hosted_slug(val) {
                if let Some((h, path)) = val.split_once('/')
                    && h.eq_ignore_ascii_case(host)
                {
                    kept_repo = true;
                    out.push(format!("repo:{path}"));
                }
            } else if host.eq_ignore_ascii_case("github.com") && slug(val) {
                kept_repo = true;
                out.push(format!("repo:{val}"));
            }
            continue;
        }
        out.push(tok);
    }
    if saw_repo && !kept_repo {
        return None;
    }
    Some(out.join(" "))
}

/// Resolves `repo:` filters against a specific host (`gitlab.com`, `bitbucket.org`, etc.).
pub(super) fn repo_filters_for_host(repos: &[String], host: &str) -> RepoFilter {
    if repos.is_empty() {
        return RepoFilter::All;
    }
    let mut matched = Vec::new();
    for entry in repos {
        if hosted_slug(entry) {
            if let Some((h, path)) = entry.split_once('/')
                && h.eq_ignore_ascii_case(host)
            {
                matched.push(path.to_string());
            }
        } else if host.eq_ignore_ascii_case("github.com") {
            matched.push(entry.clone());
        }
    }
    if matched.is_empty() {
        RepoFilter::NoneMatch
    } else {
        RepoFilter::Only(matched)
    }
}

/// Checks whether `(host, path)` satisfies the parsed `repo:` filters.
#[allow(dead_code)]
pub(super) fn matches_repo(repos: &[String], host: &str, path: &str) -> bool {
    match repo_filters_for_host(repos, host) {
        RepoFilter::All => true,
        RepoFilter::NoneMatch => false,
        RepoFilter::Only(list) => list.iter().any(|p| p.eq_ignore_ascii_case(path)),
    }
}

/// Merge at most one page across hosts/accounts, keeping each source's last consumed cursor.
pub(super) fn merge(lists: &[(&str, &Value)], query: &str, cursors: &Value, page: usize) -> Value {
    let mut rows: Vec<_> = lists
        .iter()
        .flat_map(|(host, list)| {
            list["nodes"]
                .as_array()
                .into_iter()
                .flatten()
                .enumerate()
                .filter(|(_, pr)| pr["number"].is_u64())
                .map(move |(i, pr)| (*host, i, pr, &list["edges"][i]["cursor"]))
        })
        .collect();
    let sort = query
        .split_whitespace()
        .find_map(|word| word.strip_prefix("sort:"))
        .unwrap_or("updated-desc");
    let ascending = sort.ends_with("-asc");
    let by = sort
        .strip_suffix("-asc")
        .or_else(|| sort.strip_suffix("-desc"))
        .unwrap_or(sort);
    rows.sort_by(|a, b| {
        let order = sort_key(a.2, by, a.1).cmp(&sort_key(b.2, by, b.1));
        if ascending { order } else { order.reverse() }
    });
    let mut next = json!({});
    if let Some(prev) = cursors.as_object() {
        for (host, _) in lists {
            if let Some(c) = prev.get(*host) {
                next[*host] = c.clone();
            }
        }
    }
    let mut used = BTreeMap::new();
    let mut nodes: Vec<Value> = Vec::new();
    for (host, _, pr, cursor) in rows {
        if nodes.len() == page {
            break;
        }
        next[host] = cursor.clone();
        *used.entry(host).or_insert(0) += 1;
        if nodes.iter().all(|n| n["url"] != pr["url"]) {
            nodes.push(pr.clone());
        }
    }
    for (host, list) in lists {
        let count = list["nodes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|pr| pr["number"].is_u64())
            .count();
        if used.get(host).copied().unwrap_or(0) == count {
            if list["pageInfo"]["hasNextPage"] == true {
                next[*host] = list["pageInfo"]["endCursor"].clone();
            } else {
                next.as_object_mut().unwrap().remove(*host);
            }
        }
    }
    let more = next.as_object().is_some_and(|n| !n.is_empty());
    json!({"nodes": nodes, "pageInfo": {"hasNextPage": more, "endCursor": more.then(|| next.to_string())}})
}

fn sort_key(pr: &Value, by: &str, rank: usize) -> u64 {
    let comments = pr["comments"]["totalCount"].as_u64().unwrap_or(0);
    let reactions = pr["reactions"]["totalCount"].as_u64().unwrap_or(0);
    match by {
        "created" => pr["createdAt"].as_str().and_then(iso_ms).unwrap_or(0),
        "comments" => comments,
        "reactions" => reactions,
        "interactions" => comments + reactions,
        "relevance" => u64::MAX - rank as u64,
        by if by.starts_with("reactions-") => {
            let content = match by.trim_start_matches("reactions-") {
                "+1" => "THUMBS_UP",
                "-1" => "THUMBS_DOWN",
                "smile" => "LAUGH",
                "thinking_face" => "CONFUSED",
                "heart" => "HEART",
                "tada" => "HOORAY",
                _ => "",
            };
            pr["reactionGroups"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|g| g["content"] == content)
                .and_then(|g| g["reactors"]["totalCount"].as_u64())
                .unwrap_or(0)
        }
        _ => pr["updatedAt"].as_str().and_then(iso_ms).unwrap_or(0),
    }
}

/// A found PR's row: its state, title, number, author, size and when it last changed [D613].
pub(super) fn search_row(pr: &Value) -> Value {
    let named = pr["url"]
        .as_str()
        .and_then(split_pr_url)
        .map(|(host, path, tail)| {
            let n = tail.split(['/', '?', '#']).next().unwrap_or(tail);
            format!("{host}/{path}#{n}")
        });
    json!({"number": pr["number"], "ref": named, "title": pr["title"], "url": pr["url"],
        "state": pr["state"].as_str().map(str::to_lowercase), "draft": pr["isDraft"],
        "head": pr["headRefName"], "base": pr["baseRefName"],
        "checks": pr["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["state"].as_str().map(str::to_lowercase),
        "mergeable": match pr["mergeable"].as_str() {
            Some("MERGEABLE") => Some(true), Some("CONFLICTING") => Some(false), _ => None },
        "mergeState": pr["mergeStateStatus"].as_str().filter(|_| pr["state"] == "OPEN").map(str::to_lowercase),
        "review": pr["reviewDecision"].as_str().map(str::to_lowercase),
        "unresolved": open_threads(pr), "mergedAtMs": pr["mergedAt"].as_str().and_then(iso_ms),
        "author": pr["author"]["login"], "additions": pr["additions"], "deletions": pr["deletions"],
        "createdAtMs": pr["createdAt"].as_str().and_then(iso_ms),
        "updatedAtMs": pr["updatedAt"].as_str().and_then(iso_ms)})
}
