//! Unicode-safe text utilities for Regime 2 retrieval: stop words, query tokenization,
//! 20-block TF-IDF Epoch Map generation, and char-boundary-safe term-centered excerpting.

use super::fts::{Row, is_talk, is_user};
use crate::handoff::text::{snap_head_at, snap_head_bytes, snap_tail_at, snap_tail_bytes};
use std::collections::HashMap;

const STOP: &[&str] = &[
    "the",
    "and",
    "for",
    "that",
    "this",
    "with",
    "from",
    "you",
    "your",
    "are",
    "was",
    "were",
    "have",
    "has",
    "had",
    "not",
    "but",
    "what",
    "all",
    "can",
    "will",
    "just",
    "when",
    "there",
    "been",
    "out",
    "its",
    "about",
    "into",
    "than",
    "then",
    "them",
    "they",
    "their",
    "our",
    "would",
    "could",
    "should",
    "also",
    "more",
    "some",
    "one",
    "two",
    "see",
    "now",
    "only",
    "very",
    "how",
    "did",
    "does",
    "here",
    "where",
    "which",
    "who",
    "why",
    "dont",
    "doesnt",
    "cant",
    "wont",
    "like",
    "make",
    "made",
    "get",
    "got",
    "use",
    "used",
    "using",
    "still",
    "back",
    "right",
    "look",
    "looks",
    "line",
    "lines",
    "file",
    "files",
    "code",
    "chat",
    "work",
    "working",
    "session",
    "brigadier",
    "user",
    "agent",
    "worker",
    "assistant",
    "message",
    "text",
    "check",
    "checked",
    "fix",
    "fixed",
    "change",
    "changed",
    "update",
    "updated",
    "want",
    "wanted",
    "need",
    "needed",
    "asked",
    "said",
    "told",
    "show",
    "shown",
    "shows",
];

pub(super) fn is_stop(w: &str) -> bool {
    STOP.contains(&w)
}

pub(super) fn split_words_lower(s: &str) -> Vec<String> {
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric() && c != '_')
        .filter(|w| !w.is_empty())
        .map(String::from)
        .collect()
}

pub(super) fn raw_terms(q: &str) -> Vec<String> {
    const QSTOP: &[&str] = &[
        "the", "and", "for", "with", "that", "this", "from", "what", "when", "where", "how", "are",
        "was", "did", "not",
    ];
    q.split(|c: char| !c.is_alphanumeric() && !matches!(c, '_' | '.' | '-'))
        .map(|w| w.trim_matches(|c| matches!(c, '.' | '-' | '_')))
        .filter(|w| w.chars().count() >= 2 && !QSTOP.contains(&w.to_lowercase().as_str()))
        .take(8)
        .map(String::from)
        .collect()
}

pub(super) fn build_epoch_map(rows: &[Row], n_blocks: usize) -> String {
    if rows.is_empty() {
        return String::new();
    }
    let chunk = rows.len().div_ceil(n_blocks).max(1);
    let blocks: Vec<&[Row]> = rows.chunks(chunk).collect();
    let mut df: HashMap<String, usize> = HashMap::new();
    let mut block_tfs: Vec<HashMap<String, usize>> = Vec::with_capacity(blocks.len());
    for blk in &blocks {
        let mut tf: HashMap<String, usize> = HashMap::new();
        for r in *blk {
            if !is_talk(&r.src) {
                continue;
            }
            let mult = if is_user(&r.src) { 3 } else { 1 };
            for tok in r
                .body
                .split(|c: char| !c.is_alphanumeric() && !matches!(c, '_' | '@' | '.' | '/' | '-'))
            {
                let wl = tok
                    .to_lowercase()
                    .trim_matches(|c| matches!(c, '.' | '-' | '_' | '/'))
                    .to_string();
                let chars = wl.chars().count();
                if chars >= 2
                    && (chars >= 3 || !wl.is_ascii())
                    && !is_stop(&wl)
                    && !wl.chars().all(|c| c.is_ascii_digit())
                    && !wl.starts_with("s-my")
                {
                    *tf.entry(wl).or_insert(0) += mult;
                }
            }
        }
        for w in tf.keys() {
            *df.entry(w.clone()).or_insert(0) += 1;
        }
        block_tfs.push(tf);
    }
    let b_len = blocks.len() as f64;
    let mut lines = Vec::with_capacity(blocks.len());
    for (i, (blk, tf)) in blocks.iter().zip(block_tfs.iter()).enumerate() {
        let mut scored: Vec<(f64, &String)> = tf
            .iter()
            .filter(|&(_, &cnt)| cnt >= 2)
            .map(|(w, &cnt)| {
                let d = df.get(w).copied().unwrap_or(1) as f64;
                ((cnt as f64) * ((b_len + 1.0) / (d + 0.5)).ln(), w)
            })
            .collect();
        scored.sort_by(|a, b| b.0.total_cmp(&a.0));
        let top: Vec<&str> = scored
            .into_iter()
            .take(12)
            .map(|(_, w)| w.as_str())
            .collect();
        lines.push(format!(
            "Block {:2} (#{}..#{}): {}",
            i + 1,
            blk.first().map_or("", |r| r.at.as_str()),
            blk.last().map_or("", |r| r.at.as_str()),
            top.join(", ")
        ));
    }
    lines.join("\n")
}

