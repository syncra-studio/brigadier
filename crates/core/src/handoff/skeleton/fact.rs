//! Depth-1 archived fact extraction and rendering for Section 2 of skeleton hand-off packets.

use super::super::text::{head, snap_head, snap_tail};
use super::blocks::clean;
use crate::archive::Entry;

/// An archived turn's final reply, worker report head, and long-message clip ceiling, in chars.
pub(super) const REPLY: usize = 2_000;
const REPORT: usize = 400;
pub(super) const LONG_FACT: usize = 5_000;

/// Parses the integer immediately preceding one of `labels` as whole tokens (e.g. `10 rejected`,
/// `3 findings`, `1 finding`), so `"10 rejected"` never matches `"0 rejected"`.
fn count_before(tokens: &[&str], labels: &[&str]) -> Option<u64> {
    tokens.windows(2).find_map(|w| {
        labels
            .contains(&w[1])
            .then(|| w[0].parse::<u64>().ok())
            .flatten()
    })
}

/// Whether a Brigadier-written `Reviewed by ...` line carries a caveat or open findings: returns
/// `false` (safe to strip) only when there are no failure/dropped/rejected/accepted caveats and
/// either `"no findings"` or all findings have a reported `fixed` count at least as large.
fn review_caveat(line: &str) -> bool {
    let low = line.to_ascii_lowercase();
    let verdict = low.split_once("):").map_or(low.as_str(), |(_, v)| v);
    if [
        "failed",
        "stopped",
        "refused",
        "incomplete",
        "dropped",
        "unfixed",
        "not fixed",
    ]
    .iter()
    .any(|w| verdict.contains(w))
    {
        return true;
    }
    let tokens: Vec<&str> = verdict
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|s| !s.is_empty())
        .collect();
    if count_before(&tokens, &["rejected"]).unwrap_or(0) > 0
        || count_before(&tokens, &["accepted"]).unwrap_or(0) > 0
    {
        return true;
    }
    if verdict.contains("no findings") {
        return false;
    }
    let Some(findings) = count_before(&tokens, &["finding", "findings"]) else {
        return true;
    };
    if findings == 0 {
        return false;
    }
    let Some(fixed) = count_before(&tokens, &["fixed"]) else {
        return true;
    };
    fixed < findings
}

/// Whether a Brigadier-written worker report header line is routine metadata for an already-listed
/// finished worker (keeps every failed/stale/missing check, unmerged branch, uncommitted list, and
/// review caveat).
fn routine_worker_meta(t: &str, finished: bool) -> bool {
    if t.starts_with("Ran on ") || t.starts_with("Measured by Brigadier:") {
        return true;
    }
    if !finished {
        return false;
    }
    (t.starts_with("Checks: PASSED") && !t.contains("isn't counted"))
        || (t.starts_with("Merged into ")
            && (t.contains(": yes,") || t.contains(": yes.") || t.contains(": nothing to merge")))
        || t.starts_with("Its branch ")
        || t.starts_with("Its commits: ")
        || (t.starts_with("Reviewed by ") && !review_caveat(t))
}

fn worker_footer(t: &str) -> bool {
    (t.starts_with("`brigadier read ") && t.ends_with(" for more."))
        || t == "Its whole last message is above."
        || t.starts_with("Your other workers at ")
        || t.starts_with("Tick off on your to-do list")
        || t.starts_with("Only you see this, never the user.")
}

/// Strips Brigadier's synthetic boilerplate (conflict banners, routine passed/merged/branch/review
/// receipts on finished workers, and footer prompts) from worker reports in Sections 2, 3, and
/// Regime 1 while preserving every failed/stale/missing check, unmerged branch, caveat, and words.
pub(crate) fn strip_worker_boilerplate(text: &str) -> String {
    let mut out = Vec::new();
    let (mut in_words, mut prev_blank, mut in_conflict, mut finished) = (false, true, false, false);
    for l in text.lines() {
        let t = l.trim();
        let header = l.starts_with("Worker ") || l.starts_with("The user messaged your worker ");
        if in_conflict {
            if header {
                in_conflict = false;
            } else {
                if t.ends_with(']') {
                    in_conflict = false;
                }
                prev_blank = t.is_empty();
                continue;
            }
        }
        if t.starts_with("[Workers ")
            && (t.contains("changed the same files") || t.contains("may conflict"))
        {
            if !t.ends_with(']') {
                in_conflict = true;
            }
            prev_blank = false;
            continue;
        }
        if worker_footer(t) {
            in_words = false;
            prev_blank = false;
            continue;
        }
        if header && (!in_words || (prev_blank && l.contains(" ("))) {
            in_words = false;
            finished = t.ends_with(" finished.");
        }
        if !in_words {
            if l.starts_with("Its words:") {
                in_words = true;
            } else if routine_worker_meta(t, finished) {
                prev_blank = false;
                continue;
            }
        }
        out.push(l);
        prev_blank = t.is_empty();
    }
    while out.last().is_some_and(|l| l.trim().is_empty()) {
        out.pop();
    }
    out.join("\n").trim().to_string()
}

