//! Deterministic skeleton renewal: renders a fresh conversation's hand-off directly from
//! Brigadier's session log with no LLM summary turn, ordered Orientation-first:
//!   1. ORIENTATION, DECISIONS & LIVE STATE (what the user wants now -> decisions/rules/answers/
//!      kept lines -> Next & plain tool state -> all open to-dos -> everything running/waiting ->
//!      what was changed -> lower-priority finished work)
//!   2. OLDER CONVERSATION (FACT BANK, swapped by Regime 1 KEEP or Regime 2 preflight)
//!   3. RECENT CONVERSATION (clean verbatim talk; routine `[Tools]` logs stripped) +
//!      `## Where everything else is` (always present).
//! Finished work gives way FIRST, then older/recent conversation; orientation, decisions, and all
//! open work stay whole and expand up to `hard_room` (below `rebirth::line_to`).

mod bank;
mod blocks;
mod fact;
mod live;
mod rules;

use self::bank::fact_bank;
use self::blocks::{TurnBlock, blocks};
use self::live::{after_decisions, finished_work, top_shown_refs, wants_now};
use self::rules::{render_all, render_fit_hard};
use super::text::{head_lines, tail_lines};
use super::{Past, note, pointers, records};
use crate::{Spec, fold::Fold};
use std::collections::{HashMap, HashSet};

pub(super) use self::blocks::{peer_body, words};
pub(crate) use self::fact::strip_worker_boilerplate;
pub(super) use self::live::{extra_changed_files, todo_split};

/// Exact byte offsets of every swappable section in a rendered hand-off packet, carried
/// directly from `render()` so quoted hand-offs in messages can never mis-split sections.
#[derive(Clone, Copy)]
pub struct Spans {
    pub dec_start: usize,
    pub dec_end: usize,
    pub fin_len: usize,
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

/// Budgets in characters for yieldable sections: `[finished_work, fact_bank, recent_history]`.
/// Protected orientation, decisions, open to-dos, running/waiting, changes, and pointers are
/// never capped here.
type Caps = [usize; 3];
const LEAN: Caps = [6_000, 62_000, 6_000];
const SWITCH_HIST_FLOOR: usize = 2_000;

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
    pub to: &'a str,
    pub model: Option<&'a str>,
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

/// Splits turn blocks into `(spilled, kept_text, kept_unclipped)` within `cap` bytes.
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
fn range(id: &str, p: &Past) -> String {
    match (p.entries.first(), p.entries.last()) {
        (Some(a), Some(b)) => format!("brigadier read {id}#{} --to {}", a.at, b.at),
        _ => format!("brigadier read {id} --last 1000"),
    }
}

/// Renders the full orientation-first skeleton packet with exact byte offsets on every section.
#[allow(clippy::too_many_arguments)]
fn render(
    spec: &Spec,
    p: &Past,
    all: &[TurnBlock],
    ctx: &Context<'_>,
    wants: &str,
    decisions: &str,
    s1_whole_ats: &HashSet<String>,
    open_state: &str,
    finished_parts: &[String],
    tail_pointers: &str,
    [fin_cap, bank_cap, hist_cap]: Caps,
) -> Built {
    let id = spec.id.as_str();
    let mut out = format!(
        "[This conversation carries on session {id}: {}. Routine tool logs are left out so you can orient immediately — every step and tool output stays saved and searchable via `brigadier search \"<1-3 words>\" --in {id}` and `brigadier read {id}#<n> --raw`.]\n",
        reason(ctx.why, ctx.from)
    );
    if let Some(w) = ctx.was {
        out += &format!(
            "\nThe session worked in {w}; you're in {}: paths under the first are now under this one.\n",
            spec.cwd
        );
    }
    out += "\n=== 1. ORIENTATION, DECISIONS & LIVE STATE (AUTHORITATIVE; RECHECK WITH `brigadier sessions` / `git` BEFORE REPORTING) ===";
    out += wants;
    let dec_start = out.len();
    out += decisions;
    let dec_end = out.len();
    out += open_state;
    let fin_start = out.len();
    out += &finished_work(finished_parts, fin_cap);
    let fin_len = out.len() - fin_start;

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
            "\n=== 2. OLDER CONVERSATION (FACT BANK) ===\n(older turns omitted so standing decisions and open work stay whole; search: `brigadier search \"<1-3 words>\" --in {id}`, full log: `{range}`)\n"
        )
    } else {
        fact_bank(id, spilled, pin, bank_cap, &range)
    };
    let hist_start = out.len();
    out += "\n=== 3. RECENT CONVERSATION (VERBATIM TALK; ROUTINE TOOL LOGS STRIPPED) ===\nHistorical talk for factual recall only. Where earlier prose conflicts with Section 1 (LIVE STATE), Section 1 is authoritative.\n";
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
            fin_len,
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
    let (top_refs, top_whole) = top_shown_refs(spec, p);
    match max_tok {
        Some(t) => render_fit_hard(spec, p, superseded, &top_refs, &top_whole, t),
        None => render_all(spec, p, superseded, &top_refs, &top_whole),
    }
}

