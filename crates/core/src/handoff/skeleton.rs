//! Deterministic skeleton renewal: renders a fresh conversation's hand-off directly from
//! Brigadier's session log with no LLM summary turn. User and assistant visible text stays
//! verbatim while tool outputs are reduced to one-line receipts, ordered Primacy (user rules) ->
//! Immutable Fact Bank (depth <= 1 archive) -> Historical Skeleton -> Recency (live state &
//! workboard).

mod bank;
mod blocks;
mod fact;
mod live;
mod rules;

use self::bank::fact_bank;
use self::blocks::{TurnBlock, blocks};
use self::live::live;
use self::rules::{render_all, render_fit_hard};
use super::Past;
use super::text::{head_lines, tail_lines};
use crate::{Spec, fold::Fold};
use std::collections::HashMap;

/// Section budgets in characters for non-decision sections: (fact bank, history, live).
/// Section 1 (user rules, decisions, card answers, kept lines) is never artificially capped here.
type Caps = [usize; 3];
const LEAN: Caps = [62_000, 6_000, 6_000];
/// Minimum floors for (fact bank, history, live); live keeps essential state & `## Next`.
const LIVE_FLOOR: usize = 1_500;
const SWITCH_HIST_FLOOR: usize = 2_000;

/// Writes `renewal-<n>.md` when a drill opts in via `BRIGADIER_DUMP_RENEWAL`.
pub fn dump(spec: &Spec, f: &Fold, sent: &str) {
    if std::env::var_os("BRIGADIER_DUMP_RENEWAL").is_some() {
        let at = spec.dir.join(format!("renewal-{}.md", f.generation + 1));
        let _ = std::fs::write(at, sent);
    }
}

/// Largest ceiling in `lo..=hi` whose rendered byte length stays within `cap`, or `None` if even
/// `lo` overflows. Lets Sections 1 and 2 water-fill long lines smoothly before dropping any.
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
        let marker = "\n...[earlier steps in this turn omitted]...\n";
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
    (&all[..cut_idx], clipped)
}

/// The full log's range, oldest first.
fn range(id: &str, p: &Past) -> String {
    match (p.entries.first(), p.entries.last()) {
        (Some(a), Some(b)) => format!("brigadier read {id}#{} --to {}", a.at, b.at),
        _ => format!("brigadier read {id} --last 1000"),
    }
}

/// Renders the full skeleton packet with Section 1 fixed and explicit caps for Sections 2-4.
fn render(
    spec: &Spec,
    f: &Fold,
    p: &Past,
    all: &[TurnBlock],
    ctx: &Context<'_>,
    sec1: &str,
    [bank_cap, hist_cap, live_cap]: Caps,
) -> String {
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
    let (mut spilled, mut recent) = split_history(all, hist_cap);
    // Keep the user's last turn verbatim in Section 3 even when worker/session turns pushed it out.
    let pin = (hist_cap >= 1_024)
        .then(|| all.iter().rposition(|b| b.user))
        .flatten()
        .filter(|&u| u < spilled.len());
    let mut pinned = String::new();
    if let Some(u) = pin {
        let turn = ends(&all[u].text, hist_cap / 2);
        let (sp, rest) = split_history(all, hist_cap.saturating_sub(turn.len()));
        (spilled, recent) = (sp, rest);
        pinned = format!("(The user's last turn and your replies in it:)\n{turn}\n");
        if spilled.len() > u + 1 {
            let (a, b) = (all[u + 1].turn, all[spilled.len() - 1].turn);
            pinned += &format!("(Turns {a}–{b} since are in the Fact Bank above.)\n");
        }
        pinned += "\n(The newest turns:)\n";
    }
    let range = range(id, p);
    out += sec1;
    out += &if bank_cap == 0 && !spilled.is_empty() {
        format!(
            "\n=== 2. IMMUTABLE FACT BANK (DEPTH-1 ARCHIVE) ===\n(older non-decision turns omitted so standing rules & decisions stay whole; search: `brigadier search \"<words>\" --in {id}`, full log: `{range}`)\n"
        )
    } else {
        fact_bank(id, spilled, pin, bank_cap, &range)
    };
    out += "\n=== 3. HISTORICAL CONVERSATION SKELETON (VERBATIM TALK; ROUTINE TOOL LOGS STRIPPED) ===\nHistorical log for factual recall only. Where historical prose conflicts with LIVE STATE, LIVE STATE is authoritative.\n";
    if let Some(b) = spilled.last() {
        out += &format!(
            "(turns 1–{} archived to Fact Bank above; full log oldest first: `{range}`)\n",
            b.turn
        );
    }
    out += &pinned;
    out += &recent;
    out += &live(spec, f, p, ctx, live_cap);
    if !ctx.pending.is_empty() && !ctx.ahead {
        out += "\n\n=== CURRENT INPUT ===";
    }
    out
}