/// One or more worker reports delivered together: strips stale conflict banners, routine Brigadier
/// receipt lines on finished workers, and footers while preserving failed/missing checks, unmerged
/// branches, caveats, and each worker's own words.
pub(super) fn report(e: &Entry) -> FactOpen {
    let text = e.text.split(crate::fold::WAKE).next().unwrap_or(&e.text);
    let cleaned = strip_worker_boilerplate(text);
    let mut items: Vec<(Vec<&str>, Vec<&str>)> = vec![];
    let (mut in_words, mut prev_blank) = (false, true);
    for l in cleaned.lines() {
        let t = l.trim();
        let header = l.starts_with("Worker ") || l.starts_with("The user messaged your worker ");
        if header && (!in_words || (prev_blank && l.contains(" ("))) {
            if items
                .last()
                .is_some_and(|(h, w)| !h.is_empty() || !w.is_empty())
            {
                items.push((vec![], vec![]));
            }
            in_words = false;
        }
        if items.is_empty() {
            items.push((vec![], vec![]));
        }
        let cur = items.last_mut().unwrap();
        if !in_words {
            if let Some(rest) = l.strip_prefix("Its words:") {
                in_words = true;
                let rest = rest.trim();
                if !rest.is_empty() {
                    cur.1.push(rest);
                }
            } else if !t.is_empty() && !l.starts_with(' ') {
                cur.0.push(t);
            }
        } else if !t.is_empty() {
            cur.1.push(t);
        }
        prev_blank = t.is_empty();
    }
    let items = items
        .into_iter()
        .map(|(h, w)| {
            (
                head(&h.join(" | "), REPORT),
                head(&clean(&w.join(" ")), REPLY),
            )
        })
        .filter(|(h, w)| !h.is_empty() || !w.is_empty())
        .collect();
    FactOpen::Worker {
        items,
        who: e.who.clone(),
        at: e.at.clone(),
    }
}

/// `s` whole up to `max` characters, else its start and end snapped to clean word/run boundaries
/// around ` … `, so facts near the end survive without ever splitting inside a word or value.
fn ends_inline(s: &str, max: usize) -> String {
    let n = s.chars().count();
    if n <= max {
        return s.into();
    }
    if max < 10 {
        return head(s, max);
    }
    let keep = max - 3;
    let a = (keep * 3) / 5;
    let b = keep - a;
    let start = snap_head(s, a);
    let end = snap_tail(s, b);
    match (start.is_empty(), end.is_empty()) {
        (true, true) => "…".into(),
        (true, false) => format!("… {end}"),
        (false, true) => format!("{start} …"),
        (false, false) => format!("{start} … {end}"),
    }
}

pub(super) enum FactOpen {
    Prompt {
        text: String,
        user: bool,
        at: String,
    },
    Worker {
        items: Vec<(String, String)>,
        who: String,
        at: String,
    },
}

/// Render options for a `Fact` line: separate ceilings for user words, worker/peer turns, and
/// their replies so the user's own words stay whole longest in any language while worker and peer
/// turns always keep readable content and replies.
#[derive(Clone, Copy)]
pub(super) struct Style {
    pub(super) u_max: usize,
    pub(super) other_max: usize,
    pub(super) u_a: usize,
    pub(super) other_a: usize,
    pub(super) reasoning_max: usize,
    pub(super) compact: bool,
}

