//! Earlier turn-ending replies and decluttered recent talk (words only) for `brigadier now`.

use super::super::records::real_reply;
use super::super::skeleton::{peer_body, strip_worker_boilerplate, words};
use super::super::text::{clock, head, snap_head, snap_tail};
use super::super::Past;
use crate::Spec;
use crate::archive::Entry;
use serde_json::{Value, json};

/// Maximum earlier turn-ending replies listed one-line-each before folding older ones to a range.
const MAX_EARLIER_REPLIES: usize = 25;
/// Character cap per earlier turn-ending reply first-sentence summary.
const REPLY_SENTENCE_CAP: usize = 200;
/// Per-message byte caps in Recent talk (user/peer, agent, worker report).
const TALK_USER_CAP: usize = 4_000;
const TALK_AGENT_CAP: usize = 4_000;
const TALK_WORKER_CAP: usize = 2_400;

/// Extracts the first meaningful sentence (up to `max` chars) from an agent reply without picking
/// by content: skips blank lines, trims leading markdown markers on that line, and stops at the
/// first sentence-ending punctuation followed by whitespace (or newline).
fn first_sentence(text: &str, max: usize) -> String {
    let line = text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    let cleaned = line
        .trim_start_matches(['#', '-', '*', '>', ' '])
        .trim();
    let flat = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let bytes = flat.as_bytes();
    let mut end = flat.len();
    for i in 0..bytes.len() {
        if matches!(bytes[i], b'.' | b'?' | b'!')
            && (i + 1 == bytes.len() || bytes[i + 1].is_ascii_whitespace())
            && i >= 12
        {
            end = i + 1;
            break;
        }
    }
    head(&flat[..end], max)
}

/// One line per earlier turn-ending reply (oldest first), excluding `last_reply_idx` (whose full
/// text stands in Recent talk below). Folds oldest replies to a count + read range if over cap.
pub(super) fn render_earlier_replies(
    id: &str,
    p: &Past,
    last_reply_idx: Option<usize>,
) -> (String, Value) {
    let mut replies: Vec<&Entry> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for t in &p.turns {
        if t.end != "done" {
            continue;
        }
        let Some(ri) = t.reply else {
            continue;
        };
        if last_reply_idx == Some(ri) || !seen.insert(ri) {
            continue;
        }
        if let Some(e) = p.entries.get(ri)
            && real_reply(e)
        {
            replies.push(e);
        }
    }
    if replies.is_empty() {
        return (String::new(), json!([]));
    }
    let total = replies.len();
    let omit = total.saturating_sub(MAX_EARLIER_REPLIES);
    let mut out = format!("Earlier turn-ending replies ({total} total, oldest first):\n");
    if omit > 0 {
        let first_at = &replies[0].at;
        let last_at = &replies[omit - 1].at;
        out += &format!("({omit} earlier replies: `brigadier read {id}#{first_at} --to {last_at}`)\n");
    }
    let mut j = Vec::new();
    for e in &replies[omit..] {
        let when = clock(e.ts, p.end);
        let summary = first_sentence(&e.text, REPLY_SENTENCE_CAP);
        out += &format!("- {id}#{} ({when}): {summary}\n", e.at);
        j.push(json!({"ref": format!("{id}#{}", e.at), "ts": e.ts, "summary": summary}));
    }
    (out, json!(j))
}

fn clip_talk(id: &str, at: &str, text: &str, max: usize) -> String {
    let s = text.trim();
    let n = s.chars().count();
    if n <= max {
        return s.to_string();
    }
    let a = max * 3 / 5;
    let b = max / 4;
    let start = snap_head(s, a);
    let end = snap_tail(s, b);
    let cut = n.saturating_sub(start.chars().count() + end.chars().count());
    format!("{start}\n...[truncated {cut} chars; full: `brigadier read {id}#{at}`]...\n{end}")
}

