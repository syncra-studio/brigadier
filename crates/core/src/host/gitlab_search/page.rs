//! Multi-stream GitLab MR fetching, deduplication, deterministic k-way merge, and cursors [D1030].

use super::super::GH_SECS;
use super::super::cache;
use super::super::gitlab::glab_json;
use super::{PAGE, mr_identity, search_node};
use brigadier_frames::system::iso_ms;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::fmt::Write;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

const MAX_CONCURRENT: usize = 6;
const CURSOR_PREFIX: &str = "v1:";
const MAX_CURSOR_SEEN: usize = 512;

pub(super) struct CursorState {
    pub(super) streams: Vec<(usize, usize)>,
    pub(super) seen: Vec<u64>,
}

pub(super) struct StreamPlan {
    pub(super) host: String,
    pub(super) endpoint: String,
    pub(super) input_state: (usize, usize),
}

pub(super) enum QueryPlan {
    Empty,
    Error(String),
    Streams {
        order_by: &'static str,
        ascending: bool,
        streams: Vec<StreamPlan>,
        prior_seen: Vec<u64>,
    },
}

enum StreamOutcome {
    Exhausted,
    Failed(String),
    Ok(Vec<Value>),
}

struct FetchJob {
    query_idx: usize,
    stream_idx: usize,
    host: String,
    endpoint: String,
}

struct PreparedItem {
    sort_ts: u64,
    key: String,
    hash: u64,
    node: Value,
}

fn key_hash(key: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in key.as_bytes() {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x100000001b3);
    }
    // SplitMix64 finalizer for uniform avalanche on sequential MR identities.
    h ^= h >> 30;
    h = h.wrapping_mul(0xbf58476d1ce4e5b9);
    h ^= h >> 27;
    h = h.wrapping_mul(0x94d049bb133111eb);
    h ^ (h >> 31)
}

fn push_base36(out: &mut String, mut n: u64) {
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut buf = [0u8; 13];
    let mut i = buf.len();
    loop {
        i -= 1;
        buf[i] = DIGITS[(n % 36) as usize];
        n /= 36;
        if n == 0 {
            break;
        }
    }
    if let Ok(s) = std::str::from_utf8(&buf[i..]) {
        out.push_str(s);
    }
}

pub(super) fn parse_cursor(after: Option<&str>, streams: usize) -> Result<CursorState, String> {
    let bad = || "Refresh pull requests to load more.".to_string();
    let Some(raw) = after else {
        return Ok(CursorState {
            streams: vec![(1, 0); streams],
            seen: Vec::new(),
        });
    };
    if let Some(rest) = raw.strip_prefix(CURSOR_PREFIX) {
        let (state_part, seen_part) = rest.split_once(';').unwrap_or((rest, ""));
        let parts: Vec<&str> = if state_part.is_empty() {
            Vec::new()
        } else {
            state_part.split(',').collect()
        };
        if parts.len() != streams {
            return Err(bad());
        }
        let mut out = Vec::with_capacity(streams);
        for part in parts {
            if part == "0" {
                out.push((0, 0));
            } else if let Some((p, s)) = part.split_once(':')
                && let (Ok(page), Ok(skip)) = (p.parse::<usize>(), s.parse::<usize>())
                && page >= 1
            {
                out.push((page, skip));
            } else {
                return Err(bad());
            }
        }
        let (mut seen, mut dedup) = (Vec::new(), HashSet::new());
        if !seen_part.is_empty() {
            for tok in seen_part.split(',') {
                let h = u64::from_str_radix(tok, 36).map_err(|_| bad())?;
                if dedup.insert(h) {
                    seen.push(h);
                }
            }
        }
        return Ok(CursorState { streams: out, seen });
    }
    // Accept legacy single-stream cursors ("2", "p1:5") when there is only one stream.
    if streams == 1 {
        let rest = raw.strip_prefix('p').unwrap_or(raw);
        let parsed = if let Some((p, idx)) = rest.split_once(':') {
            p.parse::<usize>()
                .ok()
                .filter(|&page| page >= 1)
                .zip(idx.parse::<usize>().ok().and_then(|i| i.checked_add(1)))
        } else {
            rest.parse::<usize>()
                .ok()
                .filter(|&page| page >= 1)
                .map(|page| (page, 0))
        };
        if let Some(state) = parsed {
            return Ok(CursorState {
                streams: vec![state],
                seen: Vec::new(),
            });
        }
    }
    Err(bad())
}