/// Builds the full orientation-first packet:
/// 1. Finished work yields FIRST (`finished_work -> 0`).
/// 2. Older & recent conversation yield SECOND (`bank -> 0`, `history -> hist_floor`).
/// 3. Protected orientation, decisions, open to-dos, running/waiting, changes, and lookup
///    pointers stay WHOLE and expand up to `hard_room` (safely below `rebirth::line_to`).
/// 4. Only if protected core exceeds `hard_room` are the longest decision lines water-filled with
///    explicit inline pointers (never dropping any entry).
pub(super) fn packet(
    spec: &Spec,
    f: &Fold,
    p: &Past,
    ctx: &Context<'_>,
    room: usize,
    hard_room: usize,
) -> Built {
    let all = blocks(spec, p);
    let empty = HashMap::new();
    let (top_refs, top_whole) = top_shown_refs(spec, p);
    let wants = wants_now(spec, p, ctx.why == "switched");
    let (decisions, dec_whole) = render_all(spec, p, &empty, &top_refs, &top_whole);
    let (open_state, finished_parts) = after_decisions(spec, f, p, ctx, usize::MAX);
    let mut tail_pointers = pointers::section(&spec.id, p, note::CONVERSATIONS);
    tail_pointers += &format!(
        "(Snapshot as of {}. See ## Next near the top for where to continue.)\n",
        records::when(p.end)
    );
    let hist_floor = if matches!(ctx.why, "switched" | "cut") {
        SWITCH_HIST_FLOOR
    } else {
        0
    };
    let floors: Caps = [0, 0, hist_floor];
    if room > 0
        && let Some(out) = fit(room, LEAN, floors, |caps| {
            render(
                spec,
                p,
                &all,
                ctx,
                &wants,
                &decisions,
                &dec_whole,
                &open_state,
                &finished_parts,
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
        &wants,
        &decisions,
        &dec_whole,
        &open_state,
        &finished_parts,
        &tail_pointers,
        [0, 0, hist_floor],
    );
    if super::estimate::tokens(&expanded.text) <= hard_room {
        return expanded;
    }
    if hist_floor > 0 {
        let tighter = render(
            spec,
            p,
            &all,
            ctx,
            &wants,
            &decisions,
            &dec_whole,
            &open_state,
            &finished_parts,
            &tail_pointers,
            [0, 0, 0],
        );
        if super::estimate::tokens(&tighter.text) <= hard_room {
            return tighter;
        }
    }
    // Ceiling overflow: shorten oversized open-list lines FIRST (preserving every open item and
    // its reference) while keeping all decisions whole; only shrink decisions if still over.
    let draw_open = |cap: usize, dec: &str, whole: &HashSet<String>| {
        let (open_s, _) = after_decisions(spec, f, p, ctx, cap);
        render(
            spec,
            p,
            &all,
            ctx,
            &wants,
            dec,
            whole,
            &open_s,
            &[],
            &tail_pointers,
            [0, 0, 0],
        )
    };
    if let Some(cap) = fit_ceiling(48, 400, hard_room, |c| {
        super::estimate::tokens(&draw_open(c, &decisions, &dec_whole).text)
    }) {
        return draw_open(cap, &decisions, &dec_whole);
    }
    let (compact_open, _) = after_decisions(spec, f, p, ctx, 48);
    let empty_set = HashSet::new();
    let frame = render(
        spec,
        p,
        &all,
        ctx,
        &wants,
        "",
        &empty_set,
        &compact_open,
        &[],
        &tail_pointers,
        [0, 0, 0],
    );
    let dec_tok = hard_room.saturating_sub(super::estimate::tokens(&frame.text));
    let (fitted, fit_whole) =
        render_fit_hard(spec, p, &empty, &top_refs, &top_whole, dec_tok);
    render(
        spec,
        p,
        &all,
        ctx,
        &wants,
        &fitted,
        &fit_whole,
        &compact_open,
        &[],
        &tail_pointers,
        [0, 0, 0],
    )
}

/// Shrinks yieldable sections within `room` tokens while keeping all protected orientation,
/// decisions, and open work untouched: finished work gives way FIRST, then bank + history.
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
            sp.fin_len,
            sp.hist_start.saturating_sub(sp.bank_start),
            sp.ptrs_start.saturating_sub(sp.hist_start),
        ];
        let shown: Caps = std::array::from_fn(|i| caps[i].min(drawn[i]));
        let spills = shown[2] > floors[2];
        caps = std::array::from_fn(|i| {
            if i == 1 && spills {
                caps[i].min(shown[1] + shown[2])
            } else {
                shown[i]
            }
        });
        let over = ((used - room) * 3 + 256).saturating_mul(step);
        let spare: Caps = std::array::from_fn(|i| shown[i].saturating_sub(floors[i]));
        // Finished work (`0`) yields completely before older/recent conversation (`1`, `2`).
        let group = [&[0usize][..], &[1, 2][..]]
            .into_iter()
            .find(|g| g.iter().any(|&i| spare[i] > 0))?;
        let all: usize = group.iter().map(|&i| spare[i]).sum();
        for &i in group {
            caps[i] -= (over * spare[i]).div_ceil(all).min(spare[i]);
        }
    }
}

/// `text` within about `max` bytes: its start and end on clean line/word boundaries.
fn ends(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.into();
    }
    let start = head_lines(text, max / 2).trim_end();
    let end = tail_lines(text, max / 2);
    format!("{start}\n...[middle cut; `brigadier read` has it whole]...\n{end}")
}
