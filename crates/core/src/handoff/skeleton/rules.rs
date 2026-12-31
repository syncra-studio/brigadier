//! Section 1 of a hand-off: every authoritative user rule, decision, correction, card answer,
//! kept line, opening goal, and worker brief — in any language, any phrasing, any length.
//! Never drops any entry and never cuts silently: only when Section 1 alone exceeds the model's
//! physical window ceiling are the longest entries water-filled with explicit inline pointers.

use super::super::estimate::tokens;
use super::super::text::head;
use super::super::{Past, note, records};
use super::blocks::{peer_body, words};
use crate::Spec;
use crate::archive::Entry;
use std::collections::{HashMap, HashSet};

/// Newest user messages always protected from any helper skip list.
const LATEST: usize = 4;
/// Minimum floor (chars) for emergency physical-window water-filling; never drops an entry.
const HARD_FLOOR: usize = 64;
/// Pasted attachment size above which huge pastes shrink before typed words in window emergencies.
const PASTE_SOFT: usize = 1_200;

const HEAD: &str = "\n=== 1. USER RULES, DECISIONS & CORRECTIONS (AUTHORITATIVE) ===\n\
All user messages, card answers, and kept lines in chronological order (oldest first; where two disagree, the newest wins). \
Standing rules, decisions, corrections, and preferences remain in force; one-off task requests from earlier turns that were already answered are historical context only.\n";

/// Cuts `s` to `max` chars with an explicit inline sign pointing to the full record. Never silent.
fn cut_signed(s: &str, max: usize, pointer: &str) -> String {
    let s = s.trim_end();
    let n = s.chars().count();
    if n <= max {
        return s.to_string();
    }
    let a = (max * 2 / 3).max(24);
    let b = (max / 3).min(n.saturating_sub(a + 1));
    let cut = n.saturating_sub(a + b);
    let start = head(s, a);
    let start = start.trim_end_matches('…').trim_end();
    if b >= 16 {
        let end: String = s.chars().skip(n - b).collect();
        format!("{start} ...[truncated {cut} chars; full: {pointer}]... {end}")
    } else {
        format!("{start} ...[truncated {cut} chars; full: {pointer}]")
    }
}

struct Item {
    prefix: String,
    asked: String,
    body: String,
    /// Separate typed text when the message also carried pasted files, so huge pastes shrink first.
    typed: Option<String>,
    files: String,
    pointer: String,
    /// True for kept lines, card answers, brief, goal, and the newest user messages.
    core: bool,
}

impl Item {
    fn render(&self, q_lim: usize, body_lim: usize, shrink_pastes: bool) -> String {
        let asked = if self.asked.is_empty() {
            String::new()
        } else {
            let q = cut_signed(&self.asked, q_lim, &self.pointer);
            format!(" ({q})")
        };
        let raw = match (&self.typed, shrink_pastes) {
            (Some(t), true) if self.body.chars().count() > t.chars().count() + PASTE_SOFT => {
                let extra = self.body.chars().count().saturating_sub(t.chars().count());
                let base = t.trim_end();
                if base.is_empty() {
                    format!(
                        "{} ...[pasted text truncated ({extra} chars); full: {}]",
                        head(&self.body, PASTE_SOFT).trim_end_matches('…'),
                        self.pointer
                    )
                } else {
                    format!(
                        "{base} ...[pasted text truncated ({extra} chars); full: {}]",
                        self.pointer
                    )
                }
            }
            _ => self.body.clone(),
        };
        let body = cut_signed(&raw, body_lim, &self.pointer);
        format!("{}{asked} {body}{}\n", self.prefix, self.files)
    }
}

struct Collected {
    brief: Option<String>,
    goal: Option<Item>,
    kept: Vec<Item>,
    pins: Vec<Item>,
}

