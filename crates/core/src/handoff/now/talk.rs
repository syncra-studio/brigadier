//! Earlier turn-ending replies and decluttered recent talk (words only) for `brigadier now`.

use super::super::Past;
use super::super::records::real_reply;
use super::super::skeleton::{peer_body, strip_worker_boilerplate, words};
use super::super::text::{clock, head, snap_head, snap_tail};
use crate::Spec;
use crate::archive::Entry;
use serde_json::{Value, json};
use std::collections::HashSet;

/// Maximum earlier turn-ending replies listed one-line-each before folding older ones to a range.
const MAX_EARLIER_REPLIES: usize = 25;
/// Character cap per earlier turn-ending reply first-sentence summary.
const REPLY_SENTENCE_CAP: usize = 200;
/// Per-message byte caps in Recent talk (user/peer, agent, worker report).
const TALK_USER_CAP: usize = 4_000;
const TALK_AGENT_CAP: usize = 4_000;
/// The last turn-ending reply's own cap, about 5k tokens: past it the status line says it's cut.
pub(super) const LAST_REPLY_CAP: usize = 20_000;
/// The newest incoming message's, where it isn't under Decisions.
const NEWEST_CAP: usize = 6_000;
pub(super) const TALK_WORKER_CAP: usize = 2_400;
/// Bytes reserved for top + bottom page banners when paginating across multiple pages.
const PAGE_BANNER_RESERVE: usize = 192;

/// Character cap for the one-line reference stub in Recent talk when a user/peer message already
/// stands whole under Decisions above.
const DEC_STUB_CHARS: usize = 100;

/// Finds a clean break boundary in `cur` (after a blank line, or before a heading / list item /
/// message header) within `[min_keep, cur.len())` so pages avoid cutting mid-message unless doing
/// so would waste more than ~1/5 of the page.
fn clean_break(cur: &str, min_keep: usize) -> Option<usize> {
    let mut best = None;
    let mut off = 0usize;
    for line in cur.split_inclusive('\n') {
        if off >= min_keep && off < cur.len() {
            let after_blank = cur[..off].ends_with("\n\n");
            let starts_block =
                line.starts_with("## ") || line.starts_with("- ") || line.starts_with('[');
            if after_blank || starts_block {
                best = Some(off);
            }
        }
        off += line.len();
    }
    best
}

/// Cache file inside the session's tmp folder holding pages rendered by `--page 1` so `--page N`
/// never drifts if new steps or reports land between page calls.
pub(super) fn load_cached_page(spec: &Spec, page: usize) -> Option<Value> {
    if page <= 1 {
        return None;
    }
    let path = crate::background::tmp(&spec.dir).join("now-pages.json");
    let raw = std::fs::read(&path).ok()?;
    let saved: Value = serde_json::from_slice(&raw).ok()?;
    let arr = saved["pages"].as_array().filter(|a| !a.is_empty())?;
    let total = arr.len();
    if page > total {
        return Some(json!({
            "ok": false,
            "error": format!("Page {page} does not exist (this session has {total} page{}).", if total == 1 { "" } else { "s" }),
            "pages": total,
        }));
    }
    let page_bytes = saved["page_bytes"].as_u64().unwrap_or(24_000) as usize;
    Some(json!({
        "ok": true,
        "page": page,
        "pages": total,
        "page_bytes": page_bytes,
        "next_page": (page < total).then_some(page + 1),
        "cached": true,
        "text": arr[page - 1].as_str().unwrap_or(""),
    }))
}

pub(in crate::handoff) fn save_cached_pages(spec: &Spec, page_bytes: usize, pages: &[String]) {
    let path = crate::background::tmp(&spec.dir).join("now-pages.json");
    if pages.len() > 1 {
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(bytes) = serde_json::to_vec(&json!({"page_bytes": page_bytes, "pages": pages})) {
            let _ = crate::write_atomic(&path, &bytes);
        }
    } else {
        let _ = std::fs::remove_file(&path);
    }
}

/// Splits `full` into UTF-8 byte-bounded raw page bodies (`<= page_bytes - reserve` each),
/// preferring blank-line or block starts within the last 1/5 of each page so messages stay intact.
pub(in crate::handoff) fn split_pages(full: &str, page_bytes: usize) -> Vec<String> {
    if full.len() <= page_bytes {
        return vec![full.to_string()];
    }
    let body_cap = page_bytes.saturating_sub(PAGE_BANNER_RESERVE).max(1_024);
    let min_keep = body_cap * 4 / 5;
    let mut raw_pages: Vec<String> = Vec::new();
    let mut cur = String::new();
    for line in full.split_inclusive('\n') {
        if line.len() <= body_cap {
            if !cur.is_empty() && cur.len() + line.len() > body_cap {
                if let Some(split) = clean_break(&cur, min_keep)
                    && (cur.len() - split) + line.len() <= body_cap
                {
                    let tail = cur.split_off(split);
                    raw_pages.push(std::mem::take(&mut cur));
                    cur = tail;
                } else {
                    raw_pages.push(std::mem::take(&mut cur));
                }
            }
            cur.push_str(line);
        } else {
            let mut rest = line;
            while !rest.is_empty() {
                if !cur.is_empty() && cur.len() + 256 > body_cap {
                    raw_pages.push(std::mem::take(&mut cur));
                }
                let avail = body_cap.saturating_sub(cur.len());
                let cut = if rest.len() <= avail {
                    rest.len()
                } else {
                    rest.floor_char_boundary(avail)
                };
                cur.push_str(&rest[..cut]);
                rest = &rest[cut..];
                if !rest.is_empty() {
                    cur.push('\n');
                    raw_pages.push(std::mem::take(&mut cur));
                }
            }
        }
    }
    if !cur.is_empty() {
        raw_pages.push(cur);
    }
    if raw_pages.is_empty() {
        raw_pages.push(String::new());
    }
    raw_pages
}

