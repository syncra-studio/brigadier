//! Deterministic skeleton renewal: renders a fresh conversation's hand-off directly from
//! Brigadier's session log with no LLM summary turn. User and assistant visible text stays
//! verbatim while tool outputs are reduced to one-line receipts, ordered Primacy (user rules) ->
//! Immutable Fact Bank (depth <= 1 archive) -> Historical Skeleton -> Recency (live state &
//! workboard). `BRIGADIER_LEGACY_NOTE=1` restores the old summary-based note for drills.

use super::records::key;
use super::state::short;
use super::text::{clock, head, tail};
use super::{Past, board, note, state};
use crate::archive::Entry;
use crate::{Spec, fold::Fold};

/// Section character budgets.
const RULES: usize = 32_000;
const FACT_BANK: usize = 48_000;
const HISTORY: usize = 60_000;
const RECOVERY_HISTORY: usize = 20_000;
const LIVE: usize = 8_000;
/// Short Q&A threshold for deterministic depth-1 archiving when history overflows `HISTORY`.
const SHORT_FACT: usize = 300;
/// A user's or another session's message of any length gives its turn's fact, clipped to this.
const LONG_FACT: usize = 5_000;

/// Skeleton renewal is the default; `BRIGADIER_LEGACY_NOTE=1` opts back into the old summary note.
pub fn on() -> bool {
    std::env::var_os("BRIGADIER_LEGACY_NOTE").is_none()
}

/// Writes `renewal-<n>.md` when a drill opts in via `BRIGADIER_DUMP_RENEWAL`.
pub fn dump(spec: &Spec, f: &Fold, sent: &str) {
    if on() && std::env::var_os("BRIGADIER_DUMP_RENEWAL").is_some() {
        let at = spec.dir.join(format!("renewal-{}.md", f.generation + 1));
        let _ = std::fs::write(at, sent);
    }
}

