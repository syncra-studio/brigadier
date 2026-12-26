//! Section 1 of a skeleton hand-off: authoritative user rules, decisions, kept lines and card
//! answers. Shortens long lines before dropping any, and keeps both early standing rules and
//! recent corrections on extreme overflow.

use super::super::text::{head, upto};
use super::super::{Past, note, records};
use super::blocks::{clip, words};
use crate::Spec;

/// Minimum body length (in characters) Section 1 water-fills pinned rules down to before dropping.
const PIN_FLOOR: usize = 72;

pub(super) fn user_range(id: &str, p: &Past) -> String {
    match (p.entries.first(), p.entries.last()) {
        (Some(a), Some(b)) => format!("brigadier read {id}#{} --to {} --user", a.at, b.at),
        _ => format!("brigadier read {id} --user"),
    }
}

/// Whether `only` in `words` expresses a standing constraint (e.g. "only commit to branch X",
/// "use only pnpm") rather than a one-shot reply format ("reply with only the count") or a
/// descriptive quantifier ("the only", "not only", "only 3 failed").
fn only_rule(words: &[&str]) -> bool {
    const BEFORE: &[&str] = &[
        "should", "can", "may", "shall", "use", "uses", "using", "keep", "keeps", "allow",
        "allows", "accept", "accepts", "permit", "permits", "install", "commit", "push", "merge",
        "deploy", "edit", "touch", "change", "modify", "target", "support", "supports", "run",
        "build", "test", "ship", "publish", "release", "stick", "work", "write",
    ];
    const AFTER: &[&str] = &[
        "commit", "use", "uses", "edit", "touch", "change", "modify", "push", "merge", "deploy",
        "run", "write", "update", "install", "build", "test", "allow", "accept", "permit", "keep",
        "target", "delete", "remove", "create", "add", "call", "import", "send", "apply", "patch",
        "check", "format", "lint", "publish", "release", "ship", "work", "operate", "connect",
        "bind", "listen", "serve", "store", "save", "load", "fetch", "pull", "checkout", "rebase",
        "squash", "tag",
    ];
    const NON_DIRECTIVE_PREV: &[&str] = &[
        "i", "it", "this", "that", "they", "he", "she", "not", "the", "if", "is", "was", "were",
        "has", "had", "have", "a", "an", "my",
    ];
    for (i, &w) in words.iter().enumerate() {
        if w != "only" {
            continue;
        }
        let prev = i.checked_sub(1).map(|j| words[j]);
        let next = words.get(i + 1).copied();
        if matches!(prev, Some("not" | "the" | "if")) {
            continue;
        }
        if prev.is_some_and(|p| BEFORE.contains(&p)) {
            return true;
        }
        if next.is_some_and(|n| AFTER.contains(&n))
            && !prev.is_some_and(|p| NON_DIRECTIVE_PREV.contains(&p))
        {
            return true;
        }
    }
    false
}

/// A user message that reads as a standing rule, correction or decision; a long one by its
/// opening, which is what its pinned line keeps.
fn ruling(text: &str) -> bool {
    let text = text.trim_start();
    let open = if text.len() > 1_000 { 500 } else { 1_000 };
    let t = text
        .chars()
        .take(open)
        .collect::<String>()
        .to_lowercase()
        .replace('\u{2019}', "'");
    if ["no,", "no.", "update:", "rule:", "constraint:"]
        .iter()
        .any(|p| t.starts_with(p))
    {
        return true;
    }
    let words: Vec<&str> = (t.split(|c: char| !c.is_alphanumeric() && c != '\''))
        .filter(|w| !w.is_empty())
        .collect();
    let single = "always never nevermind don't dont must stop instead correction actually renamed override ignore forget anymore forbid forbidden prohibit disallow strictly exclusively";
    let pair = "do not|make sure|be sure|no longer|scratch that|from now|from today|going forward|changed to|switched to|updated to|is now|are now|at most|stick to|restrict to|limit to";
    words.iter().any(|w| single.split(' ').any(|s| s == *w))
        || words.windows(2).any(|w| {
            pair.split('|')
                .any(|p| p.split_once(' ') == Some((w[0], w[1])))
        })
        || only_rule(&words)
}

