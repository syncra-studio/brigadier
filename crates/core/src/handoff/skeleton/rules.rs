//! Section 1 of a hand-off: every authoritative user rule, decision, correction, card answer,
//! kept line, opening goal, and worker brief — in any language, any phrasing, any length.
//! Never drops any entry and never cuts silently: only when Section 1 alone exceeds the model's
//! physical window ceiling are the longest entries water-filled with explicit inline pointers.

use super::super::estimate::tokens;
use super::super::text::{snap_head, snap_tail};
use super::super::{Past, note, records};
use super::blocks::{after_brief, peer_body, words};
use crate::Spec;
use crate::archive::Entry;
use std::collections::{HashMap, HashSet};

/// Newest user messages always protected from any helper skip list.
const LATEST: usize = 4;
/// Minimum floor (chars) for emergency physical-window water-filling; never drops an entry.
const HARD_FLOOR: usize = 64;
/// Higher floor for `brigadier keep` lines & card answers so short kept invariants stay whole.
const KEPT_FLOOR: usize = 160;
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

/// Cuts `s` to `max` chars snapped on both edges to word/run boundaries with a compact inline
/// sign pointing to `tag`, returning `(text, cut)`. Never emits a half word or half value, never
/// cuts silently, and never returns a string longer than `s` itself.
fn cut_signed(s: &str, max: usize, tag: &str) -> (String, bool) {
    let s = s.trim_end();
    let n = s.chars().count();
    if n <= max {
        return (s.to_string(), false);
    }
    let a = (max * 2 / 3).max(20);
    let b = (max / 3).min(n.saturating_sub(a + 1));
    let start = snap_head(s, a);
    let end = if b >= 14 { snap_tail(s, b) } else { "" };
    let shown = start.chars().count() + end.chars().count();
    let cut = n.saturating_sub(shown);
    let candidate = match (start.is_empty(), end.is_empty()) {
        (true, true) => format!("...[+{cut}c; {tag}]"),
        (true, false) => format!("...[+{cut}c; {tag}]... {end}"),
        (false, true) => format!("{start} ...[+{cut}c; {tag}]"),
        (false, false) => format!("{start} ...[+{cut}c; {tag}]... {end}"),
    };
    if candidate.len() + 24 >= s.len() {
        return (s.to_string(), false);
    }
    (candidate, true)
}

struct Item {
    at: String,
    prefix: String,
    asked: String,
    body: String,
    typed: Option<String>,
    files: String,
    pointer: String,
    tag: String,
    kept: bool,
    core: bool,
}

impl Item {
    /// Returns `(rendered_line, any_cut, body_cut)` where `body_cut` tracks whether the entry's
    /// body itself was truncated (paste trim or ceiling cut).
    fn render(&self, q_lim: usize, body_lim: usize) -> (String, bool, bool) {
        let mut any_cut = false;
        let asked = if self.asked.is_empty() {
            String::new()
        } else {
            let (q, cut) = cut_signed(&self.asked, q_lim, &self.tag);
            any_cut |= cut;
            format!(" ({q})")
        };
        let (raw, paste_cut) = match &self.typed {
            Some(t) if self.body.chars().count() > t.chars().count() + PASTE_SOFT => {
                let extra = self.body.chars().count().saturating_sub(t.chars().count());
                let base = t.trim_end();
                let s = if base.is_empty() {
                    format!(
                        "{} ...[pasted text truncated ({extra} chars); full: {}]",
                        snap_head(&self.body, PASTE_SOFT),
                        self.pointer
                    )
                } else {
                    format!(
                        "{base} ...[pasted text truncated ({extra} chars); full: {}]",
                        self.pointer
                    )
                };
                (s, true)
            }
            _ => (self.body.clone(), false),
        };
        let (body, cut) = cut_signed(&raw, body_lim, &self.tag);
        any_cut |= cut;
        (
            format!("{}{asked} {body}{}\n", self.prefix, self.files),
            any_cut,
            paste_cut || cut,
        )
    }
}

fn when_opt(ts: u64) -> String {
    match ts {
        0 => String::new(),
        ts => format!(" {}", records::when(ts)),
    }
}

struct Collected {
    brief: Option<(String, String, Option<String>)>,
    items: Vec<Item>,
    superseded: Vec<(String, String)>,
}