/// Adds `"Page N of M"` top/bottom banners when `raw_pages` spans more than one page.
pub(in crate::handoff) fn add_banners(raw_pages: Vec<String>) -> Vec<String> {
    let total = raw_pages.len();
    if total <= 1 {
        return raw_pages;
    }
    raw_pages
        .into_iter()
        .enumerate()
        .map(|(idx, body)| {
            let n = idx + 1;
            let banner = if n < total {
                format!(
                    "Page {n} of {total}. You must also run `brigadier now --page {}`.",
                    n + 1
                )
            } else {
                format!("Page {n} of {total}.")
            };
            format!("{banner}\n\n{}\n{banner}\n", body.trim_end_matches('\n'))
        })
        .collect()
}

/// Splits `full` into bannered UTF-8 byte-bounded pages (`<= page_bytes` bytes each).
pub(super) fn paginate(full: &str, page_bytes: usize) -> Vec<String> {
    add_banners(split_pages(full, page_bytes))
}

/// Flattens a reply to one line with markdown markers removed, taking the first `max` chars on a
/// word edge (never stops on a short heading or leaves stray `**`).
fn reply_preview(text: &str, max: usize) -> String {
    let mut parts: Vec<String> = Vec::new();
    for raw in text.lines() {
        let mut l = raw.trim();
        if l.is_empty()
            || l.chars()
                .all(|c| matches!(c, '-' | '=' | '_' | '*' | '|' | ':' | ' '))
        {
            continue;
        }
        loop {
            let trimmed = l.trim_start_matches(['#', '>', ' ']);
            let next = trimmed
                .strip_prefix("- ")
                .or_else(|| trimmed.strip_prefix("* "))
                .or_else(|| trimmed.strip_prefix("+ "))
                .unwrap_or(trimmed)
                .trim_start();
            if next.len() == l.len() {
                break;
            }
            l = next;
        }
        let clean = l.replace("**", "").replace("__", "").replace('`', "");
        let flat = clean.split_whitespace().collect::<Vec<_>>().join(" ");
        if !flat.is_empty() {
            parts.push(flat);
        }
    }
    let joined = parts.join(" ");
    if joined.chars().count() <= max {
        joined
    } else {
        format!("{}…", snap_head(&joined, max))
    }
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
        out +=
            &format!("({omit} earlier replies: `brigadier read {id}#{first_at} --to {last_at}`)\n");
    }
    let mut j = Vec::new();
    for e in &replies[omit..] {
        let when = clock(e.ts, p.end);
        let summary = reply_preview(&e.text, REPLY_SENTENCE_CAP);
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

fn format_entry(
    spec: &Spec,
    e: &Entry,
    end_ts: u64,
    whole: Option<usize>,
    worker_cap: usize,
    dec_whole_ats: &HashSet<String>,
) -> Option<String> {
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
            worker_cap,
        ),
        "subagent" => (
            format!("Subagent \"{}\"", e.who),
            e.text.clone(),
            worker_cap,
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
    // User/peer messages already standing whole under Decisions become a 1-line chronological stub
    // in Recent talk so the same text never appears twice on one page.
    if matches!(e.from, "user" | "peer") && dec_whole_ats.contains(&e.at) {
        let flat = trimmed.split_whitespace().collect::<Vec<_>>().join(" ");
        let preview = head(&flat, DEC_STUB_CHARS);
        return Some(format!(
            "[{id}#{} {label} · {when}] {preview} (full in Decisions above)\n",
            e.at
        ));
    }
    let shown = clip_talk(id, &e.at, trimmed, whole.unwrap_or(cap));
    let suffix = if e.from == "worker" && !e.who.is_empty() {
        format!(" [ref: `brigadier read {}`]", e.who)
    } else {
        String::new()
    };
    Some(format!(
        "[{id}#{} {label} · {when}]\n{shown}{suffix}\n",
        e.at
    ))
}

/// Result of rendering `(d) Recent talk`: text plus truth flags for where `newest` and `mid_turn`
/// actually landed so `(a)` never prints a false section pointer, plus refs shown in Recent talk
/// so Worker results skips them without repeating.
pub(super) struct TalkRender {
    pub text: String,
    pub newest_in_talk: bool,
    pub mid_in_talk: bool,
    pub shown_ats: HashSet<String>,
}

/// Arguments controlling pins, decision deduplication, and byte caps for `render_recent_talk`.
pub(super) struct TalkArgs<'a> {
    pub last_reply_idx: Option<usize>,
    pub newest_at: Option<&'a str>,
    pub pin_newest_at: Option<&'a str>,
    pub mid_turn_idx: Option<usize>,
    pub dec_whole_ats: &'a HashSet<String>,
    pub budget_bytes: usize,
    pub worker_cap: usize,
    pub reply_cap: usize,
}

