//! Regime 2: O(1) Pre-Flight Multi-Hop Retrieval (Method B v8) over local SQLite Porter FTS5.
//! Used automatically when a session's verbatim talk exceeds Regime 1 (> 300 KB, e.g. 1M–10M+
//! token chats). Zero model-written summaries: pastes verbatim log records in strict chronological
//! order with inline `USER'S EXACT WORDS` spotlighting and a 20-block TF-IDF topic map above.

use super::assemble::{assemble_section2, parse_ids, parse_more, parse_queries};
use super::fts::{SessionDb, parse_at_num};
use super::keep::TempDir;
use super::pick::HelperChoice;
use super::text::raw_terms;
use crate::adapters::Adapter;
use crate::handoff::estimate::tokens;
use crate::{Run, Spec};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

const STEP1: &str = include_str!("step1.txt");
const STEP2: &str = include_str!("step2.txt");
const STEP3: &str = include_str!("step3.txt");

const POOL_CHARS: usize = 70_000;
const HOP2_CHARS: usize = 36_000;
const WAIT: Duration = Duration::from_secs(55);

const USER_S: &[&str] = &["user"];
const WORK_S: &[&str] = &["worker", "peer", "answer"];
const AGENT_S: &[&str] = &["agent"];
const OUT_S: &[&str] = &["tool", "output", "error"];
const TALK_S: &[&str] = &["user", "answer", "agent", "worker", "peer"];

const TAIL_CHECK: &str = "\n\n--- Quick check before answering ---\n\
1. Verify whether a higher-numbered chronological entry above revised or superseded an earlier decision (newest wins) — and if the user asks what holds now/still/in the end while Section 2's newest matching entry is well before the last block of the Topic Map, run one quick 1-2 keyword `brigadier search` to confirm nothing later changed it.\n\
2. When fulfilling a task/draft/spec/request, explicitly carry over EVERY still-active concrete wish, named control, replacement, number, rule, and constraint from the `USER'S EXACT WORDS` blocks above (never omit or compress a specific detail); if any sub-part isn't fully covered above, run a short 1-3 keyword `brigadier search` first.";

pub(super) struct Retrieved {
    pub section_2: String,
    pub tail_check: &'static str,
}