fn collect(spec: &Spec, p: &Past, superseded: &HashMap<String, String>) -> Collected {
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
            Some(e) => (format!(" ({id}#{}{})", e.at, when_opt(e.ts)), Some(e.at.clone())),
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
                tag: format!("#{}", e.at),
                kept: false,
                core: true,
            },
        ));
    }

    for (idx, l) in crate::keeps::list(&spec.dir).into_iter().enumerate() {
        ordered.push((
            (l.ts, 2, idx as u64),
            Item {
                at: String::new(),
                prefix: format!("- [kept{}]", when_opt(l.ts)),
                asked: String::new(),
                body: l.text.trim().to_string(),
                typed: None,
                files: String::new(),
                pointer: "`brigadier keep`".into(),
                tag: "keep".into(),
                kept: true,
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
                tag: format!("#{}", e.at),
                kept: false,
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
                at: at.clone(),
                prefix: format!("- [{id}#{at}{} answer{who}]", when_opt(ts)),
                asked,
                body: text.trim().to_string(),
                typed: None,
                files: String::new(),
                pointer: format!("`brigadier read {id}#{at}`"),
                tag: format!("#{at}"),
                kept: true,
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

/// Renders decisions with ceilings `[q_lim, kept_lim, core_lim, user_lim]`, returning
/// `(text, whole_ats, present_ats)` where `whole_ats` are refs shown whole and `present_ats`
/// includes every ref represented under Decisions (whole, paste-cut with ref, or verbatim brief).
fn render_with(
    id: &str,
    c: &Collected,
    [q_lim, kept_lim, core_lim, user_lim]: [usize; 4],
) -> (String, HashSet<String>, HashSet<String>) {
    let mut out = String::new();
    let mut whole_ats = HashSet::new();
    let mut present_ats = HashSet::new();
    if let Some((meta, b, at)) = &c.brief {
        out += &format!("\nYour brief from your lead{meta}, verbatim:\n{b}\n");
        if let Some(a) = at {
            whole_ats.insert(a.clone());
            present_ats.insert(a.clone());
        }
    }
    out += HEAD_NOTE;
    if c.items.is_empty() && c.superseded.is_empty() {
        out += "(no user messages, card answers, or kept lines yet)\n";
        return (out, whole_ats, present_ats);
    }
    let mut any_cut = false;
    for p in &c.items {
        let lim = if p.kept {
            kept_lim
        } else if p.core {
            core_lim
        } else {
            user_lim
        };
        let (line, cut, body_cut) = p.render(q_lim, lim);
        any_cut |= cut;
        if !p.at.is_empty() {
            present_ats.insert(p.at.clone());
            if !body_cut {
                whole_ats.insert(p.at.clone());
            }
        }
        out += &line;
    }
    if any_cut {
        out += &format!(
            "- (Entries marked `[+Nc; #ref]` were shortened to stay under the context ceiling; read any whole with `brigadier read {id}#<n>` or `brigadier keep`.)\n"
        );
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
    (out, whole_ats, present_ats)
}

/// Renders decisions verbatim for typed words, card answers, and kept lines; shrinks large pasted
/// attachments (> PASTE_SOFT) inline with their read pointer so pastes never crowd out Sections 2-3.
pub(in crate::handoff) fn render_all(
    spec: &Spec,
    p: &Past,
    superseded: &HashMap<String, String>,
) -> (String, HashSet<String>) {
    let c = collect(spec, p, superseded);
    let (text, whole, _) = render_with(&spec.id, &c, [usize::MAX; 4]);
    (text, whole)
}

/// Same as `render_all`, returning the set of every frame ref present under Decisions (whole,
/// paste-cut with ref, or verbatim brief) so `brigadier now` never emits a false section pointer.
pub(in crate::handoff) fn render_all_with_refs(
    spec: &Spec,
    p: &Past,
    superseded: &HashMap<String, String>,
) -> (String, HashSet<String>) {
    let c = collect(spec, p, superseded);
    let (text, _, present) = render_with(&spec.id, &c, [usize::MAX; 4]);
    (text, present)
}

/// Emergency ceiling fit when Section 1 alone exceeds `hard_room`. Never drops any entry:
/// water-fills ordinary user messages first, then long card questions, then non-kept core items,
/// keeping `brigadier keep` lines and card answers whole longest.
pub(super) fn render_fit_hard(
    spec: &Spec,
    p: &Past,
    superseded: &HashMap<String, String>,
    max_tok: usize,
) -> (String, HashSet<String>) {
    let c = collect(spec, p, superseded);
    let id = spec.id.as_str();
    let (t, w, _) = render_with(id, &c, [usize::MAX; 4]);
    if tokens(&t) <= max_tok {
        return (t, w);
    }
    let tok_of = |lims| tokens(&render_with(id, &c, lims).0);
    let max_user = c
        .items
        .iter()
        .filter(|p| !p.core)
        .map(|p| p.body.chars().count())
        .max()
        .unwrap_or(0);
    if max_user > HARD_FLOOR
        && let Some(u) = super::fit_ceiling(HARD_FLOOR, max_user, max_tok, |u| {
            tok_of([usize::MAX, usize::MAX, usize::MAX, u])
        })
    {
        let (t, w, _) = render_with(id, &c, [usize::MAX, usize::MAX, usize::MAX, u]);
        return (t, w);
    }
    let max_q = c
        .items
        .iter()
        .map(|p| p.asked.chars().count())
        .max()
        .unwrap_or(0);
    if max_q > HARD_FLOOR
        && let Some(q) = super::fit_ceiling(HARD_FLOOR, max_q, max_tok, |q| {
            tok_of([q, usize::MAX, usize::MAX, HARD_FLOOR])
        })
    {
        let (t, w, _) = render_with(id, &c, [q, usize::MAX, usize::MAX, HARD_FLOOR]);
        return (t, w);
    }
    let max_core = c
        .items
        .iter()
        .filter(|p| p.core && !p.kept)
        .map(|p| p.body.chars().count())
        .max()
        .unwrap_or(0);
    if max_core > HARD_FLOOR
        && let Some(m) = super::fit_ceiling(HARD_FLOOR, max_core, max_tok, |m| {
            tok_of([HARD_FLOOR, usize::MAX, m, HARD_FLOOR])
        })
    {
        let (t, w, _) = render_with(id, &c, [HARD_FLOOR, usize::MAX, m, HARD_FLOOR]);
        return (t, w);
    }
    let max_kept = c
        .items
        .iter()
        .filter(|p| p.kept)
        .map(|p| p.body.chars().count())
        .max()
        .unwrap_or(KEPT_FLOOR);
    let k = super::fit_ceiling(KEPT_FLOOR, max_kept.max(KEPT_FLOOR), max_tok, |k| {
        tok_of([HARD_FLOOR, k, HARD_FLOOR, HARD_FLOOR])
    })
    .unwrap_or(KEPT_FLOOR);
    let (t, w, _) = render_with(id, &c, [HARD_FLOOR, k, HARD_FLOOR, HARD_FLOOR]);
    (t, w)
}
