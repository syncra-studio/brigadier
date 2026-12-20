//! Deterministic multi-source pagination, bounded empty-page scanning, and cursor encoding for
//! Bitbucket Cloud PR search [D1030].

use super::super::GH_SECS;
use super::super::bitbucket_auth::{BbAuth, api_json};
use super::super::query::SearchQuery;
use super::filter::{Identity, matches_query, search_node};
use crate::adapters::iso_ms;
use serde_json::{Value, json};
use std::cmp::Ordering;
use std::collections::HashSet;
use std::thread;

pub(super) const PAGE: usize = 30;
/// Bitbucket Cloud caps `/pullrequests` at `pagelen=50`.
pub(super) const FETCH_PAGE_LEN: usize = 50;
/// Bounded pages scanned per source per call to skip filtered-empty pages without excessive reads.
const MAX_SCAN_PAGES: usize = 4;
pub(super) const MAX_CONCURRENT: usize = 6;

pub(super) type Pos = Option<(usize, usize)>;

pub(super) struct SearchCtx<'a> {
    pub(super) auth: &'a BbAuth,
    pub(super) host: &'a str,
    pub(super) base_qs: &'a str,
    pub(super) parsed: &'a SearchQuery,
    pub(super) id: &'a Identity,
    pub(super) skip_author_check: bool,
}

struct MatchedItem {
    node: Value,
    source_idx: usize,
    seq: usize,
    next_pos: Pos,
}

struct SourcePage {
    items: Vec<MatchedItem>,
    initial_pos: Pos,
    error: Option<String>,
}

pub(super) struct EndpointOutcome {
    pub(super) page: Option<Value>,
    pub(super) error: Option<String>,
}

pub(super) fn empty_page() -> Value {
    json!({
        "nodes": [],
        "edges": [],
        "pageInfo": {
            "hasNextPage": false,
            "endCursor": null
        }
    })
}

pub(super) fn dedup_paths(paths: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in paths {
        let clean = raw.trim().trim_matches('/');
        if clean.is_empty() {
            continue;
        }
        if seen.insert(clean.to_ascii_lowercase()) {
            out.push(clean.to_string());
        }
    }
    out
}

fn parse_legacy_cursor(s: &str) -> Option<(usize, usize)> {
    let rest = s.strip_prefix('p').unwrap_or(s);
    if let Some((p, idx)) = rest.split_once(':') {
        let page = p.parse::<usize>().ok().filter(|&n| n >= 1)?;
        let skip = idx.parse::<usize>().ok()?.checked_add(1)?;
        return Some((page, skip));
    }
    let page = rest.parse::<usize>().ok().filter(|&n| n >= 1)?;
    Some((page, 0))
}

fn parse_cursors(after: Option<&str>, count: usize) -> Result<Vec<Pos>, String> {
    if count == 0 {
        return Ok(Vec::new());
    }
    let Some(raw) = after else {
        return Ok(vec![Some((1, 0)); count]);
    };
    let bad = || "Refresh pull requests to load more.".to_string();
    if let Some(body) = raw.strip_prefix("v1:") {
        let parts: Vec<&str> = body.split(',').collect();
        if parts.len() != count {
            return Err(bad());
        }
        let mut out = Vec::with_capacity(count);
        for part in parts {
            if part == "0" {
                out.push(None);
                continue;
            }
            let (p, s) = part.split_once(':').ok_or_else(bad)?;
            let page = p
                .parse::<usize>()
                .ok()
                .filter(|&n| n >= 1)
                .ok_or_else(bad)?;
            let skip = s.parse::<usize>().map_err(|_| bad())?;
            out.push(Some((page, skip)));
        }
        return Ok(out);
    }
    if count == 1
        && let Some(pos) = parse_legacy_cursor(raw)
    {
        return Ok(vec![Some(pos)]);
    }
    Err(bad())
}