fn floor_char(s: &str, mut idx: usize) -> usize {
    idx = idx.min(s.len());
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    idx
}

fn ceil_char(s: &str, mut idx: usize) -> usize {
    idx = idx.min(s.len());
    while idx < s.len() && !s.is_char_boundary(idx) {
        idx += 1;
    }
    idx
}

/// Maps a byte offset inside `low` (lowercased `txt`) back to a valid byte offset in `txt`.
fn map_back(txt: &str, low_len: usize, pos: usize) -> usize {
    if low_len == txt.len() {
        return floor_char(txt, pos);
    }
    let ratio = (pos as f64) / (low_len.max(1) as f64);
    floor_char(txt, (ratio * txt.len() as f64) as usize)
}

pub(super) fn center_excerpt(text: &str, terms: &[String], max_chars: usize) -> String {
    let txt = text.trim();
    if txt.len() <= max_chars {
        return txt.to_string();
    }
    let low = txt.to_lowercase();
    let head_len = (max_chars / 5).min(135);
    let win_len = max_chars.saturating_sub(head_len + 25).max(60);
    let mut occs: Vec<(usize, usize)> = Vec::new();
    for (ti, t) in terms.iter().enumerate() {
        let tl = t.to_lowercase();
        if tl.chars().count() < 2 {
            continue;
        }
        let mut start = 0;
        let mut found = false;
        while let Some(rel) = low[start..].find(&tl) {
            let pos = start + rel;
            occs.push((map_back(txt, low.len(), pos), ti));
            found = true;
            start = pos + tl.len();
            if occs.len() > 400 {
                break;
            }
        }
        if !found && tl.chars().count() >= 5 {
            let stem: String = tl
                .chars()
                .take(tl.chars().count().saturating_sub(2).max(4))
                .collect();
            if let Some(pos) = low.find(&stem) {
                occs.push((map_back(txt, low.len(), pos), ti));
            }
        }
    }
    if occs.is_empty() {
        let h = max_chars / 2;
        return format!(
            "{}\n...[middle omitted]...\n{}",
            snap_head_bytes(txt, h),
            snap_tail_bytes(txt, h)
        );
    }
    occs.sort_unstable();
    let (mut best_score, mut best_center, mut l) = ((0usize, 0usize), occs[0].0, 0usize);
    let mut counts: HashMap<usize, usize> = HashMap::new();
    for (r_i, &(pos, ti)) in occs.iter().enumerate() {
        *counts.entry(ti).or_insert(0) += 1;
        while pos.saturating_sub(occs[l].0) > win_len {
            let lt = occs[l].1;
            if let Some(c) = counts.get_mut(&lt) {
                *c -= 1;
                if *c == 0 {
                    counts.remove(&lt);
                }
            }
            l += 1;
        }
        let sc = (counts.len(), r_i - l + 1);
        if sc > best_score {
            best_score = sc;
            best_center = (occs[l].0 + pos) / 2;
        }
    }
    if best_center < head_len + win_len / 2 {
        return format!(
            "{}\n...[truncated]...",
            snap_head_bytes(txt, max_chars.saturating_sub(20))
        );
    }
    let lo = best_center.saturating_sub(win_len / 2).max(head_len);
    let hi = (lo + win_len).min(txt.len());
    let lo = hi.saturating_sub(win_len).max(head_len);
    let suffix = if hi < txt.len() {
        "\n...[truncated]..."
    } else {
        ""
    };
    let mid_start = ceil_char(txt, lo);
    let mid_end = floor_char(txt, hi);
    let mid = snap_head_at(txt, mid_end);
    let mid = if mid_start < mid.len() {
        snap_tail_at(mid, mid_start)
    } else {
        ""
    };
    format!("{}\n...\n{mid}{suffix}", snap_head_bytes(txt, head_len))
}
