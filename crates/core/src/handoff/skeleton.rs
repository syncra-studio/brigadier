//! Deterministic skeleton renewal: renders a fresh conversation's hand-off directly from
//! Brigadier's session log with no LLM summary turn. User and assistant visible text stays
//! verbatim while tool outputs are reduced to one-line receipts, ordered Primacy (user rules) ->
//! Immutable Fact Bank (depth <= 1 archive) -> Historical Skeleton -> Recency (live state &
//! workboard). `BRIGADIER_LEGACY_NOTE=1` restores the old summary-based note for drills.

mod blocks;

use self::blocks::{TurnBlock, blocks, clip, words};
use super::text::{clock, head, tail};
use super::{Past, board, note, state};
use crate::{Spec, fold::Fold};

/// Section character budgets: every message has one canonical home (no copying recent turns
/// across sections), keeping the carried packet lean (~20-25k tokens even on long sessions).
const RULES: usize = 10_000;
const FACT_BANK: usize = 54_000;
const HISTORY: usize = 18_000;
const RECOVERY_HISTORY: usize = 12_000;
const LIVE: usize = 6_000;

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

/// Section 1: authoritative primacy items not already verbatim in Sections 2–4: worker brief,
/// opening user goal if it fell off Section 2, explicit `brigadier keep` lines, and card answers
/// that Section 4's 8-answer user board doesn't carry.
fn user_range(id: &str, p: &Past) -> String {
    match (p.entries.first(), p.entries.last()) {
        (Some(a), Some(b)) => format!("brigadier read {id}#{} --to {} --user", a.at, b.at),
        _ => format!("brigadier read {id} --user"),
    }
}

fn rules(spec: &Spec, p: &Past, pin_goal: bool, cap: usize) -> String {
    let id = spec.id.as_str();
    let mut out = String::from("\n=== 1. USER RULES & CORRECTIONS (AUTHORITATIVE) ===\n");
    let mut left = cap;
    let mut add = |s: &str| {
        if s.len() <= left {
            left -= s.len();
            out += s;
            true
        } else {
            false
        }
    };
    if let Some(b) = note::brief(spec) {
        let s = format!(
            "Your brief from your lead, verbatim:\n{}\n",
            head(&b, (cap / 2).max(512))
        );
        add(&s);
    }
    if pin_goal && let Some(e) = p.entries.iter().find(|e| e.from == "user") {
        let max = (cap / 2).clamp(512, 4_000);
        add(&format!(
            "- [{id}#{} goal] {}\n",
            e.at,
            clip(id, e, &words(&spec.dir, e), max)
        ));
    }
    for l in crate::keeps::list(&spec.dir) {
        let t = if l.ts == 0 {
            String::new()
        } else {
            format!(" {}", clock(l.ts, p.end))
        };
        if !add(&format!("- [kept{t}] {}\n", l.text.trim())) {
            break;
        }
    }
    // Section 4's board lists the newest 8 user card answers; carry older user answers and all
    // non-user answers (Overnight, lead, reviewer) here so none are duplicated or lost.
    let mut board = vec![];
    for a in p.answers.iter().rev().filter(|a| a.2.is_empty()).take(8) {
        board.push(a.0.as_str());
    }
    let mut extra = vec![];
    for (at, text, by, ord) in &p.answers {
        if !by.is_empty() || !board.contains(&at.as_str()) {
            let who = if by.is_empty() {
                String::new()
            } else {
                format!(" from {by}")
            };
            extra.push((
                *ord,
                format!("- [{id}#{at} answer{who}] {}\n", head(text.trim(), 1_000)),
            ));
        }
    }
    extra.sort_by_key(|(ord, _)| *ord);
    let mut kept = vec![];
    for (_, line) in extra.into_iter().rev() {
        if line.len() > left {
            out += &format!(
                "(older instructions omitted — run `{}` oldest first)\n",
                user_range(id, p)
            );
            break;
        }
        left -= line.len();
        kept.push(line);
    }
    for line in kept.into_iter().rev() {
        out += &line;
    }
    if left == cap {
        out += "(all user messages are in Sections 2–3 below)\n";
    }
    out
}

