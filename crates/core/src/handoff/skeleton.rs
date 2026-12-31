//! Deterministic skeleton renewal: renders a fresh conversation's starting text directly from
//! Brigadier's session log with no LLM summary turn:
//!   - One-line reason + one uniform continuation protocol (live state lives in `brigadier now`)
//!   1. USER'S WORDS, DECISIONS, RULES, ANSWERS & KEPT LINES (whole; expands up to `hard_room`)
//!   2. OLDER CONVERSATION (FACT BANK, swapped by Regime 1 KEEP or Regime 2 preflight)
//!   3. RECENT CONVERSATION (clean verbatim talk; routine `[Tools]` logs stripped) +
//!      `## Where everything else is` (always present).
//! Older and recent conversation yield first; decisions, rules, card answers, and kept lines stay
//! whole and expand up to `hard_room` (below `rebirth::line_to`).

#[allow(dead_code)] // Kept until S5/S7 comparison finishes (Point 10).
mod bank;
mod blocks;
mod fact;
mod rules;

#[allow(unused_imports)] // Kept until S5/S7 comparison finishes (Point 10).
use self::bank::fact_bank;
#[allow(unused_imports)] // Kept until S5/S7 comparison finishes (Point 10).
use self::blocks::{TurnBlock, blocks};
use self::rules::{render_all, render_fit_hard};
#[allow(unused_imports)] // Kept until S5/S7 comparison finishes (Point 10).
use super::text::{head_lines, tail_lines};
#[allow(unused_imports)] // Kept until S5/S7 comparison finishes (Point 10).
use super::{Past, note, pointers, skills};
use crate::{Spec, fold::Fold};
use std::collections::{HashMap, HashSet};

pub(super) use self::blocks::{peer_body, words};
pub use self::fact::strip_worker_boilerplate;
pub(super) use self::rules::render_all_with_refs as decisions_all;

/// Exact byte offsets of every swappable section in a rendered hand-off packet, carried
/// directly from `render()` so quoted hand-offs in messages can never mis-split sections.
#[derive(Clone, Copy)]
pub struct Spans {
    pub dec_start: usize,
    pub dec_end: usize,
    pub bank_start: usize,
    pub hist_start: usize,
    pub ptrs_start: usize,
    pub cur_start: usize,
}

/// A rendered hand-off packet paired with its exact structural byte offsets and the sets of frame
/// refs standing whole in Section 1 and Section 3 (so Regime 1 dedup matches by ref, never text).
pub struct Built {
    pub text: String,
    pub spans: Spans,
    pub s1_whole_ats: HashSet<String>,
    pub recent_ats: HashSet<String>,
}

/// Budgets in characters for yieldable sections: `[fact_bank, recent_history]`.
/// Decisions, rules, card answers, kept lines, the protocol, and pointers are never capped here.
#[allow(dead_code)] // Kept until S5/S7 comparison finishes (Point 10).
type Caps = [usize; 2];
#[allow(dead_code)]
const LEAN: Caps = [62_000, 6_000];

/// Writes `renewal-<n>.md` when a drill opts in via `BRIGADIER_DUMP_RENEWAL`.
pub fn dump(spec: &Spec, f: &Fold, sent: &str) {
    if std::env::var_os("BRIGADIER_DUMP_RENEWAL").is_some() {
        let at = spec.dir.join(format!("renewal-{}.md", f.generation + 1));
        let _ = std::fs::write(at, sent);
    }
}

/// Largest ceiling in `lo..=hi` whose rendered byte length stays within `cap`, or `None` if even
/// `lo` overflows. Lets decisions and Section 2 water-fill long lines smoothly before cutting.
pub(super) fn fit_ceiling(
    lo: usize,
    hi: usize,
    cap: usize,
    mut total: impl FnMut(usize) -> usize,
) -> Option<usize> {
    if total(lo) > cap {
        return None;
    }
    let (mut a, mut b) = (lo, hi);
    while a < b {
        let mid = a + (b - a).div_ceil(2);
        if total(mid) <= cap {
            a = mid;
        } else {
            b = mid - 1;
        }
    }
    Some(a)
}

/// Metadata describing why a renewal/switch/fork hand-off is being built.
pub(super) struct Context<'a> {
    pub why: &'a str,
    pub from: &'a str,
    pub pending: &'a str,
    pub ahead: bool,
    pub was: Option<&'a str>,
}