fn encode_cursor(states: &[(usize, usize)], seen: &[u64]) -> String {
    let mut out = String::from(CURSOR_PREFIX);
    for (i, &(page, skip)) in states.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        if page == 0 {
            out.push('0');
        } else {
            let _ = write!(out, "{page}:{skip}");
        }
    }
    if !seen.is_empty() && states.iter().any(|&(page, _)| page >= 1) {
        let start = seen.len().saturating_sub(MAX_CURSOR_SEEN);
        out.push(';');
        for (i, &h) in seen[start..].iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            push_base36(&mut out, h);
        }
    }
    out
}

fn empty_page() -> Value {
    json!({"nodes": [], "edges": [], "pageInfo": {"hasNextPage": false, "endCursor": null}})
}

fn push_unique(list: &mut Vec<String>, msg: String) {
    if !msg.is_empty() && !list.contains(&msg) {
        list.push(msg);
    }
}

fn run_fetch(
    job: &FetchJob,
    host_aborts: &Mutex<HashMap<String, String>>,
) -> Result<Vec<Value>, String> {
    let host_key = job.host.to_ascii_lowercase();
    if let Some(why) = host_aborts
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&host_key)
        .cloned()
    {
        return Err(why);
    }
    match glab_json(&job.host, "GET", &job.endpoint, None, GH_SECS) {
        Ok(val) => match val.as_array() {
            Some(arr) => Ok(arr.clone()),
            None => Err("Unexpected response from GitLab.".into()),
        },
        Err(e) => {
            if cache::is_rate_limit(&e) || cache::is_unauthorized(&e, 0) {
                host_aborts
                    .lock()
                    .unwrap_or_else(|err| err.into_inner())
                    .entry(host_key)
                    .or_insert_with(|| e.clone());
            }
            Err(e)
        }
    }
}

