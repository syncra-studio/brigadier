//! Boundary-safe response parsing and 3-pass chronological verbatim assembly for Regime 2.

use super::fts::{SessionDb, is_user};
use crate::handoff::estimate::tokens;
use std::collections::{BTreeMap, HashMap};

const SEC2_CAP_CHARS: usize = 40_000;

/// UTF-8-safe ASCII case-insensitive prefix strip (never panics on multibyte Unicode).
fn strip_prefix_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    let head = s.get(..prefix.len())?;
    head.eq_ignore_ascii_case(prefix)
        .then(|| &s[prefix.len()..])
}

/// Parses frame IDs (preserving `i<n>` inherited fork prefixes!) validated against `valid`.
pub(super) fn parse_ids(text: &str, key: &str, valid: &HashMap<String, Vec<usize>>) -> Vec<String> {
    let prefix = format!("{key}:");
    let mut out = Vec::new();
    for line in text.lines() {
        let s = line.trim();
        if let Some(rest) = strip_prefix_ci(s, &prefix) {
            let val = rest.trim();
            if strip_prefix_ci(val, "none").is_some() {
                return vec![];
            }
            for tok in val.split(|c: char| !c.is_ascii_alphanumeric()) {
                if !tok.is_empty() && valid.contains_key(tok) && !out.iter().any(|x| x == tok) {
                    out.push(tok.to_string());
                }
            }
            break;
        }
    }
    out
}

pub(super) fn parse_queries(r1: &str, question: &str) -> Vec<(String, String)> {
    let mut queries = Vec::new();
    for line in r1.lines() {
        let Some(rest) = strip_prefix_ci(line.trim(), "QUERY:") else {
            continue;
        };
        if let Some((kind, q)) = rest.trim().split_once(':') {
            let k = kind.trim().to_ascii_uppercase();
            let q = q.trim();
            if matches!(k.as_str(), "ANY" | "TALK" | "USER" | "OUT") && !q.is_empty() {
                queries.push((k, q.to_string()));
            }
        }
    }
    if queries.is_empty() {
        queries.push(("ANY".into(), question.to_string()));
    }
    queries
}

pub(super) fn parse_more(r2: &str) -> Vec<String> {
    let mut more_cmds = Vec::new();
    let mut in_more = false;
    for line in r2.lines() {
        let s = line.trim();
        if let Some(rest) = strip_prefix_ci(s, "MORE:") {
            let rest = rest.trim();
            if strip_prefix_ci(rest, "none").is_some() {
                break;
            }
            in_more = true;
            if !rest.is_empty() && !rest.starts_with('(') {
                more_cmds.push(rest.to_string());
            }
            continue;
        }
        if in_more && !s.is_empty() && !s.starts_with('(') {
            more_cmds.push(s.to_string());
        }
    }
    more_cmds.truncate(4);
    // Prioritize AFTER commands first so later revisions are never trimmed by HOP2_CHARS.
    more_cmds.sort_by_key(|c| {
        if c.split_whitespace()
            .next()
            .is_some_and(|w| w.eq_ignore_ascii_case("AFTER"))
        {
            0
        } else {
            1
        }
    });
    more_cmds
}

