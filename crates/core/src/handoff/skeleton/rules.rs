//! Section 1 of a skeleton hand-off: authoritative user rules, decisions, kept lines and card
//! answers. Shortens long lines before dropping any, and keeps both early standing rules and
//! recent corrections on extreme overflow.

use super::super::text::{head, upto};
use super::super::{Past, note, records};
use super::blocks::{clip, words};
use crate::Spec;
use crate::archive::Entry;

/// Minimum body length (in characters) Section 1 water-fills pinned rules down to before dropping,
/// and how many newest rules/answers stay whole while older lines shrink.
const PIN_FLOOR: usize = 72;
const RECENT_WHOLE: usize = 4;
const ASKED_MAX: usize = 600;
const PIN_MAX: usize = 1_000;
/// A user message this short is pinned in any language, as are their latest ones, whatever they say.
const SHORT: usize = 240;
const LATEST: usize = 2;

struct Pin<'a> {
    prefix: String,
    asked: String,
    body: String,
    /// One of the user's latest messages, its body whole until `fit_latest` knows its room.
    latest: Option<&'a Entry>,
}

impl Pin<'_> {
    fn render(&self, q_max: usize, b_max: usize) -> String {
        let asked = match (self.asked.is_empty(), q_max) {
            (true, _) | (_, 0) => String::new(),
            (false, q) => format!(" ({})", head(&self.asked, q)),
        };
        let body = match self.latest.is_some() && b_max >= PIN_MAX {
            true => self.body.clone(),
            false => head(&self.body, b_max),
        };
        format!("{}{asked} {body}\n", self.prefix)
    }
}

pub(super) fn user_range(id: &str, p: &Past) -> String {
    match (p.entries.first(), p.entries.last()) {
        (Some(a), Some(b)) => format!("brigadier read {id}#{} --to {} --user", a.at, b.at),
        _ => format!("brigadier read {id} --user"),
    }
}

/// Tokenizes `s` into lowercase words, keeping interior hyphens so compounds like "read-only"
/// don't split into the word "only".
fn tokens(s: &str) -> Vec<&str> {
    s.split(|c: char| !c.is_alphanumeric() && c != '\'' && c != '-')
        .map(|w| w.trim_matches('-'))
        .filter(|w| !w.is_empty())
        .collect()
}

/// Pins `only` by default and skips only general non-rule uses: quantifiers ("the only", "not
/// only", "if only", "only 3 failed"), descriptive observations ("I only changed", "there is
/// only"), and one-shot reply/context formats ("reply with only ...", "for context only", or a
/// question opening with "answer"/"reply"/"respond").
fn only_rule(t: &str) -> bool {
    let mut rest = t;
    while !rest.is_empty() {
        let (clause, sep, next) = match rest.find(['.', '!', '?', '\n', ';']) {
            Some(i) => {
                let ch = rest[i..].chars().next().unwrap();
                (&rest[..i], Some(ch), &rest[i + ch.len_utf8()..])
            }
            None => (rest, None, ""),
        };
        rest = next;
        let ws = tokens(clause);
        for (i, &w) in ws.iter().enumerate() {
            if w != "only" {
                continue;
            }
            let p2 = i.checked_sub(2).map(|j| ws[j]);
            let p1 = i.checked_sub(1).map(|j| ws[j]);
            let n1 = ws.get(i + 1).copied();
            let quantifier = matches!(p1, Some("the" | "not" | "if"))
                || (n1.is_some_and(|n| n.bytes().all(|b| b.is_ascii_digit()))
                    && !matches!(p1, Some("use" | "keep" | "allow" | "run" | "max")));
            let descriptive = (p2 == Some("there")
                && matches!(p1, Some("is" | "are" | "was" | "were")))
                || (matches!(
                    p1,
                    Some(
                        "i" | "he"
                            | "she"
                            | "they"
                            | "it"
                            | "this"
                            | "that"
                            | "was"
                            | "were"
                            | "has"
                            | "have"
                            | "had"
                            | "did"
                            | "does"
                    )
                ) && !matches!(
                    n1,
                    Some(
                        "allow"
                            | "allowed"
                            | "accept"
                            | "accepted"
                            | "permit"
                            | "permitted"
                            | "use"
                            | "uses"
                            | "run"
                            | "runs"
                            | "want"
                            | "for"
                            | "in"
                            | "on"
                            | "to"
                    )
                ));
            let one_shot = (matches!(p2, Some("reply" | "respond" | "answer"))
                && p1 == Some("with"))
                || (matches!(p1, Some("reply" | "respond" | "answer")) && n1 == Some("with"))
                || (p2 == Some("for")
                    && matches!(
                        p1,
                        Some("context" | "reference" | "info" | "information" | "now")
                    ))
                || (sep == Some('?')
                    && matches!(ws.first().copied(), Some("reply" | "respond" | "answer")));
            if !quantifier && !descriptive && !one_shot {
                return true;
            }
        }
    }
    false
}