fn collect(spec: &Spec, p: &Past, skip: &HashSet<String>) -> Collected {
    let id = spec.id.as_str();
    let brief = note::brief(spec);
    // A `!` command's output reads as theirs too, but is no word of theirs.
    let is_user = |e: &&Entry| e.from == "user" && e.who.is_empty();
    let first = (p.entries.iter()).find(|e| is_user(e) || e.from == "peer" && brief.is_none());

    let goal = first.map(|e| {
        let said = words(&spec.dir, e);
        let said = match e.from {
            "peer" => peer_body(&e.who, &said),
            _ => said,
        };
        let files = if e.sent.is_empty() {
            String::new()
        } else {
            format!(" [files: {}]", e.sent.join(", "))
        };
        let typed = (!e.pasted.is_empty()).then(|| e.text.trim_end().to_string());
        Item {
            prefix: format!("- [{id}#{} goal]", e.at),
            asked: String::new(),
            body: said.trim_end().to_string(),
            typed,
            files,
            pointer: format!("`brigadier read {id}#{}`", e.at),
            core: true,
        }
    });

    let kept: Vec<Item> = crate::keeps::list(&spec.dir)
        .into_iter()
        .map(|l| {
            let t = match l.ts {
                0 => String::new(),
                ts => format!(" {}", records::when(ts)),
            };
            Item {
                prefix: format!("- [kept{t}]"),
                asked: String::new(),
                body: l.text.trim().to_string(),
                typed: None,
                files: String::new(),
                pointer: "`brigadier keep`".into(),
                core: true,
            }
        })
        .collect();

    let users: Vec<&Entry> = (p.entries.iter().filter(is_user))
        .filter(|e| first.is_none_or(|f| f.at != e.at))
        .collect();
    let latest_from = users.len().saturating_sub(LATEST);

    // Exact-identical plain repeats (e.g. repeated "continue" / "ok") keep only the newest ref.
    let mut newest_dup: HashMap<&str, usize> = HashMap::new();
    for (i, e) in users.iter().enumerate() {
        if e.sent.is_empty() && e.pasted.is_empty() {
            let t = e.text.trim();
            if !t.is_empty() {
                newest_dup.insert(t, i);
            }
        }
    }

    let mut ordered: Vec<((u8, u64), Item)> = Vec::new();
    for (i, e) in users.iter().enumerate() {
        let is_latest = i >= latest_from;
        if !is_latest && skip.contains(&e.at) {
            continue;
        }
        let said = words(&spec.dir, e);
        let trimmed = said.trim();
        if trimmed.is_empty() && e.sent.is_empty() {
            continue;
        }
        if e.sent.is_empty()
            && e.pasted.is_empty()
            && newest_dup.get(e.text.trim()).is_some_and(|&n| n != i)
        {
            continue;
        }
        let files = if e.sent.is_empty() {
            String::new()
        } else {
            format!(" [files: {}]", e.sent.join(", "))
        };
        let typed = (!e.pasted.is_empty()).then(|| e.text.trim_end().to_string());
        ordered.push((
            records::key(&e.at),
            Item {
                prefix: format!("- [{id}#{} user]", e.at),
                asked: String::new(),
                body: said.trim_end().to_string(),
                typed,
                files,
                pointer: format!("`brigadier read {id}#{}`", e.at),
                core: is_latest,
            },
        ));
    }

    for (at, text, by, ord) in &p.answers {
        let who = match by.as_str() {
            "" => String::new(),
            by => format!(" from {by}"),
        };
        let asked = p
            .asked
            .get(at)
            .map(|a| a.split_whitespace().collect::<Vec<_>>().join(" "))
            .unwrap_or_default();
        ordered.push((
            *ord,
            Item {
                prefix: format!("- [{id}#{at} answer{who}]"),
                asked,
                body: text.trim().to_string(),
                typed: None,
                files: String::new(),
                pointer: format!("`brigadier read {id}#{at}`"),
                core: true,
            },
        ));
    }

    ordered.sort_by_key(|(ord, _)| *ord);
    let pins = ordered.into_iter().map(|(_, item)| item).collect();
    Collected {
        brief,
        goal,
        kept,
        pins,
    }
}