/// One archived turn's structured fields so `fact_bank` can drop extras and shorten lines before
/// dropping any turn.
pub(super) struct Fact {
    pub(super) turn: usize,
    open: Option<FactOpen>,
    thoughts: Vec<(String, String)>,
    reply: Option<(String, String)>,
}

impl Fact {
    pub(super) fn is_user(&self) -> bool {
        matches!(self.open, Some(FactOpen::Prompt { user: true, .. }))
    }

    /// Total rendered character length of all intermediate notes in this turn (0 if none).
    pub(super) fn notes_len(&self) -> usize {
        self.thoughts
            .iter()
            .enumerate()
            .map(|(i, (l, at))| {
                let sep = if i == 0 { 0 } else { 3 };
                let tag = if at.is_empty() { 0 } else { at.len() + 4 };
                sep + tag + l.chars().count()
            })
            .sum()
    }

    /// Record pointer of this turn: its opening message, else its final reply.
    pub(super) fn at(&self) -> &str {
        match &self.open {
            Some(FactOpen::Prompt { at, .. } | FactOpen::Worker { at, .. }) if !at.is_empty() => at,
            _ => self.reply.as_ref().map_or("", |(_, at)| at.as_str()),
        }
    }

    /// Key for lossless deduplication of exact repeated `(user/peer, Q, A)` turns; never merges
    /// distinct worker reports.
    pub(super) fn dedup_key(&self) -> Option<(bool, &str, &str)> {
        let Some(FactOpen::Prompt { text, user, .. }) = &self.open else {
            return None;
        };
        let reply = self.reply.as_ref().map_or("", |(r, _)| r.as_str());
        Some((*user, text.as_str(), reply))
    }

    /// Renders this turn's fact line under `st`; `repeats` is `Some((count, first_turn))` when
    /// identical earlier turns were folded into this last occurrence.
    pub(super) fn render(&self, id: &str, st: Style, repeats: Option<(usize, usize)>) -> String {
        let ref_at = self
            .reply
            .as_ref()
            .map(|(_, at)| at.as_str())
            .filter(|a| !a.is_empty())
            .unwrap_or_else(|| self.at());
        let tag = match (st.compact, repeats) {
            (true, Some((n, first))) if !ref_at.is_empty() => {
                format!("T{first}×{n}..T{}#{ref_at}", self.turn)
            }
            (true, Some((n, first))) => format!("T{first}×{n}..T{}", self.turn),
            (true, None) if !ref_at.is_empty() => format!("T{}#{ref_at}", self.turn),
            (true, None) => format!("T{}", self.turn),
            (false, Some((n, first))) => format!("T{} ×{n}, first T{first}", self.turn),
            (false, None) => format!("T{}", self.turn),
        };
        let opened = self.open.as_ref().map(|o| match o {
            FactOpen::Prompt { text, user, .. } => {
                let lim = if *user { st.u_max } else { st.other_max };
                let body = ends_inline(text, lim);
                if st.compact {
                    body
                } else {
                    format!("Q: {body}")
                }
            }
            FactOpen::Worker { items, who, at } => {
                // Divide `other_max` across batched worker results so no worker pushes another out.
                let share = match items.len() {
                    0 | 1 => st.other_max,
                    n => (st.other_max / n).max(60),
                };
                let h_max = share.min(REPORT);
                let body = items
                    .iter()
                    .map(|(h, w)| match (h.is_empty(), w.is_empty()) {
                        (true, false) => format!("Its words: {}", head(w, share)),
                        (false, true) => head(h, h_max),
                        (false, false) => {
                            format!("{} | Its words: {}", head(h, h_max), head(w, share))
                        }
                        (true, true) => String::new(),
                    })
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join(" || ");
                if st.compact {
                    format!("Worker {who}: {body} (`brigadier read {who}`)")
                } else {
                    format!("Worker report: {body} [ref: {id}#{at}; `brigadier read {who}`]")
                }
            }
        });
        let r = (!self.thoughts.is_empty()).then(|| {
            let omit_range = |slice: &[(String, String)]| {
                let first = slice
                    .iter()
                    .find_map(|(_, a)| (!a.is_empty()).then_some(a.as_str()));
                let last = slice
                    .iter()
                    .rev()
                    .find_map(|(_, a)| (!a.is_empty()).then_some(a.as_str()));
                match (first, last) {
                    (Some(a), Some(b)) if a != b => format!("; {id}#{a}..#{b}"),
                    (Some(a), _) => format!("; {id}#{a}"),
                    _ => String::new(),
                }
            };
            if st.reasoning_max == 0 {
                let n = self.thoughts.len();
                let noun = if n == 1 { "note" } else { "notes" };
                let refs = omit_range(&self.thoughts);
                return format!("Notes: ({n} {noun} omitted{refs})");
            }
            let mut kept = Vec::new();
            let mut used = 0usize;
            for (l, at) in self.thoughts.iter().rev() {
                let tag = if at.is_empty() {
                    String::new()
                } else {
                    format!("[#{at}] ")
                };
                let sep = if kept.is_empty() { 0 } else { 3 };
                let full_len = tag.chars().count() + l.chars().count();
                if !kept.is_empty() && used + sep + full_len > st.reasoning_max {
                    break;
                }
                if kept.is_empty() && full_len > st.reasoning_max {
                    let avail = st.reasoning_max.saturating_sub(tag.chars().count()).max(40);
                    kept.push(format!("{tag}{}", head(l, avail)));
                    break;
                }
                used += sep + full_len;
                kept.push(format!("{tag}{l}"));
            }
            kept.reverse();
            let more = self.thoughts.len().saturating_sub(kept.len());
            let body = kept.join(" / ");
            if more > 0 {
                let noun = if more == 1 { "note" } else { "notes" };
                let refs = omit_range(&self.thoughts[..more]);
                format!("Notes: ({more} earlier {noun} omitted{refs}) / {body}")
            } else {
                format!("Notes: {body}")
            }
        });
        let a_lim = if self.is_user() { st.u_a } else { st.other_a };
        let eff_a = if opened.is_some() {
            a_lim
        } else {
            a_lim.max(80)
        };
        let a = (eff_a > 0)
            .then_some(self.reply.as_ref())
            .flatten()
            .map(|(text, at)| {
                let text = head(text, eff_a);
                if st.compact {
                    text
                } else {
                    format!("A: {text} [ref: {id}#{at}]")
                }
            });
        let parts: Vec<String> = [opened, r, a].into_iter().flatten().collect();
        format!("- [{tag}] {}\n", parts.join(" | "))
    }
}