fn encode_cursors(states: &[Pos]) -> String {
    let body: Vec<String> = states
        .iter()
        .map(|s| match s {
            Some((page, skip)) => format!("{page}:{skip}"),
            None => "0".to_string(),
        })
        .collect();
    format!("v1:{}", body.join(","))
}

fn advance_pos(cur: &mut Pos, next: Pos) {
    match (*cur, next) {
        (None, _) => {}
        (Some(_), None) => *cur = None,
        (Some(c), Some(n)) if n > c => *cur = Some(n),
        _ => {}
    }
}

fn sort_key(node: &Value, by: &str) -> u64 {
    match by {
        "created" => node["createdAt"].as_str().and_then(iso_ms).unwrap_or(0),
        "comments" | "interactions" => node["comments"]["totalCount"].as_u64().unwrap_or(0),
        "reactions" => 0,
        _ => node["updatedAt"].as_str().and_then(iso_ms).unwrap_or(0),
    }
}

fn tie_timestamp<'a>(node: &'a Value, by: &str) -> &'a str {
    match by {
        "created" => node["createdAt"].as_str().unwrap_or(""),
        _ => node["updatedAt"].as_str().unwrap_or(""),
    }
}

fn cmp_items(a: &MatchedItem, b: &MatchedItem, sort: Option<&str>) -> Ordering {
    let raw = sort.unwrap_or("updated-desc");
    let ascending = raw.ends_with("-asc");
    let by = raw
        .strip_suffix("-asc")
        .or_else(|| raw.strip_suffix("-desc"))
        .unwrap_or(raw);
    if by == "relevance" {
        return a
            .seq
            .cmp(&b.seq)
            .then_with(|| a.source_idx.cmp(&b.source_idx));
    }
    let primary = sort_key(&a.node, by).cmp(&sort_key(&b.node, by));
    let ord = if ascending {
        primary
    } else {
        primary.reverse()
    };
    ord.then_with(|| {
        let ts = tie_timestamp(&a.node, by).cmp(tie_timestamp(&b.node, by));
        if ascending { ts } else { ts.reverse() }
    })
    .then_with(|| a.source_idx.cmp(&b.source_idx))
    .then_with(|| a.seq.cmp(&b.seq))
}