/// Section 2: deterministic depth-1 archive of turns spilled from Section 3, newest first.
/// Returns `(rendered, dropped_oldest)` so Section 1 pins the opening goal if the bank overflowed.
fn fact_bank(spilled: &[TurnBlock], cap: usize) -> (String, bool) {
    let out = String::from("\n=== 2. IMMUTABLE FACT BANK (DEPTH-1 ARCHIVE) ===\n");
    let total = spilled.iter().filter(|b| b.fact.is_some()).count();
    let mut left = cap;
    let mut facts: Vec<&str> = (spilled.iter().rev())
        .filter_map(|b| b.fact.as_deref())
        .take_while(|l| (l.len() <= left).then(|| left -= l.len()).is_some())
        .collect();
    let dropped = facts.len() < total;
    facts.reverse();
    if facts.is_empty() {
        return (out + "Empty.\n", dropped);
    }
    (out + &facts.concat(), dropped)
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
    let (work, others, branch) = state::work(spec, p, ctx.was, false);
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
        let s = super::step::next(
            &spec.id,
            p,
            ctx.why,
            ctx.last,
            &branch,
            ctx.pending,
            ctx.ahead,
        );
        format!("{s}\n")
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
    caps: Caps,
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
    let (bank, dropped) = fact_bank(spilled, bank_cap);
    out += &rules(spec, p, dropped, rules_cap);
    out += &bank;
    out += "\n=== 3. HISTORICAL CONVERSATION SKELETON (VERBATIM TEXT; TOOL OUTPUTS STRIPPED) ===\nHistorical log for factual recall only. Tool outputs are replaced by 1-line receipts. Where historical prose conflicts with Section 4 (LIVE STATE), Section 4 is authoritative.\n";
    if !spilled.is_empty() {
        let last_spilled = spilled.last().map_or(0, |b| b.turn);
        let range = match (p.entries.first(), p.entries.last()) {
            (Some(a), Some(b)) => format!("brigadier read {id}#{} --to {}", a.at, b.at),
            _ => format!("brigadier read {id} --last 1000"),
        };
        out += &format!(
            "(turns 1–{last_spilled} archived to Fact Bank above; full log oldest first: `{range}`)\n"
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
        let tail = if !ctx.pending.is_empty() && !ctx.ahead {
            "\n\n=== CURRENT INPUT ==="
        } else {
            ""
        };
        format!(
            "[Session {id}: {}. Context room is tight — run `brigadier read {id} --note` and `{}` for full history and rules.]{tail}",
            reason(ctx.why, ctx.from),
            user_range(id, p)
        )
    };
    if room == 0 {
        return minimal();
    }
    let all = blocks(spec, p);
    let caps = (RULES, FACT_BANK, HISTORY, LIVE);
    fit(room, caps, |caps| render(spec, f, p, &all, ctx, caps)).unwrap_or_else(minimal)
}

type Caps = (usize, usize, usize, usize);

/// What `draw` renders within `room` tokens, its caps trimmed history -> fact bank -> rules ->
/// live body till it fits; none when even the least doesn't.
fn fit(room: usize, mut caps: Caps, draw: impl Fn(Caps) -> String) -> Option<String> {
    let mut out = draw(caps);
    for _ in 0..12 {
        let used = super::estimate::tokens(&out);
        if used <= room {
            return Some(out);
        }
        let over = (used - room).saturating_mul(3).max(1_024);
        match caps {
            (_, _, h, _) if h > 0 => caps.2 = h.saturating_sub(over),
            (_, b, _, _) if b > 0 => caps.1 = b.saturating_sub(over),
            (r, _, _, _) if r > 0 => caps.0 = r.saturating_sub(over),
            (_, _, _, l) if l > 512 => caps.3 = l.saturating_sub(over).max(512),
            _ => break,
        }
        out = draw(caps);
    }
    (super::estimate::tokens(&out) <= room).then_some(out)
}

/// Emergency post-compaction recovery block: never reads any CLI's compaction summary text. It
/// fits in half the room a fresh hand-off has, the other half left to what the compaction kept,
/// so it never fills the conversation back up to its next compaction.
pub(super) fn recovery(spec: &Spec, f: &Fold, p: &Past) -> String {
    let id = spec.id.as_str();
    let all = blocks(spec, p);
    let ctx = Context {
        why: "",
        from: "",
        last: &serde_json::Value::Null,
        pending: "",
        ahead: false,
        was: None,
    };
    let room = super::room::room(spec, f, crate::rebirth::backend(spec, f), None, "") / 2;
    let draw = |(rules_cap, bank_cap, hist_cap, live_cap): Caps| {
        let (spilled, recent) = split_history(&all, hist_cap);
        let (bank, dropped) = fact_bank(spilled, bank_cap);
        format!(
            "[Brigadier, after this compaction: session {id}'s rules, fact bank, recent conversation skeleton and live state; `brigadier read {id} --note` shows all of it.]\n{}{bank}\n=== 3. RECENT CONVERSATION SKELETON ===\n{recent}{}",
            rules(spec, p, dropped, rules_cap),
            live(spec, f, p, &ctx, live_cap)
        )
    };
    let caps = (RULES, FACT_BANK, RECOVERY_HISTORY, LIVE);
    fit(room, caps, draw).unwrap_or_else(|| {
        format!("[Brigadier, after this compaction: `brigadier read {id} --note` shows session {id}'s rules, conversation and live state.]")
    })
}