/// A user message that reads as a standing rule, correction or decision; a long one by its
/// opening, which is what its pinned line keeps.
pub(super) fn ruling(text: &str) -> bool {
    let text = text.trim_start();
    let open = if text.len() > 1_000 { 500 } else { 1_000 };
    let t = text
        .chars()
        .take(open)
        .collect::<String>()
        .to_lowercase()
        .replace('\u{2019}', "'");
    if [
        "no,",
        "no.",
        "update:",
        "rule:",
        "constraint:",
        "correction:",
    ]
    .iter()
    .any(|p| t.starts_with(p))
    {
        return true;
    }
    let words = tokens(&t);
    let single = "always never nevermind don't dont must stop instead correction actually renamed override ignore forget anymore forbid forbidden prohibit disallow strictly exclusively avoid prefer untouched mandatory deprecate deprecated revert reverted superseded";
    let pair = "do not|make sure|be sure|no longer|scratch that|from now|from today|going forward|changed to|switched to|updated to|is now|are now|at most|stick to|restrict to|limit to|rather than|hold off|wait until|stay in|stay on|stays in|stays on|moved to|migrated to|bumped to|route all|keep all";
    words.iter().any(|w| single.split(' ').any(|s| s == *w))
        || words.windows(2).any(|w| {
            pair.split('|')
                .any(|p| p.split_once(' ') == Some((w[0], w[1])))
        })
        || only_rule(&t)
}