fn pr_dedup_key(node: &Value) -> Option<String> {
    node["url"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(|s| s.trim_end_matches('/').to_ascii_lowercase())
        .or_else(|| node["number"].as_u64().map(|n| format!("#{n}")))
}

fn fetch_source_page(
    ctx: &SearchCtx<'_>,
    endpoint: &str,
    source_idx: usize,
    start: Pos,
) -> SourcePage {
    let Some((mut bb_page, mut skip)) = start else {
        return SourcePage {
            items: Vec::new(),
            initial_pos: None,
            error: None,
        };
    };
    let mut collected: Vec<(Value, usize, usize)> = Vec::new();
    let mut pages_fetched = 0usize;
    let mut source_has_more = false;
    let mut next_unfetched_page = bb_page;
    let mut err_resume: Pos = Some((bb_page, skip));
    let mut error = None;

    while collected.len() < PAGE && pages_fetched < MAX_SCAN_PAGES {
        let path = format!("{endpoint}?{}&page={bb_page}", ctx.base_qs);
        match api_json(ctx.auth, ctx.host, "GET", &path, None, GH_SECS) {
            Ok(val) => {
                pages_fetched += 1;
                let page_has_next = val["next"].is_string();
                let mut match_idx = 0usize;
                for bb in val["values"].as_array().into_iter().flatten() {
                    if matches_query(bb, ctx.parsed, ctx.id, ctx.skip_author_check) {
                        if match_idx >= skip {
                            collected.push((search_node(bb), bb_page, match_idx));
                        }
                        match_idx += 1;
                    }
                }
                skip = 0;
                source_has_more = page_has_next;
                next_unfetched_page = bb_page + 1;
                err_resume = Some((next_unfetched_page, 0));
                if !page_has_next {
                    break;
                }
                bb_page += 1;
            }
            Err(e) => {
                error = Some(e);
                source_has_more = true;
                break;
            }
        }
    }

    if collected.is_empty() {
        let initial_pos = if error.is_some() {
            err_resume
        } else if source_has_more {
            Some((next_unfetched_page, 0))
        } else {
            None
        };
        return SourcePage {
            items: Vec::new(),
            initial_pos,
            error,
        };
    }

    let initial_pos = Some((collected[0].1, collected[0].2));
    let len = collected.len();
    let mut items = Vec::with_capacity(len);
    for seq in 0..len {
        let next_pos = if seq + 1 < len {
            Some((collected[seq + 1].1, collected[seq + 1].2))
        } else if source_has_more {
            Some((next_unfetched_page, 0))
        } else {
            None
        };
        items.push(MatchedItem {
            node: collected[seq].0.take(),
            source_idx,
            seq,
            next_pos,
        });
    }
    SourcePage {
        items,
        initial_pos,
        error,
    }
}

pub(super) fn search_endpoints(
    ctx: &SearchCtx<'_>,
    endpoints: &[String],
    after: Option<&str>,
) -> EndpointOutcome {
    if endpoints.is_empty() {
        return EndpointOutcome {
            page: Some(empty_page()),
            error: None,
        };
    }
    let starts = match parse_cursors(after, endpoints.len()) {
        Ok(s) => s,
        Err(why) => {
            return EndpointOutcome {
                page: None,
                error: Some(why),
            };
        }
    };

    let source_pages: Vec<SourcePage> = thread::scope(|s| {
        let mut out = Vec::with_capacity(endpoints.len());
        for (chunk_idx, chunk) in endpoints.chunks(MAX_CONCURRENT).enumerate() {
            let base = chunk_idx * MAX_CONCURRENT;
            let handles: Vec<_> = chunk
                .iter()
                .enumerate()
                .map(|(offset, ep)| {
                    let idx = base + offset;
                    let start = starts[idx];
                    (
                        start,
                        s.spawn(move || fetch_source_page(ctx, ep, idx, start)),
                    )
                })
                .collect();
            for (start, h) in handles {
                out.push(h.join().unwrap_or_else(|_| SourcePage {
                    items: Vec::new(),
                    initial_pos: start,
                    error: Some("The Bitbucket search stopped.".into()),
                }));
            }
        }
        out
    });

    let mut cur_state: Vec<Pos> = Vec::with_capacity(endpoints.len());
    let mut all_items: Vec<MatchedItem> = Vec::new();
    let mut errs: Vec<String> = Vec::new();
    for sp in source_pages {
        cur_state.push(sp.initial_pos);
        all_items.extend(sp.items);
        if let Some(e) = sp.error
            && !errs.iter().any(|x| x == &e)
        {
            errs.push(e);
        }
    }

    all_items.sort_by(|a, b| cmp_items(a, b, ctx.parsed.sort.as_deref()));

    let mut seen = HashSet::new();
    let mut nodes: Vec<Value> = Vec::new();
    let mut edges: Vec<Value> = Vec::new();
    for item in all_items {
        if nodes.len() == PAGE {
            break;
        }
        advance_pos(&mut cur_state[item.source_idx], item.next_pos);
        if let Some(key) = pr_dedup_key(&item.node)
            && !seen.insert(key)
        {
            continue;
        }
        nodes.push(item.node);
        edges.push(json!({"cursor": encode_cursors(&cur_state)}));
    }

    let err_msg = (!errs.is_empty()).then(|| errs.join("\n"));
    if nodes.is_empty() && err_msg.is_some() {
        return EndpointOutcome {
            page: None,
            error: err_msg,
        };
    }

    let has_next = cur_state.iter().any(Option::is_some);
    let end_cursor = has_next.then(|| encode_cursors(&cur_state));
    EndpointOutcome {
        page: Some(json!({
            "nodes": nodes,
            "edges": edges,
            "pageInfo": {
                "hasNextPage": has_next,
                "endCursor": end_cursor
            }
        })),
        error: err_msg,
    }
}