/// Opening explanation line tailored to why this is a fresh conversation.
fn reason(why: &str, from: &str, ahead: bool) -> String {
    let base = match why {
        "rebirth" | "cut" => "its context was renewed".into(),
        "compacted" => "its CLI compacted the context".into(),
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
    };
    if ahead {
        format!("{base}; a command of the user's follows as its own message, so wait for it")
    } else {
        base
    }
}

/// Compact starting text (S1 + Point 9): a few lines directing the fresh session to run
/// `brigadier now` first, followed by `=== CURRENT INPUT ===` when a new message is pending.
fn compact_start(spec: &Spec, ctx: &Context<'_>) -> Built {
    let id = spec.id.as_str();
    let mut out = format!(
        "[This conversation carries on session {id}: {}.]\n",
        reason(ctx.why, ctx.from, ctx.ahead)
    );
    if let Some(w) = ctx.was {
        out += &format!(
            "\nThe session worked in {w}; you're in {}: paths under the first are now under this one.\n",
            spec.cwd
        );
    }
    out += &format!(
        "\nBefore anything else, you MUST run `brigadier now` — it holds where this session stands right now, the user's decisions, rules, answers and kept lines, your open to-dos, recent talk, and the last steps.\n\
         For older talk or full records, use `brigadier search \"<1-3 words>\" --in {id}` or `brigadier read {id}#<n> [{id}#<m> ...]` (`--raw` on one ref for uncut output); the newest word on a thing wins.\n\
         Lost, back after a long wait, or after your CLI compacted: run `brigadier now` again.\n\
         Then carry on with the next step, as the same agent would have.\n"
    );
    let end = out.len();
    if !ctx.pending.is_empty() && !ctx.ahead {
        out += "\n=== CURRENT INPUT ===";
    }
    Built {
        text: out,
        spans: Spans {
            dec_start: end,
            dec_end: end,
            bank_start: end,
            hist_start: end,
            ptrs_start: end,
            cur_start: end,
        },
        s1_whole_ats: HashSet::new(),
        recent_ats: HashSet::new(),
    }
}

#[allow(dead_code)] // Kept until S5/S7 comparison finishes (Point 10).
fn protocol(id: &str) -> String {
    format!(
        "\n=== PROTOCOL ===\n\
         - Run `brigadier now` first. It shows where this session stands at this moment.\n\
         - The newest message is the job (the current input below, or the newest one in `brigadier now`), unless `brigadier now` shows its turn already ended with a reply — and a reply that only promised work leaves that work open.\n\
         - Look at the real state (files, git, running jobs or workers) before repeating any step that changes something.\n\
         - The newest word on a thing wins; when a message names something you don't have, or before answering or writing from memory, look up what may have changed it with `brigadier search \"<1-3 words>\" --in {id}` or `brigadier read {id}#<n>` (`--raw` for full output), trying other words when the first find nothing, and carry over every wish that still stands.\n\
         - Then carry on with the next step, as the same agent would have.\n\
         - Lost, back after a long wait, or after your CLI compacted: run `brigadier now` again.\n"
    )
}

