//! Section 1 of a hand-off: every authoritative user rule, decision, correction, card answer,
//! kept line, opening goal, and worker brief — in any language, any phrasing, any length.
//! Never drops or cuts an entry; only a large paste stands as its pointer.

use super::super::text::{snap_head, snap_tail};
use super::super::{Past, note, records};
use super::blocks::{after_brief, peer_body, words};
use crate::Spec;
use crate::archive::Entry;
use std::collections::HashSet;

/// Pasted attachment size above which pasted text is replaced by an inline pointer right away
/// so a large pasted log never crowds out Sections 2-3 or pushes the start budget up.
const PASTE_SOFT: usize = 1_200;
/// Short user reply ceiling (chars) below which we quote the end of the preceding agent message.
const SHORT_REPLY: usize = 80;
/// Tail of the preceding agent prompt quoted for a short user reply (chars).
const REPLY_CTX: usize = 240;

const HEAD_NOTE: &str = "\nAll user messages, lead/peer instructions, card answers, and kept lines in chronological order (oldest first; where two disagree, the newest wins). \
Standing rules, decisions, corrections, and preferences remain in force; earlier answered one-off requests are historical context only.\n";

/// Last `max` chars of `s` on one line, snapped forward to a word/run boundary when cut.
fn end_quote(s: &str, max: usize) -> String {
    let flat = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= max {
        return flat;
    }
    format!("…{}", snap_tail(&flat, max))
}

struct Item {
    at: String,
    prefix: String,
    asked: String,
    body: String,
    typed: Option<String>,
    files: String,
    pointer: String,
}

impl Item {
    /// Returns `(rendered_line, paste_cut)`.
    fn render(&self) -> (String, bool) {
        let asked = match self.asked.as_str() {
            "" => String::new(),
            q => format!(" ({q})"),
        };
        let (body, cut) = match &self.typed {
            Some(t) if self.body.chars().count() > t.chars().count() + PASTE_SOFT => {
                let extra = self.body.chars().count().saturating_sub(t.chars().count());
                let base = match t.trim_end() {
                    "" => snap_head(&self.body, PASTE_SOFT),
                    base => base,
                };
                let s = format!(
                    "{base} ...[pasted text truncated ({extra} chars); full: {}]",
                    self.pointer
                );
                (s, true)
            }
            _ => (self.body.clone(), false),
        };
        (
            format!("{}{asked} {body}{}\n", self.prefix, self.files),
            cut,
        )
    }
}

fn when_opt(ts: u64) -> String {
    match ts {
        0 => String::new(),
        ts => format!(" {}", records::when(ts)),
    }
}

/// The worker's brief: its heading's reference and time, its words, and that reference.
type Brief = (String, String, Option<String>);