/// One turn's facts as they come: what opened it, and the assistant's lines with how many of them
/// came before its last step.
#[derive(Default)]
pub(super) struct Facts {
    pub(super) opened: Option<FactOpen>,
    said: Vec<(String, String)>,
    cut: usize,
}

impl Facts {
    pub(super) fn said(&mut self, e: &Entry) {
        if crate::fold::no_words(&e.text) {
            return;
        }
        let line = clean(&e.text);
        if !line.is_empty() && !self.said.iter().any(|(l, _)| *l == line) {
            self.said.push((line, e.at.clone()));
        }
    }

    pub(super) fn step(&mut self) {
        self.cut = self.said.len();
    }

    /// The turn's archived fact: what opened it, its pre-step reasoning, and its final reply
    /// (falling back to the last line before a step when nothing came after).
    pub(super) fn finish(self, turn: usize) -> Option<Fact> {
        let (before, after) = self.said.split_at(self.cut.min(self.said.len()));
        let before: Vec<&(String, String)> = before
            .iter()
            .filter(|(l, _)| !crate::fold::no_words(l))
            .collect();
        let after: Vec<&(String, String)> = after
            .iter()
            .filter(|(l, _)| !crate::fold::no_words(l))
            .collect();
        let (thought, chosen) = match (after.is_empty(), before.split_last()) {
            (true, Some((last, rest))) => (rest, std::slice::from_ref(last)),
            _ => (&before[..], &after[..]),
        };
        let reply = chosen.last().map(|(_, at)| {
            let text: Vec<&str> = chosen.iter().map(|(l, _)| l.as_str()).collect();
            (head(&text.join(" | "), REPLY), at.clone())
        });
        let thoughts: Vec<(String, String)> = thought
            .iter()
            .map(|(l, at)| (head(l, 600), at.clone()))
            .collect();
        let any = self.opened.is_some() || !thoughts.is_empty() || reply.is_some();
        any.then_some(Fact {
            turn,
            open: self.opened,
            thoughts,
            reply,
        })
    }
}