/// Splits turn blocks into `(spilled, kept_text, kept_unclipped)` within `cap` bytes.
#[allow(dead_code)]
fn split_history(all: &[TurnBlock], cap: usize) -> (&[TurnBlock], String, bool) {
    if cap == 0 {
        return (all, String::new(), true);
    }
    let total: usize = all.iter().map(|b| b.text.len()).sum();
    if total <= cap {
        return (&[], all.iter().map(|b| b.text.as_str()).collect(), true);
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
    let unclipped = text.len() <= cap;
    let clipped = if !unclipped {
        let marker = "\n...[earlier text in this turn omitted]...\n";
        let top = head_lines(&text, (cap / 3).min(2_000));
        if !top.is_empty() && top.len() + marker.len() + 64 < cap {
            let rest = cap.saturating_sub(top.len() + marker.len());
            let end = tail_lines(&text[top.len()..], rest);
            format!("{top}{marker}{end}")
        } else {
            tail_lines(&text, cap).to_string()
        }
    } else {
        text
    };
    (&all[..cut_idx], clipped, unclipped)
}

/// The full log's range, oldest first.
#[allow(dead_code)]
fn range(id: &str, p: &Past) -> String {
    match (p.entries.first(), p.entries.last()) {
        (Some(a), Some(b)) => format!("brigadier read {id}#{} --to {}", a.at, b.at),
        _ => format!("brigadier read {id} --last 1000"),
    }
}

/// Renders the full starting packet with exact byte offsets on every section.
#[allow(dead_code, clippy::too_many_arguments)]
fn render(
    spec: &Spec,
    p: &Past,
    all: &[TurnBlock],
    ctx: &Context<'_>,
    decisions: &str,
    s1_whole_ats: &HashSet<String>,
    skill_block: &str,
    tail_pointers: &str,
    [bank_cap, hist_cap]: Caps,
) -> Built {
    let id = spec.id.as_str();
    let mut out = format!(
        "[This conversation carries on session {id}: {}. Routine tool logs are left out; every step and tool output stays saved and searchable.]\n",
        reason(ctx.why, ctx.from, ctx.ahead)
    );
    if let Some(w) = ctx.was {
        out += &format!(
            "\nThe session worked in {w}; you're in {}: paths under the first are now under this one.\n",
            spec.cwd
        );
    }
    out += &protocol(id);
    out += "\n=== 1. USER'S WORDS, DECISIONS, RULES, ANSWERS & KEPT LINES ===";
    let dec_start = out.len();
    out += decisions;
    let dec_end = out.len();
    out += skill_block;

    let (mut spilled, mut recent, mut unclipped) = split_history(all, hist_cap);
    let pin = (hist_cap >= 1_024)
        .then(|| all.iter().rposition(|b| b.user))
        .flatten()
        .filter(|&u| u < spilled.len());
    let mut pinned = String::new();
    let mut recent_ats = HashSet::new();
    if let Some(u) = pin {
        let pin_cap = hist_cap / 2;
        if all[u].text.len() <= pin_cap {
            recent_ats.extend(all[u].whole_ats.iter().cloned());
        }
        let turn = ends(&all[u].text, pin_cap);
        let (sp, rest, uc) = split_history(all, hist_cap.saturating_sub(turn.len()));
        (spilled, recent, unclipped) = (sp, rest, uc);
        pinned = format!("(The user's last turn and your replies in it:)\n{turn}\n");
        if spilled.len() > u + 1 {
            let (a, b) = (all[u + 1].turn, all[spilled.len() - 1].turn);
            pinned += &format!("(Turns {a}–{b} since are in Section 2 above.)\n");
        }
        pinned += "\n(The newest turns:)\n";
    }
    if unclipped {
        for b in &all[spilled.len()..] {
            recent_ats.extend(b.whole_ats.iter().cloned());
        }
    }
    let range = range(id, p);
    let bank_start = out.len();
    out += &if bank_cap == 0 && !spilled.is_empty() {
        format!(
            "\n=== 2. OLDER CONVERSATION (FACT BANK) ===\n(older turns omitted so standing decisions stay whole; search: `brigadier search \"<1-3 words>\" --in {id}`, full log: `{range}`)\n"
        )
    } else {
        fact_bank(id, spilled, pin, bank_cap, &range)
    };
    let hist_start = out.len();
    out += "\n=== 3. RECENT CONVERSATION (VERBATIM TALK; ROUTINE TOOL LOGS STRIPPED) ===\nHistorical talk for factual recall; check `brigadier now` for live state.\n";
    if let Some(b) = spilled.last() {
        out += &format!(
            "(turns 1–{} archived above; full log oldest first: `{range}`)\n",
            b.turn
        );
    }
    out += &pinned;
    out += &recent;
    let ptrs_start = out.len();
    out += tail_pointers;
    let cur_start = out.len();
    if !ctx.pending.is_empty() && !ctx.ahead {
        out += "\n\n=== CURRENT INPUT ===";
    }
    Built {
        text: out,
        spans: Spans {
            dec_start,
            dec_end,
            bank_start,
            hist_start,
            ptrs_start,
            cur_start,
        },
        s1_whole_ats: s1_whole_ats.clone(),
        recent_ats,
    }
}

/// Rebuilds the decisions sub-block alone with fully superseded entries marked inline, returning
/// `(text, s1_whole_ats)`.
pub(super) fn section1(
    spec: &Spec,
    p: &Past,
    superseded: &HashMap<String, String>,
    max_tok: Option<usize>,
) -> (String, HashSet<String>) {
    match max_tok {
        Some(t) => render_fit_hard(spec, p, superseded, t),
        None => render_all(spec, p, superseded),
    }
}

/// Builds the full starting packet:
/// 1. Older & recent conversation yield first (`bank -> 0`, `history -> 0`) to fit `room`.
/// 2. User words, rules, card answers, kept lines, protocol, and pointers stay WHOLE and expand
///    up to `hard_room` (safely below `rebirth::line_to`).
/// 3. Only if Section 1 alone exceeds `hard_room` are the longest entries water-filled with
///    explicit inline pointers (never dropping any entry).
/// Builds the compact starting text directing the fresh conversation to run `brigadier now`.
pub(super) fn packet(
    spec: &Spec,
    _f: &Fold,
    _p: &Past,
    ctx: &Context<'_>,
    _room: usize,
    _hard_room: usize,
) -> Built {
    compact_start(spec, ctx)
}

#[allow(dead_code)] // Kept until S5/S7 comparison finishes (Point 10).
fn packet_legacy(
    spec: &Spec,
    _f: &Fold,
    p: &Past,
    ctx: &Context<'_>,
    room: usize,
    hard_room: usize,
) -> Built {
    let all = blocks(spec, p);
    let empty = HashMap::new();
    let (decisions, dec_whole) = render_all(spec, p, &empty);
    let skill_block = skills::section(spec, p);
    let tail_pointers = pointers::section(&spec.id, p, note::CONVERSATIONS);
    if room > 0
        && let Some(out) = fit(room, LEAN, [0, 0], |caps| {
            render(
                spec,
                p,
                &all,
                ctx,
                &decisions,
                &dec_whole,
                &skill_block,
                &tail_pointers,
                caps,
            )
        })
    {
        return out;
    }
    let expanded = render(
        spec,
        p,
        &all,
        ctx,
        &decisions,
        &dec_whole,
        &skill_block,
        &tail_pointers,
        [0, 0],
    );
    if super::estimate::tokens(&expanded.text) <= hard_room {
        return expanded;
    }
    let empty_set = HashSet::new();
    let frame = render(
        spec,
        p,
        &all,
        ctx,
        "",
        &empty_set,
        &skill_block,
        &tail_pointers,
        [0, 0],
    );
    let dec_tok = hard_room.saturating_sub(super::estimate::tokens(&frame.text));
    let (fitted, fit_whole) = render_fit_hard(spec, p, &empty, dec_tok);
    render(
        spec,
        p,
        &all,
        ctx,
        &fitted,
        &fit_whole,
        &skill_block,
        &tail_pointers,
        [0, 0],
    )
}

/// Shrinks older and recent conversation within `room` tokens while keeping Section 1 whole.
#[allow(dead_code)]
fn fit(room: usize, mut caps: Caps, floors: Caps, draw: impl Fn(Caps) -> Built) -> Option<Built> {
    let (mut prev, mut step) = (usize::MAX, 1usize);
    loop {
        let out = draw(caps);
        let used = super::estimate::tokens(&out.text);
        if used <= room {
            return Some(out);
        }
        step = if used + 64 >= prev {
            (step * 2).min(16)
        } else {
            1
        };
        prev = used;
        let sp = out.spans;
        let drawn: Caps = [
            sp.hist_start.saturating_sub(sp.bank_start),
            sp.ptrs_start.saturating_sub(sp.hist_start),
        ];
        let shown: Caps = std::array::from_fn(|i| caps[i].min(drawn[i]));
        let spills = shown[1] > floors[1];
        caps = std::array::from_fn(|i| {
            if i == 0 && spills {
                caps[i].min(shown[0] + shown[1])
            } else {
                shown[i]
            }
        });
        let over = ((used - room) * 3 + 256).saturating_mul(step);
        let spare: Caps = std::array::from_fn(|i| shown[i].saturating_sub(floors[i]));
        let all: usize = spare.iter().sum();
        if all == 0 {
            return None;
        }
        for i in 0..2 {
            caps[i] -= (over * spare[i]).div_ceil(all).min(spare[i]);
        }
    }
}

/// `text` within about `max` bytes: its start and end on clean line/word boundaries.
#[allow(dead_code)]
fn ends(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.into();
    }
    let start = head_lines(text, max / 2).trim_end();
    let end = tail_lines(text, max / 2);
    format!("{start}\n...[middle cut; `brigadier read` has it whole]...\n{end}")
}
