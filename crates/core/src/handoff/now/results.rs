//! Workers' and subagents' results for `brigadier now`: one rule by record author (`e.from`),
//! skipping results already shown in Recent talk, single-pass newest-to-oldest within budget,
//! folding older results into a count and `brigadier read` range.

use super::super::skeleton::strip_worker_boilerplate;
use super::super::text::{clock, snap_head, snap_tail};
use super::super::{Past, open};
use crate::Spec;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

/// Default byte budget for the worker results section on a standard `brigadier now` page.
pub(super) const DEFAULT_BUDGET: usize = 2_300;
/// Fixed character cap per result entry; shorter results stand whole.
const ENTRY_CAP: usize = 420;
/// Bytes reserved for the explicit range line when older results fold.
const FOLD_RESERVE: usize = 96;

fn clip_body(id: &str, at: &str, text: &str, max_chars: usize) -> (String, bool) {
    let s = text.trim();
    let n = s.chars().count();
    if n <= max_chars {
        return (s.to_string(), false);
    }
    let a = (max_chars * 2 / 3).max(32);
    let b = (max_chars / 4).min(n.saturating_sub(a + 1));
    let start = snap_head(s, a);
    let end = if b >= 16 { snap_tail(s, b) } else { "" };
    let cut = n.saturating_sub(start.chars().count() + end.chars().count());
    let cand = if end.is_empty() {
        format!("{start} ...[+{cut}c; `brigadier read {id}#{at}`]")
    } else {
        format!("{start}\n...[+{cut}c; `brigadier read {id}#{at}`]...\n{end}")
    };
    if cand.len() + 12 >= s.len() {
        (s.to_string(), false)
    } else {
        (cand, true)
    }
}

fn indent_block(prefix: &str, body: &str) -> String {
    if !body.contains('\n') {
        return format!("{prefix} {body}\n");
    }
    let mut lines = Vec::new();
    let mut prev_blank = false;
    for l in body.lines() {
        let blank = l.trim().is_empty();
        if blank {
            if !prev_blank && !lines.is_empty() {
                lines.push(String::new());
            }
        } else {
            lines.push(format!("  {l}"));
        }
        prev_blank = blank;
    }
    format!("{prefix}\n{}\n", lines.join("\n"))
}

/// Renders workers' and subagents' results not already in `talk_shown_ats`, oldest first,
/// newest-to-oldest single pass within `budget_bytes`, folding older entries to a read range.
pub(super) fn render(
    spec: &Spec,
    p: &Past,
    talk_shown_ats: &HashSet<String>,
    budget_bytes: usize,
) -> (String, Value, Value) {
    let id = spec.id.as_str();
    let mut titles: HashMap<String, String> = p.worker_titles.clone();
    for r in open::records(&spec.dir) {
        if let (Some(wid), Some(title)) = (r["wid"].as_str(), r["title"].as_str())
            && !wid.is_empty()
            && !title.is_empty()
        {
            titles.insert(wid.to_string(), title.to_string());
        }
    }

    let mut total = 0usize;
    let mut in_talk_json: Vec<Value> = Vec::new();
    let mut entries: Vec<(&str, String, Value)> = Vec::new();
    for e in &p.entries {
        if !matches!(e.from, "worker" | "subagent") {
            continue;
        }
        let cleaned = strip_worker_boilerplate(&e.text);
        if cleaned.is_empty() {
            continue;
        }
        total += 1;
        let name = titles.get(&e.who).cloned();
        let (shown, cut) = clip_body(id, &e.at, &cleaned, ENTRY_CAP);
        let mut obj = json!({
            "ref": format!("{id}#{}", e.at),
            "ts": e.ts,
            "who": (!e.who.is_empty()).then_some(&e.who),
            "name": name,
            "text": shown,
            "truncated": cut,
        });
        if cut {
            obj["read"] = format!("brigadier read {id}#{}", e.at).into();
        }
        if talk_shown_ats.contains(&e.at) {
            obj["in_recent_talk"] = true.into();
            in_talk_json.push(obj);
            continue;
        }
        let label = if e.from == "subagent" {
            format!("subagent \"{}\"", e.who)
        } else if e.who.is_empty() {
            "board".into()
        } else if let Some(ref t) = name {
            format!("{t} ({})", e.who)
        } else {
            format!("worker {}", e.who)
        };
        let when = clock(e.ts, p.end);
        let prefix = format!("- [{id}#{} {when} {label}]", e.at);
        let line = indent_block(&prefix, &shown);
        entries.push((e.at.as_str(), line, obj));
    }
    if entries.is_empty() {
        return (String::new(), json!(in_talk_json), Value::Null);
    }

    let in_talk = in_talk_json.len();
    let heading = if in_talk > 0 {
        format!("## Results ({total} total, oldest first; {in_talk} newest in Recent talk below)\n")
    } else {
        format!("## Results ({total} total, oldest first)\n")
    };

    let mut kept = 0usize;
    let mut used = heading.len();
    for (rev_i, (_, line, _)) in entries.iter().rev().enumerate() {
        let more_older = entries.len() - 1 - rev_i > 0;
        let reserve = if more_older { FOLD_RESERVE } else { 0 };
        if kept > 0 && used + line.len() + reserve > budget_bytes {
            break;
        }
        used += line.len();
        kept += 1;
    }
    let omit = entries.len().saturating_sub(kept);
    let mut out = heading;
    let omitted_json = if omit > 0 {
        let (first_at, last_at) = (entries[0].0, entries[omit - 1].0);
        let cmd = if first_at == last_at {
            format!("brigadier read {id}#{first_at}")
        } else {
            format!("brigadier read {id}#{first_at} --to {last_at}")
        };
        let noun = if omit == 1 { "result" } else { "results" };
        out += &format!("({omit} earlier {noun}: `{cmd}`)\n");
        json!({"count": omit, "from": format!("{id}#{first_at}"), "to": format!("{id}#{last_at}"), "read": cmd})
    } else {
        Value::Null
    };
    let mut shown_json = Vec::with_capacity(kept + in_talk);
    for (_, line, obj) in entries.into_iter().skip(omit) {
        out += &line;
        shown_json.push(obj);
    }
    shown_json.extend(in_talk_json);
    (out, json!(shown_json), omitted_json)
}
