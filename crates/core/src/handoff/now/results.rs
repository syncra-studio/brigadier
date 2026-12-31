//! Worker and peer results summary for `brigadier now`: one rule by who wrote the record
//! (`worker`, plus non-lead `peer`), oldest first, deduplicated against Decisions and Recent talk,
//! with recency-weighted room and explicit `brigadier read` folding for older entries.

use super::super::skeleton::{fit_ceiling, peer_body, strip_worker_boilerplate, words};
use super::super::text::{clock, head, snap_head, snap_tail};
use super::super::{Past, note, open};
use crate::Spec;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

/// Default byte budget for the results section on a standard `brigadier now` page.
pub(super) const DEFAULT_BUDGET: usize = 2_000;
/// Bytes reserved for the explicit range line when older results fold.
const FOLD_RESERVE: usize = 105;

enum Dup {
    None,
    Whole(&'static str),
    Partial(&'static str),
}

struct ResultEntry {
    at: String,
    ts: u64,
    from: &'static str,
    who: String,
    name: Option<String>,
    label: String,
    body: String,
    dup: Dup,
}

fn collapse_blanks(s: &str) -> String {
    let mut out: Vec<&str> = Vec::new();
    let mut prev_blank = false;
    for l in s.lines() {
        let blank = l.trim().is_empty();
        if blank {
            if !prev_blank && !out.is_empty() {
                out.push("");
            }
        } else {
            out.push(l.trim_end());
        }
        prev_blank = blank;
    }
    while out.last().is_some_and(|l| l.is_empty()) {
        out.pop();
    }
    out.join("\n")
}

/// Compact factual status tag from Brigadier's own fixed worker envelope lines before `Its words:`
/// (status word, Checks status, Merged status, Reviewed status, failure notices) so Brigadier's
/// wrapper doesn't repeat the worker name or crowd out the worker's own words.
fn envelope_tag(meta: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    for l in meta.lines().map(str::trim).filter(|l| !l.is_empty()) {
        if let Some(after) = l.strip_prefix("Worker ").and_then(|s| s.split_once(") ")) {
            let st = after.1.trim_end_matches('.');
            if !st.is_empty() {
                parts.push(head(st, 36));
            }
        } else if let Some(rest) = l.strip_prefix("Checks:") {
            let rest = rest.trim();
            let short = if rest.starts_with("FAILED") {
                head(rest, 80)
            } else {
                rest.split(" — ").next().unwrap_or(rest).to_string()
            };
            parts.push(format!("Checks: {short}"));
        } else if l.starts_with("Merged into ") || l.starts_with("Reviewed by ") {
            parts.push(head(l.trim_end_matches('.'), 64));
        } else if l.starts_with("Its process ")
            || l.starts_with("Its first message ")
            || l.starts_with("Its provider")
        {
            parts.push(head(l.trim_end_matches('.'), 90));
        }
    }
    parts.join("; ")
}

fn clip_body(id: &str, at: &str, text: &str, max_chars: usize) -> (String, bool) {
    let s = text.trim();
    let n = s.chars().count();
    if n <= max_chars {
        return (s.to_string(), false);
    }
    let a = (max_chars * 3 / 5).max(32);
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
    let indented = body
        .lines()
        .map(|l| {
            if l.is_empty() {
                String::new()
            } else {
                format!("  {l}")
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    format!("{prefix}\n{indented}\n")
}

fn format_one(id: &str, item: &ResultEntry, end_ts: u64, cap: usize) -> (String, String, bool) {
    let when = clock(item.ts, end_ts);
    let prefix = format!("- [{id}#{} {when} {}]", item.at, item.label);
    match item.dup {
        Dup::Whole(loc) => {
            return (
                format!("{prefix} (shown whole in {loc})\n"),
                String::new(),
                false,
            );
        }
        Dup::Partial(loc) => {
            return (
                format!(
                    "{prefix} (excerpt in {loc}; full: `brigadier read {id}#{}`)\n",
                    item.at
                ),
                String::new(),
                true,
            );
        }
        Dup::None => {}
    }
    // Always unpack Brigadier's own single-worker envelope (`Worker ... Checks: ... Its words:`)
    // into a compact factual tag + the worker's words so short results don't repeat the worker's
    // name or Brigadier boilerplate and long cuts spend their room on what the worker reported.
    let single_worker = item.from == "worker"
        && item
            .body
            .lines()
            .filter(|l| l.starts_with("Worker "))
            .count()
            == 1;
    let split = single_worker.then(|| {
        item.body
            .split_once("\nIts words:\n")
            .or_else(|| item.body.split_once("\nIts last message:\n"))
    });
    if let Some(Some((meta, words_part))) = split {
        let tag = envelope_tag(meta);
        let words_cap = if cap == usize::MAX {
            usize::MAX
        } else {
            cap.saturating_sub(tag.chars().count().min(cap / 2)).max(60)
        };
        let (shown, cut) = clip_body(id, &item.at, words_part, words_cap);
        let body = if tag.is_empty() {
            shown
        } else if shown.contains('\n') {
            format!("({tag})\n{shown}")
        } else {
            format!("({tag}) {shown}")
        };
        return (indent_block(&prefix, &body), body, cut);
    }
    if item.body.chars().count() <= cap {
        return (indent_block(&prefix, &item.body), item.body.clone(), false);
    }
    let (shown, cut) = clip_body(id, &item.at, &item.body, cap);
    (indent_block(&prefix, &shown), shown, cut)
}

fn min_cap(age: usize) -> usize {
    if age < 3 {
        360
    } else if age < 8 {
        200
    } else {
        120
    }
}

fn item_json(id: &str, item: &ResultEntry, shown: &str, truncated: bool) -> Value {
    let mut obj = json!({
        "ref": format!("{id}#{}", item.at),
        "ts": item.ts,
        "from": item.from,
        "who": (!item.who.is_empty()).then_some(&item.who),
        "name": item.name,
        "truncated": truncated,
    });
    match item.dup {
        Dup::Whole(loc) => {
            obj["where"] = loc.into();
        }
        Dup::Partial(loc) => {
            obj["where"] = loc.into();
            obj["read"] = format!("brigadier read {id}#{}", item.at).into();
        }
        Dup::None => {
            obj["text"] = shown.into();
            if truncated {
                obj["read"] = format!("brigadier read {id}#{}", item.at).into();
            }
        }
    }
    obj
}

/// Renders worker and non-lead peer results in chronological order (`oldest first`) within
/// `budget_bytes`: short results stand whole, long ones are cut with a sign and their read ref,
/// newer results get more room, oldest fold into a count + `brigadier read` range, and any entry
/// already shown in Decisions or Recent talk is only pointed at.
pub(super) fn render(
    spec: &Spec,
    p: &Past,
    dec_whole_ats: &HashSet<String>,
    dec_present_ats: &HashSet<String>,
    talk_whole_ats: &HashSet<String>,
    talk_shown_ats: &HashSet<String>,
    budget_bytes: usize,
) -> (String, Value, Value) {
    let id = spec.id.as_str();
    let lead = note::lead(spec);
    let mut titles: HashMap<String, String> = p.worker_titles.clone();
    for r in open::records(&spec.dir) {
        if let (Some(wid), Some(title)) = (r["wid"].as_str(), r["title"].as_str())
            && !wid.is_empty()
            && !title.is_empty()
        {
            titles.insert(wid.to_string(), title.to_string());
        }
    }

    let mut items: Vec<ResultEntry> = Vec::new();
    for e in &p.entries {
        let is_worker = e.from == "worker";
        let is_other_peer = e.from == "peer" && lead.as_deref() != Some(e.who.as_str());
        if !is_worker && !is_other_peer {
            continue;
        }
        let cleaned = if is_worker {
            collapse_blanks(&strip_worker_boilerplate(&e.text))
        } else {
            collapse_blanks(&strip_worker_boilerplate(&peer_body(
                &e.who,
                &words(&spec.dir, e),
            )))
        };
        if cleaned.is_empty() {
            continue;
        }
        let (name, label) = if is_worker {
            if e.who.is_empty() {
                (None, "board".into())
            } else if let Some(t) = titles.get(&e.who) {
                (Some(t.clone()), format!("{t} ({})", e.who))
            } else {
                (None, format!("worker {}", e.who))
            }
        } else if e.who.is_empty() {
            (None, "peer".into())
        } else {
            (None, format!("peer {}", e.who))
        };
        let dup = if dec_whole_ats.contains(&e.at) {
            Dup::Whole("Decisions above")
        } else if talk_whole_ats.contains(&e.at) {
            Dup::Whole("Recent talk below")
        } else if dec_present_ats.contains(&e.at) {
            Dup::Partial("Decisions above")
        } else if talk_shown_ats.contains(&e.at) {
            Dup::Partial("Recent talk below")
        } else {
            Dup::None
        };
        items.push(ResultEntry {
            at: e.at.clone(),
            ts: e.ts,
            from: e.from,
            who: e.who.clone(),
            name,
            label,
            body: cleaned,
            dup,
        });
    }
    if items.is_empty() {
        return (String::new(), json!([]), Value::Null);
    }

    let total = items.len();
    let heading = format!("## Worker & peer results ({total} total, oldest first)\n");

    // Fast path: every result fits whole within `budget_bytes`.
    let whole_rendered: Vec<(String, String, bool)> = items
        .iter()
        .map(|it| format_one(id, it, p.end, usize::MAX))
        .collect();
    let whole_len: usize =
        heading.len() + whole_rendered.iter().map(|(s, ..)| s.len()).sum::<usize>();
    if whole_len <= budget_bytes {
        let mut out = heading;
        let mut j = Vec::with_capacity(total);
        for (it, (line, shown, trunc)) in items.iter().zip(whole_rendered) {
            out += &line;
            j.push(item_json(id, it, &shown, trunc));
        }
        return (out, json!(j), Value::Null);
    }

    // Budgeted path: walk newest-to-oldest at recency-tiered minimum caps to decide how many
    // newest results fit, then water-fill the kept slice upward so newer entries use all slack.
    let mut kept_count = 0usize;
    let mut used = heading.len();
    for (age, it) in items.iter().rev().enumerate() {
        let (line, ..) = format_one(id, it, p.end, min_cap(age));
        let remaining_older = total - 1 - age;
        let reserve = if remaining_older > 0 { FOLD_RESERVE } else { 0 };
        if kept_count > 0 && used + line.len() + reserve > budget_bytes {
            break;
        }
        used += line.len();
        kept_count += 1;
    }
    let omit = total.saturating_sub(kept_count);
    let shown = &items[omit..];

    let (fold_line, omitted_json) = if omit > 0 {
        let (first_at, last_at) = (&items[0].at, &items[omit - 1].at);
        let cmd = format!("brigadier read {id}#{first_at} --to {last_at}");
        (
            format!("({omit} earlier results: `{cmd}`)\n"),
            json!({"count": omit, "from": format!("{id}#{first_at}"), "to": format!("{id}#{last_at}"), "read": cmd}),
        )
    } else {
        (String::new(), Value::Null)
    };

    let render_at_scale = |scale: usize| -> Vec<(String, String, bool)> {
        let n = shown.len();
        shown
            .iter()
            .enumerate()
            .map(|(i, it)| {
                let age = n - 1 - i;
                let cap = min_cap(age).saturating_mul(scale) / 100;
                format_one(id, it, p.end, cap)
            })
            .collect()
    };
    let fixed = heading.len() + fold_line.len();
    let best_scale = fit_ceiling(100, 4_000, budget_bytes, |s| {
        fixed + render_at_scale(s).iter().map(|(l, ..)| l.len()).sum::<usize>()
    })
    .unwrap_or(100);
    let rendered = render_at_scale(best_scale);

    let mut out = heading;
    out += &fold_line;
    let mut j = Vec::with_capacity(shown.len());
    for (it, (line, body, trunc)) in shown.iter().zip(rendered) {
        out += &line;
        j.push(item_json(id, it, &body, trunc));
    }
    (out, json!(j), omitted_json)
}