fn merge_streams(
    streams: &[StreamPlan],
    outcomes: &[StreamOutcome],
    order_by: &str,
    ascending: bool,
    prior_seen: &[u64],
) -> (Value, usize) {
    let n = streams.len();
    let mut prepared: Vec<Vec<PreparedItem>> = Vec::with_capacity(n);
    let mut pos: Vec<usize> = Vec::with_capacity(n);
    let mut raw_lens: Vec<usize> = Vec::with_capacity(n);
    let mut has_more: Vec<bool> = Vec::with_capacity(n);
    let mut succeeded: Vec<bool> = Vec::with_capacity(n);

    for (plan, outcome) in streams.iter().zip(outcomes.iter()) {
        match outcome {
            StreamOutcome::Ok(arr) => {
                let raw_len = arr.len();
                let skip = plan.input_state.1.min(raw_len);
                let items = arr
                    .iter()
                    .skip(skip)
                    .map(|mr| {
                        let key = mr_identity(mr);
                        let hash = key_hash(&key);
                        PreparedItem {
                            sort_ts: mr[order_by].as_str().and_then(iso_ms).unwrap_or(0),
                            key,
                            hash,
                            node: search_node(mr),
                        }
                    })
                    .collect();
                prepared.push(items);
                pos.push(skip);
                raw_lens.push(raw_len);
                has_more.push(raw_len >= PAGE);
                succeeded.push(true);
            }
            StreamOutcome::Exhausted | StreamOutcome::Failed(_) => {
                prepared.push(Vec::new());
                pos.push(0);
                raw_lens.push(0);
                has_more.push(false);
                succeeded.push(false);
            }
        }
    }

    let start_skips = pos.clone();
    let snapshot = |pos: &[usize]| -> Vec<(usize, usize)> {
        (0..n)
            .map(|s| {
                let (page, _) = streams[s].input_state;
                if !succeeded[s] {
                    return streams[s].input_state;
                }
                if pos[s] < raw_lens[s] {
                    (page, pos[s])
                } else if has_more[s] {
                    (page + 1, 0)
                } else {
                    (0, 0)
                }
            })
            .collect()
    };

    let mut seen: HashSet<u64> = prior_seen.iter().copied().collect();
    let mut seen_order: Vec<u64> = prior_seen.to_vec();
    let mut nodes: Vec<Value> = Vec::new();
    let mut edge_states: Vec<(Vec<(usize, usize)>, usize)> = Vec::new();
    let mut hit_watermark = false;

    loop {
        let mut best: Option<usize> = None;
        for s in 0..n {
            let local = pos[s] - start_skips[s];
            if local >= prepared[s].len() {
                continue;
            }
            best = match best {
                None => Some(s),
                Some(b) => {
                    let a_item = &prepared[s][local];
                    let b_item = &prepared[b][pos[b] - start_skips[b]];
                    let ts_ord = a_item.sort_ts.cmp(&b_item.sort_ts);
                    let ts_ord = if ascending { ts_ord } else { ts_ord.reverse() };
                    let ord = ts_ord
                        .then_with(|| a_item.key.cmp(&b_item.key))
                        .then_with(|| s.cmp(&b));
                    if ord.is_lt() { Some(s) } else { Some(b) }
                }
            };
        }
        let Some(s) = best else {
            break;
        };
        let local = pos[s] - start_skips[s];
        let hash = prepared[s][local].hash;
        if seen.contains(&hash) {
            pos[s] += 1;
            if let Some(last) = edge_states.last_mut() {
                last.0 = snapshot(&pos);
            }
            if pos[s] == raw_lens[s] && has_more[s] && !nodes.is_empty() {
                hit_watermark = true;
            }
            continue;
        }
        if hit_watermark {
            break;
        }
        seen.insert(hash);
        seen_order.push(hash);
        let node = prepared[s][local].node.take();
        pos[s] += 1;
        nodes.push(node);
        edge_states.push((snapshot(&pos), seen_order.len()));
        if pos[s] == raw_lens[s] && has_more[s] {
            hit_watermark = true;
        }
    }

    let final_state = snapshot(&pos);
    let has_next = (0..n).any(|s| succeeded[s] && final_state[s].0 >= 1);
    let edges: Vec<Value> = edge_states
        .iter()
        .map(|(st, seen_len)| json!({"cursor": encode_cursor(st, &seen_order[..*seen_len])}))
        .collect();
    let count = nodes.len();
    let page_val = json!({
        "nodes": nodes,
        "edges": edges,
        "pageInfo": {
            "hasNextPage": has_next,
            "endCursor": has_next.then(|| encode_cursor(&final_state, &seen_order))
        }
    });
    (page_val, count)
}

