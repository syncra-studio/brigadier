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
                    let (host, path) = split_repo_entry(cleaned);
                    if !repos.iter().any(|existing| {
                        let (eh, ep) = split_repo_entry(existing);
                        eh.eq_ignore_ascii_case(host) && ep.eq_ignore_ascii_case(path)
                    }) {
                        repos.push(cleaned.to_string());
                    }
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

fn split_repo_entry(entry: &str) -> (&str, &str) {
    if hosted_slug(entry)
        && let Some((host, path)) = entry.split_once('/')
    {
        (host, path)
    } else {
        ("github.com", entry)
    }
}

/// Filters `repo:` entries in `raw` to those belonging to GitHub `host` (stripping a matching
/// `host/` prefix into `repo:owner/name`) and drops duplicate repo tokens while preserving order.
/// Returns `None` when the query explicitly scoped itself to repositories on other hosts only.
pub(super) fn rewrite_for_github(raw: &str, host: &str) -> Option<String> {
    let tokens = tokenize(raw);
    let mut saw_repo = false;
    let mut kept_repo = false;
    let mut seen_repos: Vec<String> = Vec::new();
    let mut out = Vec::with_capacity(tokens.len());
    for tok in tokens {
        if let Some((k, v)) = tok.split_once(':')
            && k.eq_ignore_ascii_case("repo")
        {
            saw_repo = true;
            let val = unquote(v).trim_matches('/');
            let matched =
                if hosted_slug(val) || (host.eq_ignore_ascii_case("github.com") && slug(val)) {
                    let (h, path) = split_repo_entry(val);
                    h.eq_ignore_ascii_case(host).then_some(path)
                } else {
                    None
                };
            if let Some(path) = matched {
                kept_repo = true;
                if !seen_repos
                    .iter()
                    .any(|seen| seen.eq_ignore_ascii_case(path))
                {
                    seen_repos.push(path.to_string());
                    out.push(format!("repo:{path}"));
                }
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

/// Resolves `repo:` filters against a specific host (`gitlab.com`, `bitbucket.org`, etc.),
/// deduplicating case-insensitively while preserving first spelling and input order.
pub(super) fn repo_filters_for_host(repos: &[String], host: &str) -> RepoFilter {
    if repos.is_empty() {
        return RepoFilter::All;
    }
    let mut matched: Vec<String> = Vec::new();
    for entry in repos {
        let cleaned = entry.trim_matches('/');
        let (h, path) = split_repo_entry(cleaned);
        if !path.is_empty()
            && h.eq_ignore_ascii_case(host)
            && !matched.iter().any(|seen| seen.eq_ignore_ascii_case(path))
        {
            matched.push(path.to_string());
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

fn pr_ref(pr: &Value) -> Option<String> {
    let (host, path, tail) = pr["url"].as_str().and_then(split_pr_url)?;
    let n = tail
        .split(['/', '?', '#'])
        .next()
        .filter(|n| !n.is_empty())
        .map(str::to_string)
        .or_else(|| pr["number"].as_u64().map(|n| n.to_string()))?;
    Some(format!("{}/{path}#{n}", host.to_ascii_lowercase()))
}

fn pr_identity(pr: &Value) -> Option<String> {
    let field = |k: &str| pr[k].as_str().filter(|s| !s.is_empty());
    pr_ref(pr)
        .or_else(|| field("ref").map(String::from))
        .or_else(|| field("url").map(|u| u.trim_end_matches('/').to_string()))
        .map(|s| s.to_ascii_lowercase())
}

fn freshness(pr: &Value) -> (Option<u64>, Option<u64>, Option<u64>) {
    let ts = |iso: &str, ms: &str| {
        pr[iso]
            .as_str()
            .and_then(iso_ms)
            .or_else(|| pr[ms].as_u64())
    };
    (
        ts("updatedAt", "updatedAtMs"),
        ts("mergedAt", "mergedAtMs"),
        ts("createdAt", "createdAtMs"),
    )
}

/// Merge at most one page across hosts/accounts, keeping each source's last consumed cursor.
pub(super) fn merge(lists: &[(&str, &Value)], query: &str, cursors: &Value, page: usize) -> Value {
    struct SourceItem<'a> {
        pr: &'a Value,
        raw_idx: usize,
        cursor: Option<&'a str>,
        id: Option<String>,
    }

    let prev_obj = cursors.as_object();
    let mut sources = Vec::with_capacity(lists.len());
    for (host, list) in lists {
        let mut items = Vec::new();
        for (raw_idx, pr) in list["nodes"]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
            .filter(|(_, pr)| pr["number"].is_u64())
        {
            let cursor = list["edges"]
                .get(raw_idx)
                .and_then(|e| e["cursor"].as_str())
                .filter(|c| !c.is_empty());
            items.push(SourceItem {
                pr,
                raw_idx,
                cursor,
                id: pr_identity(pr),
            });
        }
        let prev = prev_obj.and_then(|m| m.get(*host)).and_then(Value::as_str);
        sources.push((items, prev));
    }

    let parsed_sort = parse(query).sort;
    let sort = parsed_sort.as_deref().unwrap_or("updated-desc");
    let ascending = sort.ends_with("-asc");
    let by = sort
        .strip_suffix("-asc")
        .or_else(|| sort.strip_suffix("-desc"))
        .unwrap_or(sort);

    // K-way merge from each source's head so every source consumes a contiguous prefix,
    // preventing both dropped earlier rows and replayed later rows across pages.
    let keep_newest =
        |seen: &BTreeMap<String, usize>, item: &SourceItem<'_>, nodes: &mut [(Value, usize)]| {
            let Some(&idx) = item.id.as_ref().and_then(|id| seen.get(id)) else {
                return false;
            };
            if freshness(item.pr) > freshness(&nodes[idx].0) {
                nodes[idx] = (item.pr.clone(), item.raw_idx);
            }
            true
        };
    let mut pos = vec![0usize; sources.len()];
    let mut seen: BTreeMap<String, usize> = BTreeMap::new();
    let mut nodes: Vec<(Value, usize)> = Vec::new();
    while nodes.len() < page {
        let best = (0..sources.len())
            .filter(|&s| pos[s] < sources[s].0.len())
            .max_by(|&a, &b| {
                let ia = &sources[a].0[pos[a]];
                let ib = &sources[b].0[pos[b]];
                let order = sort_key(ia.pr, by, ia.raw_idx).cmp(&sort_key(ib.pr, by, ib.raw_idx));
                let ranked = if ascending { order.reverse() } else { order };
                ranked.then_with(|| b.cmp(&a))
            });
        let Some(s) = best else {
            break;
        };
        let item = &sources[s].0[pos[s]];
        pos[s] += 1;
        if keep_newest(&seen, item, &mut nodes) {
            continue;
        }
        if let Some(id) = item.id.clone() {
            seen.insert(id, nodes.len());
        }
        nodes.push((item.pr.clone(), item.raw_idx));
    }

    for (s, (items, _)) in sources.iter().enumerate() {
        // Consume immediately following duplicates already in `nodes` so next page won't repeat them.
        while pos[s] < items.len() && keep_newest(&seen, &items[pos[s]], &mut nodes) {
            pos[s] += 1;
        }
        // Keep the newest copy if a duplicate appears deeper in the fetched page.
        for item in &items[pos[s]..] {
            keep_newest(&seen, item, &mut nodes);
        }
    }

    nodes.sort_by(|a, b| {
        let order = sort_key(&a.0, by, a.1).cmp(&sort_key(&b.0, by, b.1));
        if ascending { order } else { order.reverse() }
    });
    let nodes: Vec<Value> = nodes.into_iter().map(|(pr, _)| pr).collect();

    let mut next: serde_json::Map<String, Value> = prev_obj
        .into_iter()
        .flatten()
        .filter(|(h, c)| {
            !lists.iter().any(|(k, _)| *k == h.as_str()) && (c.is_null() || c.is_string())
        })
        .map(|(h, c)| (h.clone(), c.clone()))
        .collect();

    let mut made_progress = false;
    for (s, (host, list)) in lists.iter().enumerate() {
        let (items, prev) = &sources[s];
        let p = pos[s];
        let prev_val = prev_obj
            .and_then(|m| m.get(*host))
            .filter(|v| v.is_null() || v.is_string())
            .cloned()
            .unwrap_or(Value::Null);
        if p == items.len() {
            let end = (list["pageInfo"]["hasNextPage"] == true)
                .then(|| list["pageInfo"]["endCursor"].as_str())
                .flatten()
                .filter(|c| !c.is_empty() && Some(*c) != *prev);
            if let Some(ec) = end {
                next.insert((*host).into(), Value::String(ec.into()));
            }
            made_progress = true;
        } else if let Some(ec) = (0..p)
            .rev()
            .find_map(|i| items[i].cursor.filter(|c| Some(*c) != *prev))
        {
            next.insert((*host).into(), Value::String(ec.into()));
            made_progress = true;
        } else {
            next.insert((*host).into(), prev_val);
        }
    }

    if !made_progress {
        next.clear();
    }

    let more = !next.is_empty();
    let end_cursor = more.then(|| Value::Object(next).to_string());
    json!({"nodes": nodes, "pageInfo": {"hasNextPage": more, "endCursor": end_cursor}})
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
    let sha = pr["headRefOid"]
        .as_str()
        .map(str::trim)
        .filter(|s| matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit()));
    let commit = &pr["commits"]["nodes"][0]["commit"];
    let rollup_ok = commit.get("oid").is_none_or(|o| {
        o.as_str()
            .zip(sha)
            .is_some_and(|(o, h)| h.eq_ignore_ascii_case(o.trim()))
    });
    json!({"number": pr["number"], "ref": pr_ref(pr), "title": pr["title"], "url": pr["url"], "state": pr["state"].as_str().map(str::to_lowercase), "draft": pr["isDraft"],
        "head": pr["headRefName"], "sha": sha.map(str::to_ascii_lowercase), "base": pr["baseRefName"], "checks": rollup_ok.then(|| commit["statusCheckRollup"]["state"].as_str()).flatten().map(str::to_lowercase),
        "mergeable": match pr["mergeable"].as_str() { Some("MERGEABLE") => Some(true), Some("CONFLICTING") => Some(false), _ => None }, "mergeState": pr["mergeStateStatus"].as_str().filter(|_| pr["state"] == "OPEN").map(str::to_lowercase),
        "review": pr["reviewDecision"].as_str().map(str::to_lowercase), "unresolved": open_threads(pr), "author": pr["author"]["login"], "additions": pr["additions"], "deletions": pr["deletions"],
        "mergedAtMs": pr["mergedAt"].as_str().and_then(iso_ms), "createdAtMs": pr["createdAt"].as_str().and_then(iso_ms), "updatedAtMs": pr["updatedAt"].as_str().and_then(iso_ms)})
}