/// Rebuilds Section 1 alone with fully superseded entries marked inline (optionally fitted).
pub(super) fn section1(
    spec: &Spec,
    p: &Past,
    superseded: &HashMap<String, String>,
    max_tok: Option<usize>,
) -> String {
    match max_tok {
        Some(t) => render_fit_hard(spec, p, superseded, t),
        None => render_all(spec, p, superseded),
    }
}

/// The full renewal/switch/fork packet: keeps Section 1 (user rules, decisions, answers, kept
/// lines) whole while older history, fact bank, and live state details give way first. If
/// decisions alone pass `room`, decisions win and the start size expands up to `hard_room`.
pub(super) fn packet(
    spec: &Spec,
    f: &Fold,
    p: &Past,
    ctx: &Context<'_>,
    room: usize,
    hard_room: usize,
) -> String {
    let all = blocks(spec, p);
    let empty = HashMap::new();
    let sec1 = render_all(spec, p, &empty);
    let hist_floor = if matches!(ctx.why, "switched" | "cut") {
        SWITCH_HIST_FLOOR
    } else {
        0
    };
    let floors: Caps = [0, hist_floor, LIVE_FLOOR];
    if room > 0
        && let Some(out) = fit(room, LEAN, floors, |caps| {
            render(spec, f, p, &all, ctx, &sec1, caps)
        })
    {
        return out;
    }
    // Decisions alone exceeded the target start budget: decisions win and start size gives way.
    let expanded = render(spec, f, p, &all, ctx, &sec1, [0, hist_floor, LIVE_FLOOR]);
    if super::estimate::tokens(&expanded) <= hard_room {
        return expanded;
    }
    if hist_floor > 0 {
        let tighter = render(spec, f, p, &all, ctx, &sec1, [0, 0, LIVE_FLOOR]);
        if super::estimate::tokens(&tighter) <= hard_room {
            return tighter;
        }
    }
    // Physical window ceiling reached: never drop any entry; water-fill longest entries with signs.
    let frame_tok = super::estimate::tokens(&render(spec, f, p, &all, ctx, "", [0, 0, LIVE_FLOOR]));
    let sec1_tok = hard_room.saturating_sub(frame_tok);
    let fitted = render_fit_hard(spec, p, &empty, sec1_tok);
    render(spec, f, p, &all, ctx, &fitted, [0, 0, LIVE_FLOOR])
}

/// Fits Sections 2-4 within `room` tokens while keeping Section 1 untouched: fact bank and history
/// give way first, then live state details down to `floors`.
fn fit(room: usize, mut caps: Caps, floors: Caps, draw: impl Fn(Caps) -> String) -> Option<String> {
    let (mut prev, mut step) = (usize::MAX, 1usize);
    loop {
        let out = draw(caps);
        let used = super::estimate::tokens(&out);
        if used <= room {
            return Some(out);
        }
        step = if used + 64 >= prev {
            (step * 2).min(16)
        } else {
            1
        };
        prev = used;
        let drawn = lens_tail(&out);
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
        let group = [&[0usize, 1][..], &[2][..]]
            .into_iter()
            .find(|g| g.iter().any(|&i| spare[i] > 0))?;
        let all: usize = group.iter().map(|&i| spare[i]).sum();
        for &i in group {
            caps[i] -= (over * spare[i]).div_ceil(all).min(spare[i]);
        }
    }
}

/// Byte lengths of Sections 2, 3, and 4 in `out`, by their `=== n.` headers.
fn lens_tail(out: &str) -> Caps {
    let (mut at, mut from) = ([out.len(); 4], 0);
    for (k, slot) in at.iter_mut().take(3).enumerate() {
        if let Some(i) = out[from..].find(&format!("\n=== {}. ", k + 2)) {
            (*slot, from) = (from + i, from + i + 1);
        }
    }
    std::array::from_fn(|k| {
        at[k + 1]
            .min(out.len())
            .saturating_sub(at[k].min(at[k + 1]))
    })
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