/// Section 1, Tier 1: append-only and prefix-stable while within `cap`, no time relative to now.
/// The worker brief, the opening goal, every `brigadier keep` line, then oldest first every user
/// message that reads as a rule or correction, is short or is one of the latest (so a rule in any
/// language stays), and every card answer with the question it answered.
pub(super) fn rules(spec: &Spec, p: &Past, cap: usize) -> String {
    let id = spec.id.as_str();
    // A `!` command's output reads as theirs too, but is no word of theirs.
    let mut users = (p.entries.iter()).filter(|e| e.from == "user" && e.who.is_empty());
    let first = users.next();
    let users: Vec<_> = users.collect();
    let latest = users.len().saturating_sub(LATEST);
    let short = |s: &str| !s.trim().is_empty() && s.trim().chars().count() <= SHORT;
    let mut pinned: Vec<(_, Pin)> = (users.into_iter().enumerate())
        .filter(|(i, e)| *i >= latest || short(&e.text) || ruling(&e.text))
        .map(|(i, e)| {
            let said = words(&spec.dir, e);
            let said = match i >= latest {
                true => said.trim_end().to_string(),
                false => clip(id, e, &said, PIN_MAX).replace('\n', " "),
            };
            (
                records::key(&e.at),
                Pin {
                    prefix: format!("- [{id}#{} user]", e.at),
                    asked: String::new(),
                    body: said,
                    latest: (i >= latest).then_some(e),
                },
            )
        })
        .collect();
    for (at, text, by, ord) in &p.answers {
        let who = match by.as_str() {
            "" => String::new(),
            by => format!(" from {by}"),
        };
        let asked = match p
            .asked
            .get(at)
            .map(|a| a.split_whitespace().collect::<Vec<_>>())
        {
            Some(a) if !a.is_empty() => head(&a.join(" "), ASKED_MAX),
            _ => String::new(),
        };
        pinned.push((
            *ord,
            Pin {
                prefix: format!("- [{id}#{at} answer{who}]"),
                asked,
                body: head(text.trim(), PIN_MAX),
                latest: None,
            },
        ));
    }
    pinned.sort_by_key(|(ord, _)| *ord);
    let mut pinned: Vec<Pin> = pinned.into_iter().map(|(_, pin)| pin).collect();
    let pinned_full: usize = pinned
        .iter()
        .map(|pin| pin.render(ASKED_MAX, PIN_MAX).len())
        .sum();
    // Rulings and card answers keep at least half of Section 1 so kept lines never crowd them out.
    let room = pinned_full.min(cap / 2);
    let base = cap.saturating_sub(room);
    let kept: Vec<String> = crate::keeps::list(&spec.dir)
        .into_iter()
        .map(|l| {
            let t = match l.ts {
                0 => String::new(),
                ts => format!(" {}", records::when(ts)),
            };
            format!("- [kept{t}] {}\n", l.text.trim())
        })
        .collect();
    let kept_room = kept.iter().map(String::len).sum::<usize>().min(base / 4);
    let mut lines = vec![];
    let mut used = 0;
    if let Some(b) = note::brief(spec) {
        let heading = "Your brief from your lead, verbatim:\n";
        let max = match first.is_some() {
            true => base / 2,
            false => base.saturating_sub(kept_room),
        };
        let body = upto(&b, max.saturating_sub(heading.len() + 1));
        let line = format!("{heading}{body}\n");
        used += line.len();
        lines.push(line);
    }
    if let Some(e) = first {
        let prefix = format!("- [{id}#{} goal] ", e.at);
        let files = if e.sent.is_empty() {
            String::new()
        } else {
            format!(" [files: {}]", e.sent.join(", "))
        };
        let max = base
            .saturating_sub(used + kept_room)
            .min((cap / 4).clamp(512, 4_000));
        let body_max = max.saturating_sub(prefix.len() + files.len() + 1);
        let goal = clip(id, e, &words(&spec.dir, e), body_max);
        let line = format!("{prefix}{goal}{files}\n");
        let line = match line.len() <= max {
            true => line,
            false => format!("{}\n", upto(line.trim_end(), max.saturating_sub(1))),
        };
        lines.push(line);
    }
    lines.extend(kept);
    let mut out =
        String::from("\n=== 1. USER RULES, DECISIONS & CORRECTIONS (AUTHORITATIVE) ===\n");
    if lines.is_empty() && pinned.is_empty() {
        out += "(all user messages are in Sections 2–3 below)\n";
    }
    let left = put(&mut out, &lines, base, id, p);
    let share = (cap / 2 / LATEST).max(PIN_MAX);
    fit_latest(&mut pinned, left + room, share, id);
    put_pinned(&mut out, &pinned, left + room, id, p);
    out
}

/// Cuts the user's latest messages only where the pinned lines don't fit `left` bytes with them
/// whole: to the most that fits, and never under `share` characters each.
fn fit_latest(pinned: &mut [Pin], left: usize, share: usize, id: &str) {
    let cut = |pin: &Pin, max| pin.latest.map(|e| clip(id, e, &pin.body, max));
    let size = |max| -> usize {
        (pinned.iter())
            .map(|pin| match cut(pin, max) {
                Some(body) => pin.prefix.len() + body.len() + 2,
                None => pin.render(ASKED_MAX, PIN_MAX).len(),
            })
            .sum()
    };
    // `clip` keeps three quarters of its `max` where it cuts.
    let most = (left / 3 * 4).max(share);
    let max = super::fit_ceiling(share, most, left, size).unwrap_or(share);
    for pin in pinned {
        pin.body = cut(pin, max).unwrap_or(std::mem::take(&mut pin.body));
    }
}