/// 3-pass chronological verbatim assembly: Picks -> ±2 talk neighbours -> ±1 raw neighbours,
/// strictly bounded within both `room_bytes` and `room_tokens` (including topic map and header).
pub(super) fn assemble_section2(
    db: &SessionDb,
    picks: &[String],
    row_terms: &HashMap<usize, Vec<String>>,
    all_terms: &[String],
    sid: &str,
    room_bytes: usize,
    room_tokens: usize,
) -> (String, usize) {
    let header = format!(
        "\n--- Session topic map by time block (distinctive words, oldest to newest) ---\n\
         {}\n\n\
         === 2. RETRIEVED ORIGINAL MESSAGES & TOOL OUTPUTS (VERBATIM, OLDEST FIRST) ===\n\
         Exact older records from this session retrieved for the current message in strict chronological order \
         (where two disagree, the higher frame # / newest entry ALWAYS wins). User messages are spotlighted inline \
         as `USER'S EXACT WORDS`. Not all records are pasted; search any missing detail or tool output with \
         `brigadier search \"<1-3 words>\" --in {sid}` (keep queries to 1-3 keywords; add `--from user|worker|output` as needed).\n\n",
        db.epoch_map
    );
    let body_budget = SEC2_CAP_CHARS.min(room_bytes.saturating_sub(header.len() + 4));
    let tok_budget = room_tokens.saturating_sub(tokens(&header) + 16);
    let mut selected: BTreeMap<usize, String> = BTreeMap::new();
    let (mut used_out, mut used_tok) = (0usize, 0usize);
    let mut add_out = |sel: &mut BTreeMap<usize, String>, idx: usize, max_other: usize| {
        if sel.contains_key(&idx) {
            return;
        }
        let r = &db.rows[idx];
        if !is_user(&r.src) && r.body.len() > max_other {
            return;
        }
        let t = row_terms.get(&idx).map_or(all_terms, Vec::as_slice);
        let v = db.format_verbatim(idx, t);
        let v_tok = tokens(&v) + 1;
        if used_out + v.len() + 2 > body_budget || used_tok + v_tok > tok_budget {
            return;
        }
        used_out += v.len() + 2;
        used_tok += v_tok;
        sel.insert(idx, v);
    };

    for at in picks {
        for &idx in db.by_at.get(at).into_iter().flatten() {
            add_out(&mut selected, idx, usize::MAX);
        }
    }
    for at in picks {
        let Some(&pos) = db.pos_by_at.get(at) else {
            continue;
        };
        if !db.talk_indices.is_empty() {
            let tpos = db.row_to_talk[pos];
            for d in [1usize, 2] {
                if tpos + d < db.talk_indices.len() {
                    add_out(&mut selected, db.talk_indices[tpos + d], 2_600);
                }
                if let Some(prev) = tpos.checked_sub(d) {
                    add_out(&mut selected, db.talk_indices[prev], 2_600);
                }
            }
        }
    }
    for at in picks {
        let Some(&pos) = db.pos_by_at.get(at) else {
            continue;
        };
        if let Some(prev) = pos.checked_sub(1) {
            add_out(&mut selected, prev, 1_800);
        }
        if pos + 1 < db.rows.len() {
            add_out(&mut selected, pos + 1, 1_800);
        }
    }

    let mut backfilled = false;
    if selected.is_empty() && !db.talk_indices.is_empty() {
        backfilled = true;
        // 1. Keep any talk turn carrying a 40-char commit hash (+ its preceding talk turn).
        for (ti, &idx) in db.talk_indices.iter().enumerate().rev() {
            if super::keep::has_commit_hash(&db.rows[idx].body) {
                add_out(&mut selected, idx, 3_600);
                if let Some(prev) = ti.checked_sub(1) {
                    add_out(&mut selected, db.talk_indices[prev], 2_400);
                }
            }
        }
        // 2. Fill with newest older talk turns (user/agent/answer/peer first, then worker) so
        // older conversation never vanishes on a short message or worker note.
        for non_worker in [true, false] {
            for &idx in db.talk_indices.iter().rev() {
                if selected.len() >= 16 {
                    break;
                }
                let is_worker = db.rows[idx].src == "worker";
                if is_worker == non_worker {
                    continue;
                }
                add_out(&mut selected, idx, 2_400);
            }
        }
    }

    let body = if selected.is_empty() {
        "No older conversation records yet.".to_string()
    } else if backfilled {
        format!(
            "(Pre-flight search matched no specific older keywords for this trigger; showing key and recent older turns below. Search anything else with `brigadier search \"<1-3 words>\" --in {sid}`.)\n\n{}",
            selected.values().cloned().collect::<Vec<_>>().join("\n\n")
        )
    } else {
        selected.values().cloned().collect::<Vec<_>>().join("\n\n")
    };
    (format!("{header}{body}\n"), selected.len())
}