fn collect(spec: &Spec, p: &Past) -> (Option<Brief>, Vec<Item>) {
    let id = spec.id.as_str();
    let (brief_raw, lead) = (note::brief(spec), note::lead(spec));
    let is_user = |e: &&Entry| e.from == "user" && e.who.is_empty();
    let is_direct = |e: &&Entry| is_user(e) || e.from == "peer";
    let first = (p.entries.iter()).find(|e| is_user(e) || e.from == "peer" && brief_raw.is_none());

    // Tag the brief heading with the ref/time of the peer message carrying it; extra words written
    // alongside the brief in that same message are kept below (never dropped).
    let brief_bt = brief_raw
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let brief_src = brief_bt.and_then(|bt| {
        p.entries
            .iter()
            .find(|e| e.from == "peer" && words(&spec.dir, e).contains(bt))
    });
    let brief = brief_raw.as_ref().map(|b| {
        let (meta, at) = match brief_src {
            Some(e) => (
                format!(" ({id}#{}{})", e.at, when_opt(e.ts)),
                Some(e.at.clone()),
            ),
            None => (String::new(), None),
        };
        (meta, b.clone(), at)
    });

    let mut ordered: Vec<((u64, u8, u64), Item)> = Vec::new();
    if let Some(e) = first {
        let k = records::key(&e.at);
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
        ordered.push((
            (e.ts, k.0, k.1),
            Item {
                at: e.at.clone(),
                prefix: format!("- [{id}#{}{} goal]", e.at, when_opt(e.ts)),
                asked: String::new(),
                body: said.trim_end().to_string(),
                typed,
                files,
                pointer: format!("`brigadier read {id}#{}`", e.at),
            },
        ));
    }

    for (idx, l) in crate::keeps::list(&spec.dir).into_iter().enumerate() {
        let from = match l.from.as_str() {
            "" => String::new(),
            from => format!(" {from}"),
        };
        ordered.push((
            (l.ts, 2, idx as u64),
            Item {
                at: String::new(),
                prefix: format!("- [kept{from}{}]", when_opt(l.ts)),
                asked: String::new(),
                body: l.text.trim().to_string(),
                typed: None,
                files: String::new(),
                pointer: "`brigadier keep`".into(),
            },
        ));
    }

    let users: Vec<(usize, &Entry)> = p
        .entries
        .iter()
        .enumerate()
        .filter(|(_, e)| is_direct(e) && first.is_none_or(|f| f.at != e.at))
        .collect();
    for (orig_idx, e) in users {
        let is_peer = e.from == "peer";
        let raw = words(&spec.dir, e);
        let said = if is_peer {
            match brief_bt {
                Some(bt) if raw.contains(bt) => after_brief(&e.who, &raw, bt),
                _ => peer_body(&e.who, &raw),
            }
        } else {
            raw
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
                    .find(|prev| records::real_reply(prev))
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
        let kind = if !is_peer {
            "user".into()
        } else if lead.as_deref().is_some_and(|l| l == e.who) {
            format!("from lead {}", e.who)
        } else if !e.who.is_empty() {
            format!("from {}", e.who)
        } else {
            "peer".into()
        };
        let k = records::key(&e.at);
        ordered.push((
            (e.ts, k.0, k.1),
            Item {
                at: e.at.clone(),
                prefix: format!("- [{id}#{}{} {kind}]", e.at, when_opt(e.ts)),
                asked,
                body: said.trim_end().to_string(),
                typed,
                files,
                pointer: format!("`brigadier read {id}#{}`", e.at),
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
                at: at.clone(),
                prefix: format!("- [{id}#{at}{} answer{who}]", when_opt(ts)),
                asked,
                body: text.trim().to_string(),
                typed: None,
                files: String::new(),
                pointer: format!("`brigadier read {id}#{at}`"),
            },
        ));
    }

    ordered.sort_by_key(|(ord, _)| *ord);
    let items = ordered.into_iter().map(|(_, item)| item).collect();
    (brief, items)
}

/// Renders all standing decisions, rules, answers, kept lines, and user words whole, a large paste
/// (> PASTE_SOFT) as its read pointer, returning `(text, whole_ats, present_ats)`: the refs shown
/// whole, and every ref represented here, so `brigadier now` repeats none and never points wrong.
pub(in crate::handoff) fn render_all_with_refs(
    spec: &Spec,
    p: &Past,
) -> (String, HashSet<String>, HashSet<String>) {
    let (brief, items) = collect(spec, p);
    let mut out = String::new();
    let mut whole_ats = HashSet::new();
    let mut present_ats = HashSet::new();
    if let Some((meta, b, at)) = brief {
        out += &format!("\nYour brief from your lead{meta}, verbatim:\n{b}\n");
        whole_ats.extend(at.clone());
        present_ats.extend(at);
    }
    out += HEAD_NOTE;
    if items.is_empty() {
        out += "(no user messages, card answers, or kept lines yet)\n";
    }
    for item in items {
        let (line, cut) = item.render();
        out += &line;
        if !item.at.is_empty() {
            if !cut {
                whole_ats.insert(item.at.clone());
            }
            present_ats.insert(item.at);
        }
    }
    (out, whole_ats, present_ats)
}