pub(super) fn execute_plans(plans: Vec<QueryPlan>) -> Result<(Value, Option<String>), String> {
    let mut jobs: Vec<FetchJob> = Vec::new();
    let mut outcomes: Vec<Vec<StreamOutcome>> = Vec::with_capacity(plans.len());
    for (qi, plan) in plans.iter().enumerate() {
        match plan {
            QueryPlan::Streams { streams, .. } => {
                let mut q_outcomes = Vec::with_capacity(streams.len());
                for (si, st) in streams.iter().enumerate() {
                    q_outcomes.push(StreamOutcome::Exhausted);
                    if st.input_state.0 >= 1 {
                        jobs.push(FetchJob {
                            query_idx: qi,
                            stream_idx: si,
                            host: st.host.clone(),
                            endpoint: st.endpoint.clone(),
                        });
                    }
                }
                outcomes.push(q_outcomes);
            }
            QueryPlan::Empty | QueryPlan::Error(_) => outcomes.push(Vec::new()),
        }
    }

    let host_aborts: Mutex<HashMap<String, String>> = Mutex::new(HashMap::new());
    let results: Vec<Result<Vec<Value>, String>> = if jobs.len() <= 1 {
        jobs.iter()
            .map(|job| run_fetch(job, &host_aborts))
            .collect()
    } else {
        type Slot = Option<Result<Vec<Value>, String>>;
        let slots: Mutex<Vec<Slot>> = Mutex::new((0..jobs.len()).map(|_| None).collect());
        let cursor = AtomicUsize::new(0);
        let workers = jobs.len().min(MAX_CONCURRENT);
        thread::scope(|s| {
            for _ in 0..workers {
                let (jobs, host_aborts, slots, cursor) = (&jobs, &host_aborts, &slots, &cursor);
                s.spawn(move || {
                    loop {
                        let idx = cursor.fetch_add(1, Ordering::Relaxed);
                        let Some(job) = jobs.get(idx) else {
                            break;
                        };
                        let res = run_fetch(job, host_aborts);
                        slots.lock().unwrap_or_else(|e| e.into_inner())[idx] = Some(res);
                    }
                });
            }
        });
        slots
            .into_inner()
            .unwrap_or_else(|e| e.into_inner())
            .into_iter()
            .map(|slot| slot.unwrap_or_else(|| Err("The search stopped.".into())))
            .collect()
    };

    for (job, res) in jobs.into_iter().zip(results) {
        outcomes[job.query_idx][job.stream_idx] = match res {
            Ok(arr) => StreamOutcome::Ok(arr),
            Err(e) => StreamOutcome::Failed(e),
        };
    }

    let mut data = json!({});
    let mut errors: Vec<String> = Vec::new();
    let mut ok_count = 0usize;
    let total = plans.len();
    for (i, plan) in plans.into_iter().enumerate() {
        match plan {
            QueryPlan::Empty => {
                ok_count += 1;
                data[format!("l{i}")] = empty_page();
            }
            QueryPlan::Error(e) => {
                data[format!("e{i}")] = e.clone().into();
                push_unique(&mut errors, e);
            }
            QueryPlan::Streams {
                order_by,
                ascending,
                streams,
                prior_seen,
            } => {
                let q_outcomes = std::mem::take(&mut outcomes[i]);
                let mut q_errors: Vec<String> = Vec::new();
                let mut active_total = 0usize;
                let mut active_ok = 0usize;
                for (st, out) in streams.iter().zip(q_outcomes.iter()) {
                    if st.input_state.0 >= 1 {
                        active_total += 1;
                    }
                    match out {
                        StreamOutcome::Ok(_) => active_ok += 1,
                        StreamOutcome::Failed(e) => push_unique(&mut q_errors, e.clone()),
                        StreamOutcome::Exhausted => {}
                    }
                }
                if active_total > 0 && active_ok == 0 {
                    let e = q_errors.join("\n");
                    data[format!("e{i}")] = e.clone().into();
                    push_unique(&mut errors, e);
                    continue;
                }
                let (page_val, count) =
                    merge_streams(&streams, &q_outcomes, order_by, ascending, &prior_seen);
                if !q_errors.is_empty() {
                    let e = q_errors.join("\n");
                    data[format!("e{i}")] = e.clone().into();
                    push_unique(&mut errors, e);
                    if count == 0 {
                        continue;
                    }
                }
                ok_count += 1;
                data[format!("l{i}")] = page_val;
            }
        }
    }
    if ok_count == 0 && total > 0 {
        return Err(errors.join("\n"));
    }
    Ok((data, (!errors.is_empty()).then(|| errors.join("\n"))))
}
