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
use std::collections::HashMap;

/// Newest user messages always protected from any helper skip list.
const LATEST: usize = 4;
/// Minimum floor (chars) for emergency physical-window water-filling; never drops an entry.
const HARD_FLOOR: usize = 64;
/// Pasted attachment size above which pasted text is replaced by an inline pointer right away
/// so a large pasted log never crowds out Sections 2-3 or pushes the start budget up.
const PASTE_SOFT: usize = 1_200;
/// Short user reply ceiling (chars) below which we quote the end of the preceding agent message.
const SHORT_REPLY: usize = 80;
/// Tail of the preceding agent prompt quoted for a short user reply (chars).
const REPLY_CTX: usize = 240;

const HEAD: &str = "\n=== 1. USER RULES, DECISIONS & CORRECTIONS (AUTHORITATIVE) ===\n\
All user messages, lead/peer instructions, card answers, and kept lines in chronological order (oldest first; where two disagree, the newest wins). \
Standing rules, decisions, corrections, and preferences remain in force; one-off task requests from earlier turns that were already answered are historical context only.\n";

/// Last `max` chars of `s` on one line, snapped forward to a word boundary when cut.
fn end_quote(s: &str, max: usize) -> String {
    let flat = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let n = flat.chars().count();
    if n <= max {
        return flat;
    }
    let tail: String = flat.chars().skip(n - max).collect();
    let trimmed = tail.split_once(' ').map_or(tail.as_str(), |(_, r)| r);
    format!("…{trimmed}")
}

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

fn when_opt(ts: u64) -> String {
    match ts {
        0 => String::new(),
        ts => format!(" {}", records::when(ts)),
    }
}

struct Collected {
    brief: Option<String>,
    items: Vec<Item>,
    superseded: Vec<(String, String)>,
}