fn render_with(
    id: &str,
    c: &Collected,
    brief_lim: usize,
    q_lim: usize,
    core_lim: usize,
    user_lim: usize,
    shrink_pastes: bool,
) -> String {
    let mut out = String::from(HEAD);
    let empty = c.brief.is_none() && c.goal.is_none() && c.kept.is_empty() && c.pins.is_empty();
    if empty {
        out += "(no user messages yet)\n";
        return out;
    }
    if let Some(b) = &c.brief {
        let body = cut_signed(b, brief_lim, &format!("`brigadier read {id} --note`"));
        out += &format!("Your brief from your lead, verbatim:\n{body}\n");
    }
    if let Some(g) = &c.goal {
        out += &g.render(q_lim, core_lim, shrink_pastes);
    }
    for k in &c.kept {
        out += &k.render(q_lim, core_lim, false);
    }
    for p in &c.pins {
        let lim = if p.core { core_lim } else { user_lim };
        out += &p.render(q_lim, lim, shrink_pastes);
    }
    out
}

/// Renders Section 1 completely verbatim: zero drops, zero truncation, any language, any length.
pub(super) fn render_all(spec: &Spec, p: &Past, skip: &HashSet<String>) -> String {
    let c = collect(spec, p, skip);
    render_with(
        &spec.id,
        &c,
        usize::MAX,
        usize::MAX,
        usize::MAX,
        usize::MAX,
        false,
    )
}

/// Emergency physical-window fit when Section 1 alone exceeds the model's real context window.
/// Never drops any entry: shrinks large pastes first, then water-fills the longest ordinary user
/// messages, then core items last — every cut marked with an explicit inline pointer.
pub(super) fn render_fit_hard(
    spec: &Spec,
    p: &Past,
    skip: &HashSet<String>,
    max_tok: usize,
) -> String {
    let c = collect(spec, p, skip);
    let id = spec.id.as_str();
    let full = render_with(
        id,
        &c,
        usize::MAX,
        usize::MAX,
        usize::MAX,
        usize::MAX,
        false,
    );
    if tokens(&full) <= max_tok {
        return full;
    }
    let no_paste = render_with(id, &c, usize::MAX, usize::MAX, usize::MAX, usize::MAX, true);
    if tokens(&no_paste) <= max_tok {
        return no_paste;
    }
    let max_user = c
        .pins
        .iter()
        .filter(|p| !p.core)
        .map(|p| p.body.chars().count())
        .max()
        .unwrap_or(0);
    if max_user > HARD_FLOOR
        && let Some(u) = super::fit_ceiling(HARD_FLOOR, max_user, max_tok, |u| {
            tokens(&render_with(
                id,
                &c,
                usize::MAX,
                usize::MAX,
                usize::MAX,
                u,
                true,
            ))
        })
    {
        return render_with(id, &c, usize::MAX, usize::MAX, usize::MAX, u, true);
    }
    let max_core = c
        .pins
        .iter()
        .filter(|p| p.core)
        .map(|p| p.body.chars().count().max(p.asked.chars().count()))
        .chain(c.kept.iter().map(|k| k.body.chars().count()))
        .chain(c.goal.iter().map(|g| g.body.chars().count()))
        .chain(c.brief.iter().map(|b| b.chars().count()))
        .max()
        .unwrap_or(HARD_FLOOR);
    let lim = super::fit_ceiling(HARD_FLOOR, max_core.max(HARD_FLOOR), max_tok, |m| {
        tokens(&render_with(id, &c, m, m, m, HARD_FLOOR.min(m), true))
    })
    .unwrap_or(HARD_FLOOR);
    render_with(id, &c, lim, lim, lim, HARD_FLOOR.min(lim), true)
}