/// An entry's words with each text it pasted after them, read from the session's sent files, so a
/// paste-only message isn't blank.
fn words(dir: &std::path::Path, e: &Entry) -> String {
    let sent = crate::message::sent(dir);
    let pastes = (e.pasted.iter())
        .filter_map(|id| crate::message::file_in(&sent, id))
        .filter_map(|f| std::fs::read_to_string(f).ok());
    let all: Vec<String> = std::iter::once(e.text.clone()).chain(pastes).collect();
    all.iter()
        .map(|t| t.trim())
        .filter(|t| !t.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// `s` whole up to `max` characters, else its start and end around a pointer to it whole.
fn clip(id: &str, e: &Entry, s: &str, max: usize) -> String {
    let s = s.trim_end();
    let n = s.chars().count();
    if n <= max {
        return s.into();
    }
    let (a, b) = (max / 2, max / 4);
    let end: String = s.chars().skip(n - b).collect();
    let cut = n - a - b;
    let at = &e.at;
    format!(
        "{}\n...[truncated {cut} chars; full: brigadier read {id}#{at}]...\n{end}",
        head(s, a).trim_end_matches('…')
    )
}

/// One-line deterministic receipt for a tool step or worker result (no raw tool output).
fn receipt(id: &str, e: &Entry) -> String {
    let first = e.text.lines().next().unwrap_or("");
    let changed = match e.files.is_empty() {
        true => String::new(),
        false => format!(" (changed {})", e.files.join(", ")),
    };
    match e.from {
        "error" => format!("- failed: {} [ref: {id}#{}]\n", head(first, 80), e.at),
        "worker" => {
            let summary: String = e
                .text
                .lines()
                .filter(|l| {
                    l.starts_with("Worker ")
                        || l.starts_with("Checks:")
                        || l.starts_with("Merged into ")
                        || l.starts_with("Not checked:")
                })
                .take(3)
                .map(|l| short(l, 160))
                .collect::<Vec<_>>()
                .join(" | ");
            let summary = if summary.is_empty() {
                short(first, 120)
            } else {
                summary
            };
            format!(
                "- Worker {} reported: {} [ref: brigadier read {}]\n",
                e.who, summary, e.who
            )
        }
        _ if e.who.is_empty() => format!("- changed {} [ref: {id}#{}]\n", e.files.join(", "), e.at),
        _ => format!(
            "- {} {}{changed} [ref: {id}#{}]\n{}",
            e.who,
            head(first, 80),
            e.at,
            (e.out.lines().next()).map_or(String::new(), |l| format!("{l}\n"))
        ),
    }
}

/// A rendered history chunk tied to its turn number and its fact: the message, the short reply, or both.
struct TurnBlock {
    turn: usize,
    text: String,
    fact: Option<String>,
}

/// Renders the conversation as per-turn blocks, capturing short raw Q&A pairs for depth-1 overflow.
fn blocks(spec: &Spec, p: &Past) -> Vec<TurnBlock> {
    let id = spec.id.as_str();
    let starts = super::pointers::conversations(p);
    let stretch = |at: &str| {
        (starts.iter())
            .filter(|s| key(&s.0) <= key(at))
            .count()
            .max(1)
    };
    let (mut out, mut turn, mut on, mut lane) = (Vec::<TurnBlock>::new(), 0, 0, "");
    let (mut cur, mut u_short, mut a_short) = (String::new(), None::<String>, Vec::<String>::new());
    let flush = |out: &mut Vec<TurnBlock>,
                 turn: usize,
                 cur: &mut String,
                 u_short: &mut Option<String>,
                 a_short: &mut Vec<String>| {
        if cur.is_empty() {
            return;
        }
        let a = std::mem::take(a_short);
        let a = (!a.is_empty()).then(|| head(&a.join(" | "), SHORT_FACT * 2));
        let fact = match (u_short.take(), a) {
            (Some(q), Some(a)) => Some(format!("- [T{turn}] Q: {q} | A: {a}\n")),
            (Some(q), None) => Some(format!("- [T{turn}] Q: {q}\n")),
            (None, Some(a)) => Some(format!("- [T{turn}] A: {a}\n")),
            _ => None,
        };
        out.push(TurnBlock {
            turn,
            text: std::mem::take(cur),
            fact,
        });
    };
    let clean = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    for e in p.entries.iter().filter(|e| e.from != "summary") {
        let said = matches!(e.from, "user" | "peer" | "worker");
        if said || turn == 0 {
            flush(&mut out, turn, &mut cur, &mut u_short, &mut a_short);
            turn += 1;
            lane = "";
        }
        let k = stretch(&e.at);
        if k != on {
            cur += &format!("\n--- Stretch {k} ---\n");
            on = k;
        }
        let now = match e.from {
            "user" => "User",
            "peer" => "Session",
            "agent" => "Assistant",
            "worker" => "Worker",
            _ => "Tools",
        };
        if now != lane || now != "Tools" {
            cur += &format!("[Turn {turn} | {now}]\n");
            lane = now;
        }
        let text = match e.from {
            "user" | "peer" => words(&spec.dir, e),
            _ => e.text.clone(),
        };
        if matches!(e.from, "user" | "peer") {
            u_short = Some(clean(&clip(id, e, &text, LONG_FACT)));
        }
        if e.from == "agent" && e.text.trim().chars().count() <= SHORT_FACT {
            let line = clean(&e.text);
            if !line.is_empty() && !a_short.contains(&line) {
                a_short.push(line);
            }
        }
        cur += &match e.from {
            "user" | "peer" => format!("{}\n", clip(id, e, &text, 8_000)),
            "agent" => format!("{}\n", clip(id, e, &text, 4_000)),
            _ => receipt(id, e),
        };
    }
    flush(&mut out, turn, &mut cur, &mut u_short, &mut a_short);
    out
}

/// Section 1: worker brief (if any), user messages, and delivered card answers verbatim within `cap`.
fn rules(spec: &Spec, p: &Past, cap: usize) -> String {
    let id = spec.id.as_str();
    let mut out = String::from("\n=== 1. USER RULES & CORRECTIONS (AUTHORITATIVE) ===\n");
    if let Some(b) = note::brief(spec) {
        out += &format!(
            "Your brief from your lead, verbatim:\n{}\n",
            head(&b, (cap / 2).max(512))
        );
    }
    // Chronologically merge user messages and delivered question-card answers (`p.answers`).
    let mut items: Vec<((u8, u64), String)> = p
        .entries
        .iter()
        .filter(|e| e.from == "user")
        .map(|e| {
            (
                key(&e.at),
                format!(
                    "- [{id}#{}] {}\n",
                    e.at,
                    clip(id, e, &words(&spec.dir, e), 8_000)
                ),
            )
        })
        .collect();
    for (at, text, by, ord) in &p.answers {
        let who = match by.is_empty() {
            true => String::new(),
            false => format!(" from {by}"),
        };
        items.push((
            *ord,
            format!("- [{id}#{at} answer{who}] {}\n", head(text.trim(), 8_000)),
        ));
    }
    items.sort_by_key(|(ord, _)| *ord);
    let (mut kept, mut left) = (vec![], cap);
    for (_, line) in items.into_iter().rev() {
        if line.len() > left {
            out += &format!(
                "(older user instructions omitted — before acting, run `brigadier read {id} --user` to read the original goal and any constraints needed for your next step)\n"
            );
            break;
        }
        left -= line.len();
        kept.push(line);
    }
    out + &kept.into_iter().rev().collect::<String>()
}

/// Section 2: explicit kept lines plus deterministic depth-1 short Q&A facts from spilled turns.
/// Kept lines go in first, whole (`keeps` caps them well under `FACT_BANK`); facts fill what's left,
/// the newest first, stated facts before routine ones: a line whose shape, numbers masked, repeats
/// three times or more (a count, a status) carries no fact of its own.
fn fact_bank(spec: &Spec, p: &Past, spilled: &[TurnBlock], cap: usize) -> String {
    let kept: Vec<String> = crate::keeps::list(&spec.dir)
        .into_iter()
        .map(|l| match l.ts {
            0 => format!("- [kept] {}\n", l.text.trim()),
            ts => format!("- [kept {}] {}\n", clock(ts, p.end), l.text.trim()),
        })
        .collect();
    let facts: Vec<String> = spilled.iter().filter_map(|b| b.fact.clone()).collect();
    let digit = |c: char| c.is_ascii_digit();
    let shapes: Vec<Vec<&str>> = (facts.iter())
        .map(|l| l.split(digit).filter(|p| !p.is_empty()).collect())
        .collect();
    let out = String::from("\n=== 2. IMMUTABLE FACT BANK (DEPTH-1 ARCHIVE) ===\n");
    let mut left = cap;
    let mut fit = |l: &String| (l.len() <= left).then(|| left -= l.len()).is_some();
    let kept: String = kept.into_iter().take_while(|l| fit(l)).collect();
    let mut take = vec![false; facts.len()];
    for routine in [false, true] {
        let seen = |i: usize| shapes.iter().filter(|s| **s == shapes[i]).count();
        let mine = (0..facts.len())
            .rev()
            .filter(|&i| (seen(i) >= 3) == routine);
        for i in mine.take_while(|&i| fit(&facts[i])) {
            take[i] = true;
        }
    }
    let facts: String = (facts.iter().zip(take))
        .filter_map(|(l, t)| t.then_some(l.as_str()))
        .collect();
    if kept.is_empty() && facts.is_empty() {
        return out + "Empty.\n";
    }
    out + &kept + &facts
}

/// Metadata describing why a renewal/switch/fork hand-off is being built.
pub(super) struct Context<'a> {
    pub why: &'a str,
    pub from: &'a str,
    pub last: &'a serde_json::Value,
    pub pending: &'a str,
    pub ahead: bool,
    pub was: Option<&'a str>,
}

/// Opening explanation sentence tailored to renewal, cut, switch, limit, lost, or fork handoffs.
fn reason(why: &str, from: &str) -> String {
    match why {
        "rebirth" | "cut" => "its context was renewed".into(),
        "unresumable" => {
            format!("{from} couldn't resume it on this account; this is a fresh conversation")
        }
        "lost" => format!(
            "{from}'s own record of it is gone, so it couldn't be resumed; this is a fresh conversation"
        ),
        "picked" | "switched" => format!("the user picked you to carry on from {from}"),
        "forked" => {
            "the user forked it at one of the agent's answers to try another way from there".into()
        }
        _ => format!("{from} reached its usage limit"),
    }
}

/// Section 4: authoritative live ground truth & workboard, always placed last for recency.
/// Reserves full room for `## Next` (and any `## Stopped` notice) before trimming supporting detail.
fn live(spec: &Spec, f: &Fold, p: &Past, ctx: &Context<'_>, cap: usize) -> String {
    let mut body = state::section(spec, f, p);
    body += &note::workers(spec, f, p).0;
    body += &board::section(spec, f, p);
    body += &super::todo(f, p);
    let (work, others, branch) = state::work(spec, p, ctx.was);
    if !work.is_empty() || !others.is_empty() {
        body += &format!("\n## The work\n{work}{others}");
    }
    let commits = super::text::git(&spec.cwd, &["log", "-n", "8", "--format=%H %s"]);
    if !commits.is_empty() {
        body += &format!("\n## Recent commits\n{commits}\n");
    }
    let mut tail_block = String::new();
    if p.stopped {
        tail_block += "\n## Stopped\nThe user pressed Stop on a turn since their last message. A Stop isn't a refusal: a step it cut may read as refused or failed above, but it was stopped while it ran, after any approval it had, and may have run in part or in full.\n";
    } else if p.led {
        tail_block += "\n## Stopped\nYour lead stopped a turn of yours since the user's last message. A stop isn't a refusal: a step it cut may read as refused or failed above, but it was stopped while it ran, after any approval it had, and may have run in part or in full.\n";
    }
    let step = if ctx.why.is_empty() {
        String::new()
    } else {
        format!(
            "{}\n",
            super::step::next(
                &spec.id,
                p,
                ctx.why,
                ctx.last,
                &branch,
                ctx.pending,
                ctx.ahead
            )
        )
    };
    tail_block += &format!("\n## Next\n{}{step}", state::next(spec, f, p));
    let body_cap = cap.saturating_sub(tail_block.len()).max(512);
    let as_of = super::records::when(p.end);
    format!(
        "\n=== 4. LIVE STATE & WORKBOARD (SNAPSHOT AS OF {as_of} — RECHECK WITH `brigadier sessions` / `git` BEFORE REPORTING) ===\n{}{tail_block}",
        head(&body, body_cap)
    )
}

/// Splits turn blocks into `(spilled, kept_text)` within `cap` bytes, preserving whole recent turns.
fn split_history(all: &[TurnBlock], cap: usize) -> (&[TurnBlock], String) {
    if cap == 0 {
        return (all, String::new());
    }
    let total: usize = all.iter().map(|b| b.text.len()).sum();
    if total <= cap {
        return (&[], all.iter().map(|b| b.text.as_str()).collect());
    }
    let (mut kept_len, mut cut_idx) = (0usize, all.len());
    for (i, b) in all.iter().enumerate().rev() {
        if kept_len + b.text.len() > cap && cut_idx < all.len() {
            break;
        }
        kept_len += b.text.len();
        cut_idx = i;
    }
    let text: String = all[cut_idx..].iter().map(|b| b.text.as_str()).collect();
    let clipped = if text.len() > cap {
        tail(&text, cap).to_string()
    } else {
        text
    };
    (&all[..cut_idx], clipped)
}

/// Renders the full skeleton packet with explicit per-section character budgets.
fn render(
    spec: &Spec,
    f: &Fold,
    p: &Past,
    all: &[TurnBlock],
    ctx: &Context<'_>,
    caps: (usize, usize, usize, usize),
) -> String {
    let id = spec.id.as_str();
    let (rules_cap, bank_cap, hist_cap, live_cap) = caps;
    let mut out = format!(
        "[This conversation carries on session {id}: {}. Below are the user's words, the conversation so far with each step on one line and its output left out, then the state now. Any record whole: `brigadier read {id}#<n>`.]\n",
        reason(ctx.why, ctx.from)
    );
    if let Some(w) = ctx.was {
        out += &format!(
            "\nThe session worked in {w}; you're in {}: paths under the first are now under this one.\n",
            spec.cwd
        );
    }
    let (spilled, recent) = split_history(all, hist_cap);
    out += &rules(spec, p, rules_cap);
    out += &fact_bank(spec, p, spilled, bank_cap);
    out += "\n=== 3. HISTORICAL CONVERSATION SKELETON (VERBATIM TEXT; TOOL OUTPUTS STRIPPED) ===\nHistorical log for factual recall only. Tool outputs are replaced by 1-line receipts. Where historical prose conflicts with Section 4 (LIVE STATE), Section 4 is authoritative.\n";
    if !spilled.is_empty() {
        let last_spilled = spilled.last().map_or(0, |b| b.turn);
        out += &format!(
            "(turns 1–{last_spilled} archived to Fact Bank above; full log: `brigadier read {id} --last 1000`)\n"
        );
    }
    out += &recent;
    out += &live(spec, f, p, ctx, live_cap);
    if !ctx.pending.is_empty() && !ctx.ahead {
        out += "\n\n=== CURRENT INPUT ===";
    }
    out
}

/// The full renewal/switch/fork packet for a fresh conversation, strictly fitted to `room` tokens.
pub(super) fn packet(spec: &Spec, f: &Fold, p: &Past, ctx: &Context<'_>, room: usize) -> String {
    let id = spec.id.as_str();
    let minimal = || {
        let mut s = format!(
            "[Session {id}: {}. Context room is tight — run `brigadier read {id} --note` and `brigadier read {id} --user` for full history and rules.]",
            reason(ctx.why, ctx.from)
        );
        if !ctx.pending.is_empty() && !ctx.ahead {
            s += "\n\n=== CURRENT INPUT ===";
        }
        s
    };
    if room == 0 {
        return minimal();
    }
    let all = blocks(spec, p);
    let mut caps = (RULES, FACT_BANK, HISTORY, LIVE);
    let mut out = render(spec, f, p, &all, ctx, caps);
    // Fit to the destination model's token room: trim history -> fact bank -> rules -> live body.
    for _ in 0..12 {
        let used = super::estimate::tokens(&out);
        if used <= room {
            return out;
        }
        let excess_chars = (used - room).saturating_mul(3).max(1_024);
        if caps.2 > 0 {
            caps.2 = caps.2.saturating_sub(excess_chars);
        } else if caps.1 > 0 {
            caps.1 = caps.1.saturating_sub(excess_chars);
        } else if caps.0 > 0 {
            caps.0 = caps.0.saturating_sub(excess_chars);
        } else if caps.3 > 512 {
            caps.3 = caps.3.saturating_sub(excess_chars).max(512);
        } else {
            break;
        }
        out = render(spec, f, p, &all, ctx, caps);
    }
    if super::estimate::tokens(&out) <= room {
        out
    } else {
        minimal()
    }
}

/// Emergency post-compaction recovery block: never reads any CLI's compaction summary text.
pub(super) fn recovery(spec: &Spec, f: &Fold, p: &Past) -> String {
    let id = spec.id.as_str();
    let all = blocks(spec, p);
    let (spilled, recent) = split_history(&all, RECOVERY_HISTORY);
    let mut out = format!(
        "[Brigadier, after this compaction: session {id}'s rules, fact bank, recent conversation skeleton and live state; `brigadier read {id} --note` shows all of it.]\n"
    );
    let ctx = Context {
        why: "",
        from: "",
        last: &serde_json::Value::Null,
        pending: "",
        ahead: false,
        was: None,
    };
    out += &rules(spec, p, RULES);
    out += &fact_bank(spec, p, spilled, FACT_BANK);
    out += "\n=== 3. RECENT CONVERSATION SKELETON ===\n";
    out += &recent;
    out += &live(spec, f, p, &ctx, LIVE);
    out
}