fn merge_usage(dst: &mut serde_json::Map<String, Value>, src: &Value) {
    for (model, kinds) in src.as_object().into_iter().flatten() {
        for (kind, n) in kinds.as_object().into_iter().flatten() {
            let had = dst
                .get(model)
                .map_or(0, |m| m[kind].as_u64().unwrap_or(0));
            dst.entry(model.clone()).or_insert_with(|| json!({}))[kind] =
                (had + n.as_u64().unwrap_or(0)).into();
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn ask_step(
    a: &dyn Adapter,
    base_run: &Run,
    model: &str,
    effort: Option<&str>,
    dir: &Path,
    tag: &str,
    sys_prompt: &str,
    user_prompt: &str,
    until: Instant,
    stop: &AtomicBool,
    calls: &mut usize,
    by_model: &mut serde_json::Map<String, Value>,
) -> Result<String, String> {
    if stop.load(Ordering::SeqCst) {
        return Err("stopped".into());
    }
    let left = until.saturating_duration_since(Instant::now()).as_secs();
    if left == 0 {
        return Err(format!("preflight {tag}: out of time"));
    }
    let sys_file = dir.join(format!("pf-{tag}.txt"));
    std::fs::write(&sys_file, sys_prompt).map_err(|e| e.to_string())?;
    let mut r = base_run.clone();
    r.model = Some(model.to_string());
    r.effort = effort.map(String::from);
    let r = r.ruled(a.name())?;
    let Some(res) = a.ask_once(&r, &dir.join("cwd"), &sys_file, user_prompt, left, stop) else {
        return Err("adapter has no ask_once".into());
    };
    *calls += 1;
    if stop.load(Ordering::SeqCst) {
        return Err("stopped".into());
    }
    let (reply, used) = res?;
    merge_usage(by_model, &used);
    reply
}

/// Runs Regime 2 O(1) Pre-Flight Multi-Hop Retrieval (Method B v8) for `question`.
#[allow(clippy::too_many_arguments)]
pub(super) fn retrieve(
    spec: &Spec,
    a: &dyn Adapter,
    run: &Run,
    choice: &HelperChoice,
    question: &str,
    room_bytes: usize,
    room_tokens: usize,
    stop: &AtomicBool,
    row: &mut Value,
) -> Result<Retrieved, String> {
    if stop.load(Ordering::SeqCst) {
        return Err("stopped".into());
    }
    let db = SessionDb::open(spec)?;
    let tmp = TempDir::new(&spec.dir, spec.dir.join("helper-pf.tmp"))?;
    let dir = tmp.0.as_path();
    let until = Instant::now() + WAIT;
    let mut calls = 0usize;
    let mut by_model = serde_json::Map::new();

    let u1 = format!(
        "<session_topic_map>\n{}\n</session_topic_map>\n\n<new_message>\n{question}\n</new_message>",
        db.epoch_map
    );
    let r1 = ask_step(
        a,
        run,
        &choice.model,
        choice.light_effort.as_deref(),
        dir,
        "s1",
        STEP1,
        &u1,
        until,
        stop,
        &mut calls,
        &mut by_model,
    )?;
    let queries = parse_queries(&r1, question);

    // Balanced 4-bucket local Porter FTS5 search: USER 26%, WORKER/PEER/ANSWER 16%, TOOL/OUTPUT 18-30%, AGENT rest.
    let (mut user_lists, mut work_lists, mut agent_lists, mut out_lists) =
        (vec![], vec![], vec![], vec![]);
    let mut all_terms: Vec<String> = Vec::new();
    let has_out_q = queries.iter().any(|(k, _)| k == "OUT");
    for (kind, q) in queries.iter().take(14) {
        all_terms.extend(raw_terms(q));
        if matches!(kind.as_str(), "USER" | "TALK" | "ANY") {
            user_lists.push(db.search(q, Some(USER_S), None, 6, 6));
            work_lists.push(db.search(q, Some(WORK_S), None, 6, 6));
            agent_lists.push(db.search(q, Some(AGENT_S), None, 8, 8));
        }
        if matches!(kind.as_str(), "OUT" | "ANY") {
            out_lists.push(db.search(q, Some(OUT_S), None, 10, 8));
        }
    }

    let out_share = if has_out_q { 0.30 } else { 0.18 };
    let mut pool: Vec<usize> = Vec::new();
    let mut row_terms: HashMap<usize, Vec<String>> = HashMap::new();
    let mut seen_idx: HashSet<usize> = HashSet::new();
    let mut fill_bucket = |lists: &[Vec<(Vec<String>, usize)>], budget: usize| -> usize {
        let mut used = 0usize;
        let max_len = lists.iter().map(Vec::len).max().unwrap_or(0);
        for rank in 0..max_len {
            for hlist in lists {
                if let Some((qterms, idx)) = hlist.get(rank) {
                    if !seen_idx.insert(*idx) {
                        row_terms.entry(*idx).or_default().extend(qterms.clone());
                        continue;
                    }
                    let fmt = db.format_row(*idx, qterms, 920);
                    if used + fmt.len() + 2 > budget {
                        seen_idx.remove(idx);
                        continue;
                    }
                    row_terms.insert(*idx, qterms.clone());
                    pool.push(*idx);
                    used += fmt.len() + 2;
                }
            }
            if used + 400 >= budget {
                break;
            }
        }
        used
    };

    let u_used = fill_bucket(&user_lists, (POOL_CHARS as f64 * 0.26) as usize);
    let w_used = fill_bucket(&work_lists, (POOL_CHARS as f64 * 0.16) as usize);
    let o_used = fill_bucket(&out_lists, (POOL_CHARS as f64 * out_share) as usize);
    let a_used = fill_bucket(&agent_lists, POOL_CHARS.saturating_sub(u_used + w_used + o_used));
    let rem2 = POOL_CHARS.saturating_sub(u_used + w_used + o_used + a_used);
    if rem2 > 1_500 && !out_lists.is_empty() {
        fill_bucket(&out_lists, rem2);
    }

    pool.sort_unstable();
    let pool_text: String = pool
        .iter()
        .map(|&idx| {
            let t = row_terms.get(&idx).map_or(all_terms.as_slice(), Vec::as_slice);
            db.format_row(idx, t, 920)
        })
        .collect::<Vec<_>>()
        .join("\n\n");

    let u2 = format!(
        "<new_message>\n{question}\n</new_message>\n\n<candidates count=\"{}\">\n{pool_text}\n</candidates>",
        pool.len()
    );
    let r2 = ask_step(
        a,
        run,
        &choice.model,
        choice.pick_effort.as_deref(),
        dir,
        "s2",
        STEP2,
        &u2,
        until,
        stop,
        &mut calls,
        &mut by_model,
    )?;

    let mut picks = parse_ids(&r2, "PICKS", &db.by_at);
    picks.truncate(20);
    let more_cmds = parse_more(&r2);

    let mut hop2_rows: Vec<usize> = Vec::new();
    let mut hop2_seen = seen_idx.clone();
    let mut hop2_chars = 0usize;
    let mut add_hop2 = |idxs: Vec<usize>, qterms: &[String]| {
        for idx in idxs {
            if !hop2_seen.insert(idx) {
                continue;
            }
            let fmt = db.format_row(idx, qterms, 1_000);
            if hop2_chars + fmt.len() + 2 > HOP2_CHARS {
                hop2_seen.remove(&idx);
                continue;
            }
            row_terms.insert(idx, qterms.to_vec());
            hop2_rows.push(idx);
            hop2_chars += fmt.len() + 2;
        }
    };

    for cmd in &more_cmds {
        let mut parts = cmd.split_whitespace();
        let Some(op) = parts.next() else { continue };
        match op.to_ascii_uppercase().as_str() {
            "AROUND" => {
                if let Some(id) = parts.next().map(|s| s.trim_start_matches('#')) {
                    add_hop2(db.around_talk_and_raw(id, 3, 4), &all_terms);
                }
            }
            "AFTER" => {
                if let Some(id) = parts.next().map(|s| s.trim_start_matches('#')) {
                    let q: String = parts.collect::<Vec<_>>().join(" ");
                    if !q.is_empty() {
                        let after_num = parse_at_num(id);
                        let qt = raw_terms(&q);
                        for (srcs, la, lo) in [
                            (USER_S, 6usize, 6usize),
                            (WORK_S, 4, 4),
                            (AGENT_S, 8, 6),
                            (OUT_S, 4, 0),
                        ] {
                            let hits = db
                                .search(&q, Some(srcs), Some(after_num), la, lo)
                                .into_iter()
                                .map(|(_, i)| i)
                                .collect();
                            add_hop2(hits, &qt);
                        }
                    }
                }
            }
            "SEARCH" | "OUTSEARCH" => {
                let q: String = parts.collect::<Vec<_>>().join(" ");
                if !q.is_empty() {
                    let qt = raw_terms(&q);
                    for srcs in [USER_S, WORK_S, AGENT_S, OUT_S] {
                        let hits = db
                            .search(&q, Some(srcs), None, 8, 6)
                            .into_iter()
                            .map(|(_, i)| i)
                            .collect();
                        add_hop2(hits, &qt);
                    }
                }
            }
            _ => {}
        }
    }

    // Automatic pseudo-relevance AFTER check on top-2 picks + oldest early top-3 pick.
    let mut auto_ats: Vec<String> = picks.iter().take(2).cloned().collect();
    if picks.len() >= 3
        && let Some(oldest) = picks
            .iter()
            .take(3)
            .min_by_key(|x| db.pos_by_at.get(*x).copied().unwrap_or(0))
        && !auto_ats.contains(oldest)
        && db.pos_by_at.get(oldest).copied().unwrap_or(db.rows.len()) < db.rows.len() * 3 / 4
    {
        auto_ats.push(oldest.clone());
    }
    for at in &auto_ats {
        if let Some(&first) = db.by_at.get(at).and_then(|v| v.first()) {
            let dw = db.distinctive_words(&db.rows[first].body, 3);
            if dw.len() >= 2 {
                let q_auto = format!("{} {}", dw[0], dw[1]);
                let after_num = parse_at_num(at);
                for (srcs, la, lo) in [(USER_S, 4usize, 4usize), (TALK_S, 6, 4)] {
                    let hits = db
                        .search(&q_auto, Some(srcs), Some(after_num), la, lo)
                        .into_iter()
                        .map(|(_, i)| i)
                        .collect();
                    add_hop2(hits, &dw);
                }
            }
            add_hop2(db.around_talk_and_raw(at, 2, 2), &all_terms);
        }
    }

    if !hop2_rows.is_empty() {
        hop2_rows.sort_unstable();
        let h1_brief: String = picks
            .iter()
            .filter_map(|at| db.by_at.get(at)?.first().copied())
            .map(|idx| db.format_row(idx, &all_terms, 320))
            .collect::<Vec<_>>()
            .join("\n");
        let h2_text: String = hop2_rows
            .iter()
            .map(|&idx| {
                let t = row_terms.get(&idx).map_or(all_terms.as_slice(), Vec::as_slice);
                db.format_row(idx, t, 1_000)
            })
            .collect::<Vec<_>>()
            .join("\n\n");
        let u3 = format!(
            "<new_message>\n{question}\n</new_message>\n\n<hop1_picks>\n{}\n</hop1_picks>\n\n<hop2_new_entries count=\"{}\">\n{h2_text}\n</hop2_new_entries>",
            if h1_brief.is_empty() { "none" } else { &h1_brief },
            hop2_rows.len()
        );
        match ask_step(
            a,
            run,
            &choice.model,
            choice.pick_effort.as_deref(),
            dir,
            "s3",
            STEP3,
            &u3,
            until,
            stop,
            &mut calls,
            &mut by_model,
        ) {
            Ok(r3) => {
                let extra = parse_ids(&r3, "EXTRA_PICKS", &db.by_at);
                let drop_set: HashSet<String> =
                    parse_ids(&r3, "DROP", &db.by_at).into_iter().collect();
                picks.retain(|p| !drop_set.contains(p));
                for e in extra.into_iter().take(14) {
                    if !picks.contains(&e) {
                        picks.push(e);
                    }
                }
            }
            Err(_) if stop.load(Ordering::SeqCst) => return Err("stopped".into()),
            Err(_) => {}
        }
    }
    drop(tmp);

    let sec2_bytes = room_bytes.saturating_sub(TAIL_CHECK.len());
    let sec2_tokens = room_tokens.saturating_sub(tokens(TAIL_CHECK));
    let (section_2, pasted) = assemble_section2(
        &db,
        &picks,
        &row_terms,
        &all_terms,
        &spec.id,
        sec2_bytes,
        sec2_tokens,
    );

    row["mode"] = "preflight-v8".into();
    row["calls"] = calls.into();
    row["uncounted_calls"] = 0.into();
    row["picked"] = picks.len().into();
    row["pasted"] = pasted.into();
    row["by_model"] = by_model.into();
    row["lost_calls"] = json!([]);

    Ok(Retrieved {
        section_2,
        tail_check: TAIL_CHECK,
    })
}