/// Section 1, Tier 1: append-only and prefix-stable while within `cap`, no time relative to now.
/// The worker brief, the opening goal, every `brigadier keep` line, then oldest first every user
/// message that reads as a rule or correction and every card answer with the question it answered.
pub(super) fn rules(spec: &Spec, p: &Past, cap: usize) -> String {
    let id = spec.id.as_str();
    let mut users = p.entries.iter().filter(|e| e.from == "user");
    let first = users.next();
    let mut pinned: Vec<(_, String, String)> = (users.filter(|e| ruling(&e.text)))
        .map(|e| {
            let said = clip(id, e, &words(&spec.dir, e), 1_000).replace('\n', " ");
            (
                records::key(&e.at),
                format!("- [{id}#{} user] ", e.at),
                said,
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
            Some(a) if !a.is_empty() => format!(" ({})", head(&a.join(" "), 600)),
            _ => String::new(),
        };
        let body = head(text.trim(), 1_000);
        pinned.push((*ord, format!("- [{id}#{at} answer{who}]{asked} "), body));
    }
    pinned.sort_by_key(|(ord, _, _)| *ord);
    let pinned: Vec<(String, String)> = pinned.into_iter().map(|(_, p, b)| (p, b)).collect();
    let pinned_full: usize = pinned.iter().map(|(p, b)| p.len() + b.len() + 1).sum();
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
    put_pinned(&mut out, &pinned, left + room, id, p);
    out
}

fn fmt_pin(prefix: &str, body: &str, max: usize) -> String {
    if body.chars().count() <= max {
        format!("{prefix}{body}\n")
    } else {
        format!("{prefix}{}\n", head(body, max))
    }
}

/// Renders `pinned` within `left` bytes: full verbatim when it fits, else smoothly water-fills the
/// body ceiling down to `PIN_FLOOR` so every rule stays present before any is dropped. On extreme
/// overflow, preserves both the oldest standing rules and the newest corrections/answers, omitting
/// only the middle.
fn put_pinned(out: &mut String, pinned: &[(String, String)], left: usize, id: &str, p: &Past) {
    if pinned.is_empty() {
        return;
    }
    let render = |max: usize| -> Vec<String> {
        pinned
            .iter()
            .map(|(pre, body)| fmt_pin(pre, body, max))
            .collect()
    };
    let size = |max: usize| -> usize {
        pinned
            .iter()
            .map(|(pre, body)| fmt_pin(pre, body, max).len())
            .sum()
    };
    if size(1_000) <= left {
        for l in render(1_000) {
            *out += &l;
        }
        return;
    }
    if let Some(max) = super::fit_ceiling(PIN_FLOOR, 1_000, left, size) {
        for l in render(max) {
            *out += &l;
        }
        return;
    }
    let rendered = render(PIN_FLOOR);
    let marker = |n: usize| {
        format!(
            "({n} middle pinned lines omitted: `{}` reads every user word)\n",
            user_range(id, p)
        )
    };
    let avail = left.saturating_sub(marker(rendered.len()).len());
    let mut head_n = 0;
    let mut head_used = 0;
    for l in &rendered {
        if head_used + l.len() > avail / 2 && head_n > 0 {
            break;
        }
        if head_used + l.len() > avail {
            break;
        }
        head_used += l.len();
        head_n += 1;
    }
    let mut tail: Vec<&str> = vec![];
    let mut rem = avail.saturating_sub(head_used);
    for l in rendered[head_n..].iter().rev() {
        if l.len() > rem {
            break;
        }
        rem -= l.len();
        tail.push(l.as_str());
    }
    tail.reverse();
    let dropped = rendered.len() - head_n - tail.len();
    for l in &rendered[..head_n] {
        *out += l;
    }
    if dropped > 0 {
        *out += &marker(dropped);
    }
    for l in tail {
        *out += l;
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