/// Renders `(d) Recent talk (words only)` within `args.budget_bytes`:
/// - Zero tool calls, zero `NO_REPLY`, zero worker furniture or wake footers.
/// - Shows the last turn-ending reply whole up to `args.reply_cap` (pinned before recent tail if
///   older), plus the newest talk entries.
/// - If `pin_newest_at` is `Some(at)` (newest incoming message is NOT already under Decisions) and
///   it fell out of the tail, pins it whole (or cut with its ref) in chronological place so it
///   never disappears from the page.
pub(super) fn render_recent_talk(spec: &Spec, p: &Past, args: &TalkArgs<'_>) -> TalkRender {
    let TalkArgs {
        last_reply_idx,
        newest_at,
        pin_newest_at,
        mid_turn_idx,
        dec_whole_ats,
        budget_bytes,
        worker_cap,
        reply_cap,
    } = *args;
    let id = spec.id.as_str();
    let talk: Vec<(usize, &Entry)> = p
        .entries
        .iter()
        .enumerate()
        .filter(|(_, e)| {
            matches!(e.from, "user" | "peer" | "worker" | "subagent")
                || (e.from == "agent" && !crate::fold::no_words(&e.text))
        })
        .collect();
    if talk.is_empty() {
        return TalkRender {
            text: "Recent talk (words only): none yet.\n".into(),
            newest_in_talk: false,
            mid_in_talk: false,
            shown_ats: HashSet::new(),
        };
    }

    let last_reply_block = last_reply_idx
        .and_then(|ri| p.entries.get(ri))
        .and_then(|e| format_entry(spec, e, p.end, Some(reply_cap), worker_cap, dec_whole_ats));
    let reserve = last_reply_block.as_ref().map_or(0, |s| s.len() + 96);
    let tail_budget = budget_bytes.saturating_sub(reserve.min(budget_bytes / 2));

    let mut kept: Vec<(usize, &Entry, String)> = Vec::new();
    let mut used = 0usize;
    for &(idx, e) in talk.iter().rev() {
        let whole = (last_reply_idx == Some(idx)).then_some(reply_cap);
        let Some(block) = format_entry(spec, e, p.end, whole, worker_cap, dec_whole_ats) else {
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
    let pin_newest = pin_newest_at.and_then(|at| {
        if kept.iter().any(|(_, e, _)| e.at == at) {
            return None;
        }
        let &(idx, e) = talk.iter().rev().find(|(_, e)| e.at == at)?;
        let block = format_entry(spec, e, p.end, Some(NEWEST_CAP), worker_cap, dec_whole_ats)?;
        Some((idx, e.at.clone(), block))
    });

    let mut out = String::from("Recent talk (words only):\n");
    if let Some((_, first_e)) = talk.first()
        && first_e.at != kept.first().map_or("", |(_, e, _)| e.at.as_str())
        && let Some(prev_pos) = talk
            .iter()
            .position(|(i, _)| *i == first_kept_idx)
            .filter(|&pos| pos > 0)
    {
        let prev_e = talk[prev_pos - 1].1;
        out += &format!(
            "(earlier talk: `brigadier read {id}#{} --to {}`)\n",
            first_e.at, prev_e.at
        );
    }

    // Emit pinned entries (last turn-ending reply and/or pinned newest message) in chronological order.
    let mut pinned: Vec<(usize, &str, String)> = Vec::new();
    if let Some(ri) = last_reply_idx
        && ri < first_kept_idx
        && let Some(block) = last_reply_block
    {
        pinned.push((ri, "(Last reply that ended a turn:)\n", block));
    }
    if let Some((ni, _, block)) = pin_newest.as_ref() {
        pinned.push((*ni, "(Newest incoming message:)\n", block.clone()));
    }
    pinned.sort_by_key(|(i, _, _)| *i);
    if !pinned.is_empty() {
        for (_, heading, block) in &pinned {
            out += heading;
            out += block;
        }
        out += "(Newest talk since:)\n";
    }
    let mut shown_ats: HashSet<String> = kept.iter().map(|(_, e, _)| e.at.clone()).collect();
    if let Some((_, at, _)) = pin_newest.as_ref() {
        shown_ats.insert(at.clone());
    }
    for (_, _, block) in &kept {
        out += block;
    }

    let newest_in_talk = newest_at.is_some_and(|at| shown_ats.contains(at));
    let mid_in_talk = mid_turn_idx.is_some_and(|mi| kept.iter().any(|(i, _, _)| *i == mi));
    TalkRender {
        text: out,
        newest_in_talk,
        mid_in_talk,
        shown_ats,
    }
}