/// Renders `pinned` within `left` bytes: full verbatim when it fits, then trims card questions
/// before touching any answer or rule body, then keeps the newest few rules/answers whole while
/// water-filling older bodies down to `PIN_FLOOR`. On extreme overflow, preserves both the oldest
/// standing rules and the newest rules/answers (whole when they fit), omitting only the middle.
fn put_pinned(out: &mut String, pinned: &[Pin], left: usize, id: &str, p: &Past) {
    if pinned.is_empty() {
        return;
    }
    let split = pinned.len().saturating_sub(RECENT_WHOLE);
    let render_all = |q_max: usize, old_b: usize, new_b: usize| -> Vec<String> {
        pinned
            .iter()
            .enumerate()
            .map(|(i, pin)| pin.render(q_max, if i < split { old_b } else { new_b }))
            .collect()
    };
    let size_all = |q_max: usize, old_b: usize, new_b: usize| -> usize {
        pinned
            .iter()
            .enumerate()
            .map(|(i, pin)| {
                pin.render(q_max, if i < split { old_b } else { new_b })
                    .len()
            })
            .sum()
    };
    if size_all(ASKED_MAX, PIN_MAX, PIN_MAX) <= left {
        for l in render_all(ASKED_MAX, PIN_MAX, PIN_MAX) {
            *out += &l;
        }
        return;
    }
    if let Some(q) = super::fit_ceiling(0, ASKED_MAX, left, |q| size_all(q, PIN_MAX, PIN_MAX)) {
        for l in render_all(q, PIN_MAX, PIN_MAX) {
            *out += &l;
        }
        return;
    }
    if let Some(b) = super::fit_ceiling(PIN_FLOOR, PIN_MAX, left, |b| size_all(0, b, PIN_MAX)) {
        for l in render_all(0, b, PIN_MAX) {
            *out += &l;
        }
        return;
    }
    if let Some(b) = super::fit_ceiling(PIN_FLOOR, PIN_MAX, left, |b| size_all(0, b, b)) {
        for l in render_all(0, b, b) {
            *out += &l;
        }
        return;
    }
    let compact = render_all(0, PIN_FLOOR, PIN_FLOOR);
    let marker = |n: usize| {
        format!(
            "({n} middle pinned lines omitted: `{}` reads every user word)\n",
            user_range(id, p)
        )
    };
    let avail = left.saturating_sub(marker(compact.len()).len());
    let mut head_n = 0;
    let mut head_used = 0;
    for l in &compact {
        if head_used + l.len() > avail / 2 && head_n > 0 {
            break;
        }
        if head_used + l.len() > avail {
            break;
        }
        head_used += l.len();
        head_n += 1;
    }
    let mut tail: Vec<String> = vec![];
    let mut rem = avail.saturating_sub(head_used);
    for i in (head_n..pinned.len()).rev() {
        let whole = (i >= split).then(|| pinned[i].render(0, PIN_MAX));
        let line = match whole {
            Some(w) if w.len() <= rem => w,
            _ => compact[i].clone(),
        };
        if line.len() > rem {
            break;
        }
        rem -= line.len();
        tail.push(line);
    }
    tail.reverse();
    let dropped = pinned.len() - head_n - tail.len();
    for l in &compact[..head_n] {
        *out += l;
    }
    if dropped > 0 {
        *out += &marker(dropped);
    }
    for l in tail {
        *out += &l;
    }
}

/// `lines` into `out`, oldest first, within `left` characters, a clear marker where it cut the
/// rest; what's left.
fn put(out: &mut String, lines: &[String], mut left: usize, id: &str, p: &Past) -> usize {
    for (n, l) in lines.iter().enumerate() {
        if l.len() > left {
            let more = lines.len() - n;
            *out += &format!(
                "({more} more pinned lines omitted: `{}` reads every user word, `brigadier keep` lists the kept lines)\n",
                user_range(id, p)
            );
            return 0;
        }
        left -= l.len();
        *out += l;
    }
    left
}
