//! Deterministic multi-source pagination, bounded empty-page scanning, and cursor encoding for
//! Bitbucket Cloud PR search [D1030].

use super::super::GH_SECS;
use super::super::bitbucket_auth::{BbAuth, api_json};
use super::super::query::SearchQuery;
use super::filter::{EffectiveSort, Identity, matches_query, search_node};
use brigadier_frames::system::iso_ms;
use serde_json::{Value, json};
use std::cmp::Ordering;
use std::collections::{BTreeMap, HashSet, VecDeque};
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
    pub(super) per_source_page: bool,
}

struct MatchedItem {
    node: Value,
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

fn bad_cursor() -> String {
    "Refresh pull requests to load more.".to_string()
}

fn parse_cursors(after: Option<&str>, keys: &[String]) -> Result<Vec<Pos>, String> {
    let Some(raw) = after else {
        return Ok(vec![Some((1, 0)); keys.len()]);
    };
    let body = raw.strip_prefix("v2:").ok_or_else(bad_cursor)?;
    let parsed: Value = serde_json::from_str(body).map_err(|_| bad_cursor())?;
    let map = parsed.as_object().ok_or_else(bad_cursor)?;
    if map.len() != keys.len() {
        return Err(bad_cursor());
    }
    let mut out = Vec::with_capacity(keys.len());
    for key in keys {
        let val = map.get(key).ok_or_else(bad_cursor)?;
        match val {
            Value::Null => out.push(None),
            Value::String(s) => {
                let (p, sk) = s.split_once(':').ok_or_else(bad_cursor)?;
                let page = p
                    .parse::<usize>()
                    .ok()
                    .filter(|&n| n >= 1)
                    .ok_or_else(bad_cursor)?;
                let skip = sk.parse::<usize>().map_err(|_| bad_cursor())?;
                out.push(Some((page, skip)));
            }
            _ => return Err(bad_cursor()),
        }
    }
    Ok(out)
}

fn encode_cursors(keys: &[String], states: &[Pos]) -> String {
    let mut map: BTreeMap<&str, Value> = BTreeMap::new();
    for (key, pos) in keys.iter().zip(states) {
        let val = match pos {
            Some((page, skip)) => Value::String(format!("{page}:{skip}")),
            None => Value::Null,
        };
        map.insert(key.as_str(), val);
    }
    format!("v2:{}", serde_json::to_string(&map).unwrap_or_default())
}

fn sort_ts(node: &Value, sort: EffectiveSort) -> (u64, &str) {
    let field = match sort {
        EffectiveSort::CreatedAsc | EffectiveSort::CreatedDesc => "createdAt",
        EffectiveSort::UpdatedAsc | EffectiveSort::UpdatedDesc => "updatedAt",
    };
    let raw = node[field].as_str().unwrap_or("");
    (iso_ms(raw).unwrap_or(0), raw)
}

fn cmp_heads(a: (&str, &MatchedItem), b: (&str, &MatchedItem), sort: EffectiveSort) -> Ordering {
    let (a_ms, a_raw) = sort_ts(&a.1.node, sort);
    let (b_ms, b_raw) = sort_ts(&b.1.node, sort);
    let ord = a_ms.cmp(&b_ms).then_with(|| a_raw.cmp(b_raw));
    let ord = match sort {
        EffectiveSort::CreatedAsc | EffectiveSort::UpdatedAsc => ord,
        EffectiveSort::CreatedDesc | EffectiveSort::UpdatedDesc => ord.reverse(),
    };
    ord.then_with(|| a.0.cmp(b.0))
        .then_with(|| a.1.seq.cmp(&b.1.seq))
}

fn pr_dedup_key(node: &Value) -> Option<String> {
    node["url"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(|s| s.trim_end_matches('/').to_ascii_lowercase())
        .or_else(|| node["number"].as_u64().map(|n| format!("#{n}")))
}

fn fetch_source_page(ctx: &SearchCtx<'_>, endpoint: &str, start: Pos) -> SourcePage {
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
        if after.is_some() {
            return EndpointOutcome {
                page: None,
                error: Some(bad_cursor()),
            };
        }
        return EndpointOutcome {
            page: Some(empty_page()),
            error: None,
        };
    }
    let keys: Vec<String> = endpoints.iter().map(|ep| ep.to_ascii_lowercase()).collect();
    let starts = match parse_cursors(after, &keys) {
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
                    let start = starts[base + offset];
                    (start, s.spawn(move || fetch_source_page(ctx, ep, start)))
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
    let mut queues: Vec<VecDeque<MatchedItem>> = Vec::with_capacity(endpoints.len());
    let mut errs: Vec<String> = Vec::new();
    for sp in source_pages {
        cur_state.push(sp.initial_pos);
        queues.push(sp.items.into());
        if let Some(e) = sp.error
            && !errs.iter().any(|x| x == &e)
        {
            errs.push(e);
        }
    }

    let sort = EffectiveSort::from_query(ctx.parsed.sort.as_deref());
    let page_limit = if ctx.per_source_page {
        PAGE.saturating_mul(endpoints.len()).max(PAGE)
    } else {
        PAGE
    };
    let mut seen = HashSet::new();
    let mut nodes: Vec<Value> = Vec::new();
    let mut edges: Vec<Value> = Vec::new();
    while nodes.len() < page_limit {
        let Some(idx) = queues
            .iter()
            .enumerate()
            .filter_map(|(idx, q)| q.front().map(|item| (idx, item)))
            .min_by(|&(i, a), &(j, b)| {
                cmp_heads((keys[i].as_str(), a), (keys[j].as_str(), b), sort)
            })
            .map(|(idx, _)| idx)
        else {
            break;
        };
        let Some(item) = queues[idx].pop_front() else {
            break;
        };
        cur_state[idx] = item.next_pos;
        if let Some(key) = pr_dedup_key(&item.node)
            && !seen.insert(key)
        {
            continue;
        }
        nodes.push(item.node);
        edges.push(json!({"cursor": encode_cursors(&keys, &cur_state)}));
    }

    let err_msg = (!errs.is_empty()).then(|| errs.join("\n"));
    if nodes.is_empty() && err_msg.is_some() {
        return EndpointOutcome {
            page: None,
            error: err_msg,
        };
    }

    let has_next = cur_state.iter().any(Option::is_some);
    let end_cursor = has_next.then(|| encode_cursors(&keys, &cur_state));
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