fn format_entry(spec: &Spec, e: &Entry, end_ts: u64, whole: bool) -> Option<String> {
    let id = spec.id.as_str();
    let when = clock(e.ts, end_ts);
    let (label, body, cap) = match e.from {
        "user" => ("User".into(), words(&spec.dir, e), TALK_USER_CAP),
        "peer" => (
            if e.who.is_empty() {
                "Peer".into()
            } else {
                format!("Peer {}", e.who)
            },
            strip_worker_boilerplate(&peer_body(&e.who, &words(&spec.dir, e))),
            TALK_USER_CAP,
        ),
        "worker" => (
            format!("Worker {}", e.who),
            strip_worker_boilerplate(&e.text),
            TALK_WORKER_CAP,
        ),
        "agent" => {
            if crate::fold::no_words(&e.text) {
                return None;
            }
            ("Assistant".into(), e.text.clone(), TALK_AGENT_CAP)
        }
        _ => return None,
    };
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return None;
    }
    let shown = if whole {
        clip_talk(id, &e.at, trimmed, cap.max(6_000))
    } else {
        clip_talk(id, &e.at, trimmed, cap)
    };
    let suffix = if e.from == "worker" && !e.who.is_empty() {
        format!(" [ref: `brigadier read {}`]", e.who)
    } else {
        String::new()
    };
    Some(format!("[{id}#{} {label} · {when}]\n{shown}{suffix}\n", e.at))
}

/// Renders `(d) Recent talk (words only)` within `budget_bytes`:
/// - Zero tool calls, zero `NO_REPLY`, zero worker furniture or wake footers.
/// - Shows the last turn-ending reply WHOLE (pinned before recent tail if older), plus the newest
///   talk entries (including the newest incoming message's full text, never duplicated in `(a)`).
/// - Uses only plain `brigadier read` range pointers for omitted earlier talk.
pub(super) fn render_recent_talk(
    spec: &Spec,
    p: &Past,
    last_reply_idx: Option<usize>,
    budget_bytes: usize,
) -> String {
    let id = spec.id.as_str();
    let talk: Vec<(usize, &Entry)> = p
        .entries
        .iter()
        .enumerate()
        .filter(|(_, e)| {
            matches!(e.from, "user" | "peer" | "worker")
                || (e.from == "agent" && !crate::fold::no_words(&e.text))
        })
        .collect();
    if talk.is_empty() {
        return "Recent talk (words only): none yet.\n".into();
    }

    // Format entries from newest back while staying within budget_bytes (reserve room for pinned
    // last turn-ending reply if it falls outside the tail).
    let last_reply_block = last_reply_idx
        .and_then(|ri| p.entries.get(ri))
        .and_then(|e| format_entry(spec, e, p.end, true));
    let reserve = last_reply_block.as_ref().map_or(0, |s| s.len() + 96);
    let tail_budget = budget_bytes.saturating_sub(reserve.min(budget_bytes / 2));

    let mut kept: Vec<(usize, &Entry, String)> = Vec::new();
    let mut used = 0usize;
    for &(idx, e) in talk.iter().rev() {
        let is_last_rep = last_reply_idx == Some(idx);
        let Some(block) = format_entry(spec, e, p.end, is_last_rep) else {
            continue;
        };
        if !kept.is_empty() && used + block.len() > tail_budget {
            break;
        }
        used += block.len();
        kept.push((idx, e, block));
    }
    kept.reverse();

    let first_kept_idx = kept.first().map(|(i, _, _)| *i).unwrap_or(0);
    let mut out = String::from("Recent talk (words only):\n");
    if let Some((_, first_e)) = talk.first()
        && first_e.at != kept.first().map_or("", |(_, e, _)| e.at.as_str())
        && let Some(prev_pos) = talk.iter().position(|(i, _)| *i == first_kept_idx).filter(|&pos| pos > 0)
    {
        let prev_e = talk[prev_pos - 1].1;
        out += &format!(
            "(earlier talk: `brigadier read {id}#{} --to {}`)\n",
            first_e.at, prev_e.at
        );
    }
    // Pin the last turn-ending reply whole if it predates the kept tail.
    if let Some(ri) = last_reply_idx
        && ri < first_kept_idx
        && let Some(block) = last_reply_block
    {
        out += "(Last reply that ended a turn, whole:)\n";
        out += &block;
        out += "(Newest talk since:)\n";
    }
    for (_, _, block) in kept {
        out += &block;
    }
    out
}