fn collect(spec: &Spec, p: &Past, superseded: &HashMap<String, String>) -> Collected {
    let id = spec.id.as_str();
    let brief = note::brief(spec);
    // A `!` command's output reads as theirs too, but is no word of theirs.
    let is_user = |e: &&Entry| e.from == "user" && e.who.is_empty();
    let is_direct = |e: &&Entry| is_user(e) || e.from == "peer";
    let first = (p.entries.iter()).find(|e| is_user(e) || e.from == "peer" && brief.is_none());

    let mut ordered: Vec<((u64, u8, u64), Item)> = Vec::new();
    if let Some(e) = first {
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
        let k = records::key(&e.at);
        ordered.push((
            (e.ts, k.0, k.1),
            Item {
                prefix: format!("- [{id}#{}{} goal]", e.at, when_opt(e.ts)),
                asked: String::new(),
                body: said.trim_end().to_string(),
                typed,
                files,
                pointer: format!("`brigadier read {id}#{}`", e.at),
                core: true,
            },
        ));
    }

    for (idx, l) in crate::keeps::list(&spec.dir).into_iter().enumerate() {
        ordered.push((
            (l.ts, 2, idx as u64),
            Item {
                prefix: format!("- [kept{}]", when_opt(l.ts)),
                asked: String::new(),
                body: l.text.trim().to_string(),
                typed: None,
                files: String::new(),
                pointer: "`brigadier keep`".into(),
                core: true,
            },
        ));
    }

    let users: Vec<(usize, &Entry)> = p
        .entries
        .iter()
        .enumerate()
        .filter(|(_, e)| is_direct(e) && first.is_none_or(|f| f.at != e.at))
        .collect();
    let latest_from = users.len().saturating_sub(LATEST);

    let mut marked_sup: Vec<(String, String)> = Vec::new();
    for (i, &(orig_idx, e)) in users.iter().enumerate() {
        let is_latest = i >= latest_from;
        let is_peer = e.from == "peer";
        if !is_latest
            && !is_peer
            && let Some(new_at) = superseded.get(&e.at)
        {
            marked_sup.push((e.at.clone(), new_at.clone()));
            continue;
        }
        let said = words(&spec.dir, e);
        let said = if is_peer {
            peer_body(&e.who, &said)
        } else {
            said
        };
        let trimmed = said.trim();
        if trimmed.is_empty() && e.sent.is_empty() {
            continue;
        }
        let asked =
            if trimmed.chars().count() <= SHORT_REPLY && e.sent.is_empty() && e.pasted.is_empty() {
                p.entries[..orig_idx]
                    .iter()
                    .rev()
                    .take_while(|prev| !matches!(prev.from, "user" | "peer"))
                    .find(|prev| prev.from == "agent" && !prev.text.trim().is_empty())
                    .map(|prev| {
                        format!(
                            "in reply to #{}: \"{}\"",
                            prev.at,
                            end_quote(&prev.text, REPLY_CTX)
                        )
                    })
                    .unwrap_or_default()
            } else {
                String::new()
            };
        let files = if e.sent.is_empty() {
            String::new()
        } else {
            format!(" [files: {}]", e.sent.join(", "))
        };
        let typed = (!e.pasted.is_empty()).then(|| {
            let t = e.text.trim_end();
            if is_peer {
                peer_body(&e.who, t)
            } else {
                t.to_string()
            }
        });
        let kind = if is_peer { "peer" } else { "user" };
        let k = records::key(&e.at);
        ordered.push((
            (e.ts, k.0, k.1),
            Item {
                prefix: format!("- [{id}#{}{} {kind}]", e.at, when_opt(e.ts)),
                asked,
                body: said.trim_end().to_string(),
                typed,
                files,
                pointer: format!("`brigadier read {id}#{}`", e.at),
                core: is_latest || is_peer,
            },
        ));
    }

    for (at, text, by, ord) in &p.answers {
        let who = match by.as_str() {
            "" => String::new(),
            by => format!(" from {by}"),
        };
        let ts = p.answered.get(at).copied().unwrap_or(0);
        let asked = p
            .asked
            .get(at)
            .map(|a| a.split_whitespace().collect::<Vec<_>>().join(" "))
            .unwrap_or_default();
        ordered.push((
            (ts, ord.0, ord.1),
            Item {
                prefix: format!("- [{id}#{at}{} answer{who}]", when_opt(ts)),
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
    let items = ordered.into_iter().map(|(_, item)| item).collect();
    Collected {
        brief,
        items,
        superseded: marked_sup,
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
    let empty = c.brief.is_none() && c.items.is_empty() && c.superseded.is_empty();
    if empty {
        out += "(no user messages yet)\n";
        return out;
    }
    if let Some(b) = &c.brief {
        let body = cut_signed(b, brief_lim, &format!("`brigadier read {id} --note`"));
        out += &format!("Your brief from your lead, verbatim:\n{body}\n");
    }
    for p in &c.items {
        let lim = if p.core { core_lim } else { user_lim };
        out += &p.render(q_lim, lim, shrink_pastes);
    }
    if !c.superseded.is_empty() {
        let refs: Vec<String> = c
            .superseded
            .iter()
            .map(|(old, new)| format!("{id}#{old}->{id}#{new}"))
            .collect();
        out += &format!(
            "- (Superseded messages omitted: {}; read any with `brigadier read {id}#<n>`)\n",
            refs.join(", ")
        );
    }
    out
}

/// Renders Section 1 verbatim for typed words, card answers, and kept lines; shrinks large pasted
/// attachments (> PASTE_SOFT) inline with their read pointer so pastes never crowd out live state.
pub(super) fn render_all(spec: &Spec, p: &Past, superseded: &HashMap<String, String>) -> String {
    let c = collect(spec, p, superseded);
    render_with(
        &spec.id,
        &c,
        usize::MAX,
        usize::MAX,
        usize::MAX,
        usize::MAX,
        true,
    )
}

/// Emergency ceiling fit when Section 1 alone exceeds `hard_room`. Never drops any entry:
/// water-fills the longest ordinary user messages first, then core items last — every cut marked
/// with an explicit inline pointer.
pub(super) fn render_fit_hard(
    spec: &Spec,
    p: &Past,
    superseded: &HashMap<String, String>,
    max_tok: usize,
) -> String {
    let c = collect(spec, p, superseded);
    let id = spec.id.as_str();
    let full = render_with(id, &c, usize::MAX, usize::MAX, usize::MAX, usize::MAX, true);
    if tokens(&full) <= max_tok {
        return full;
    }
    let max_user = c
        .items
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
        .items
        .iter()
        .filter(|p| p.core)
        .map(|p| p.body.chars().count().max(p.asked.chars().count()))
        .chain(c.brief.iter().map(|b| b.chars().count()))
        .max()
        .unwrap_or(HARD_FLOOR);
    let lim = super::fit_ceiling(HARD_FLOOR, max_core.max(HARD_FLOOR), max_tok, |m| {
        tokens(&render_with(id, &c, m, m, m, HARD_FLOOR.min(m), true))
    })
    .unwrap_or(HARD_FLOOR);
    render_with(id, &c, lim, lim, lim, HARD_FLOOR.min(lim), true)
}
