//! Section 2 of skeleton hand-off packets: deterministic depth-1 archive of older turns.

use super::super::records::key;
use super::blocks::TurnBlock;
use super::fact::{Fact, LONG_FACT, REPLY, Style};
use super::fit_ceiling;
use std::collections::HashMap;

/// Body length ceilings (in characters) Section 2 water-fills down through so the user's own words
/// AND the lead's final answers to the user get space first while worker reports and interim
/// worker-wake replies shrink first.
const W_FLOOR: usize = 400;
const W_TIGHT: usize = 160;
const U_A_FLOOR: usize = 500;
const A_FLOOR: usize = 140;
const Q_FLOOR: usize = 120;
const A_MIN: usize = 80;
/// Soft ceiling for per-turn intermediate notes before worker reports yield, and floor before
/// collapsing a turn's notes to an explicit omitted-count pointer.
const NOTE_SOFT: usize = 2_000;
const NOTE_FLOOR: usize = 120;

struct Seen<'a> {
    cnt: usize,
    first_turn: usize,
    first_at: &'a str,
    last_idx: usize,
}

/// Folds exact repeated `(user/peer, Q, A, files)` turns into one entry at the last occurrence so
/// chronological order and overflow eviction follow the newest time it was said.
/// Returns `(last_fact, count, first_turn, first_at)`.
fn dedup_facts<'a>(items: &[&'a Fact]) -> Vec<(&'a Fact, usize, usize, &'a str)> {
    let mut meta = HashMap::new();
    for (i, &f) in items.iter().enumerate() {
        if let Some(k) = f.dedup_key() {
            meta.entry(k)
                .and_modify(|e: &mut Seen<'a>| {
                    e.cnt += 1;
                    if e.first_at.is_empty() && !f.at().is_empty() {
                        e.first_at = f.at();
                    }
                    e.last_idx = i;
                })
                .or_insert(Seen {
                    cnt: 1,
                    first_turn: f.turn,
                    first_at: f.at(),
                    last_idx: i,
                });
        }
    }
    let mut out = Vec::with_capacity(items.len());
    for (i, &f) in items.iter().enumerate() {
        if let Some(k) = f.dedup_key() {
            let s = &meta[&k];
            if i != s.last_idx {
                continue;
            }
            out.push((f, s.cnt, s.first_turn, s.first_at));
        } else {
            out.push((f, 1, f.turn, f.at()));
        }
    }
    out
}

type Step = (usize, usize, fn(usize) -> Style);

fn style(
    u_max: usize,
    other_max: usize,
    u_a: usize,
    other_a: usize,
    reasoning_max: usize,
    compact: bool,
) -> Style {
    Style {
        u_max,
        other_max,
        u_a,
        other_a,
        reasoning_max,
        compact,
    }
}

/// Section 2: deterministic depth-1 archive of turns spilled from Section 3. Folds exact duplicate
/// turns losslessly, keeps the user's own words whole longest while replies and worker/peer reports
/// shrink first, switches to compact lines before evicting anything, and keeps user turns longest
/// on extreme overflow with one clear look-up line for anything omitted.
/// `skip`: a turn shown verbatim elsewhere.
pub(super) fn fact_bank(
    id: &str,
    spilled: &[TurnBlock],
    skip: Option<usize>,
    cap: usize,
    range: &str,
) -> String {
    let out = String::from("\n=== 2. OLDER CONVERSATION (FACT BANK) ===\n");
    let raw: Vec<&Fact> = (spilled.iter().enumerate())
        .filter(|(i, _)| Some(*i) != skip)
        .filter_map(|(_, b)| b.fact.as_ref())
        .collect();
    if raw.is_empty() {
        return out + "Empty.\n";
    }
    let items = dedup_facts(&raw);
    let render = |st: Style| -> Vec<String> {
        items
            .iter()
            .map(|&(f, cnt, first, _)| f.render(id, st, (cnt > 1).then_some((cnt, first))))
            .collect()
    };
    let size = |st: Style| -> usize {
        items
            .iter()
            .map(|&(f, cnt, first, _)| f.render(id, st, (cnt > 1).then_some((cnt, first))).len())
            .sum()
    };
    let max_notes = items
        .iter()
        .map(|(f, ..)| f.notes_len())
        .max()
        .unwrap_or(0);
    let full = style(
        usize::MAX,
        usize::MAX,
        usize::MAX,
        usize::MAX,
        usize::MAX,
        false,
    );
    if size(full) <= cap {
        return out + &render(full).concat();
    }
    // 0. Water-fill mega-turns' intermediate notes down to NOTE_SOFT before touching worker text.
    if max_notes > NOTE_SOFT
        && let Some(r) = fit_ceiling(NOTE_SOFT, max_notes, cap, |r| {
            size(style(usize::MAX, usize::MAX, usize::MAX, usize::MAX, r, false))
        })
    {
        return out + &render(style(usize::MAX, usize::MAX, usize::MAX, usize::MAX, r, false)).concat();
    }
    let n_soft = max_notes.min(NOTE_SOFT);
    // 1. Shrink replies to worker/peer wakes and worker/peer report bodies down to W_TIGHT/A_MIN
    //    while keeping intermediate notes up to NOTE_SOFT whole, then water-fill notes smoothly
    //    with fit_ceiling down to NOTE_FLOOR before collapsing notes to explicit omitted pointers.
    if let Some(a) = fit_ceiling(A_FLOOR, REPLY, cap, |a| {
        size(style(usize::MAX, usize::MAX, usize::MAX, a, n_soft, false))
    }) {
        return out + &render(style(usize::MAX, usize::MAX, usize::MAX, a, n_soft, false)).concat();
    }
    if let Some(w) = fit_ceiling(W_FLOOR, LONG_FACT, cap, |w| {
        size(style(usize::MAX, w, usize::MAX, A_FLOOR, n_soft, false))
    }) {
        return out + &render(style(usize::MAX, w, usize::MAX, A_FLOOR, n_soft, false)).concat();
    }
    if let Some(w) = fit_ceiling(W_TIGHT, W_FLOOR, cap, |w| {
        size(style(usize::MAX, w, usize::MAX, A_FLOOR, n_soft, false))
    }) {
        return out + &render(style(usize::MAX, w, usize::MAX, A_FLOOR, n_soft, false)).concat();
    }
    if let Some(a) = fit_ceiling(A_MIN, A_FLOOR, cap, |a| {
        size(style(usize::MAX, W_TIGHT, usize::MAX, a, n_soft, false))
    }) {
        return out + &render(style(usize::MAX, W_TIGHT, usize::MAX, a, n_soft, false)).concat();
    }
    if n_soft > NOTE_FLOOR
        && let Some(r) = fit_ceiling(NOTE_FLOOR, n_soft, cap, |r| {
            size(style(usize::MAX, W_TIGHT, usize::MAX, A_MIN, r, false))
        })
    {
        return out + &render(style(usize::MAX, W_TIGHT, usize::MAX, A_MIN, r, false)).concat();
    }
    let no_notes = style(usize::MAX, W_TIGHT, usize::MAX, A_MIN, 0, false);
    if max_notes > 0 && size(no_notes) <= cap {
        return out + &render(no_notes).concat();
    }
    let steps: &[Step] = &[
        // 2. Shrink worker/peer report bodies further before touching the lead's answers to the user.
        (Q_FLOOR, W_TIGHT, |w| {
            style(usize::MAX, w, usize::MAX, A_MIN, 0, false)
        }),
        // 3. Only if still over cap: trim the lead's answers to the user smoothly.
        (U_A_FLOOR, REPLY, |a| {
            style(usize::MAX, Q_FLOOR, a, A_MIN, 0, false)
        }),
        (A_FLOOR, U_A_FLOOR, |a| {
            style(usize::MAX, Q_FLOOR, a, A_MIN, 0, false)
        }),
        // 4. Trim long user prompts, switch to compact format, then trim user answers further.
        (W_FLOOR, LONG_FACT, |u| {
            style(u, Q_FLOOR, A_FLOOR, A_MIN, 0, false)
        }),
        (Q_FLOOR, W_FLOOR, |u| {
            style(u, Q_FLOOR, A_FLOOR, A_MIN, 0, true)
        }),
        (A_MIN, A_FLOOR, |a| {
            style(Q_FLOOR, Q_FLOOR, a, A_MIN, 0, true)
        }),
        (0, A_MIN, |a| style(Q_FLOOR, Q_FLOOR, a, A_MIN, 0, true)),
    ];
    for &(lo, hi, make) in steps {
        if let Some(v) = fit_ceiling(lo, hi, cap, |v| size(make(v))) {
            return out + &render(make(v)).concat();
        }
    }
    // Keep generous answers on user turns too unless user turns alone exceed `cap`; worker/peer
    // turns stay at their compact floor and drop oldest first.
    let u_a = [U_A_FLOOR, A_FLOOR, A_MIN]
        .into_iter()
        .find(|&a| {
            let st = style(W_FLOOR, Q_FLOOR, a, A_MIN, 0, true);
            items
                .iter()
                .filter(|(f, ..)| f.is_user())
                .map(|&(f, cnt, first, _)| {
                    f.render(id, st, (cnt > 1).then_some((cnt, first))).len()
                })
                .sum::<usize>()
                <= cap
        })
        .unwrap_or(0);
    let u_max = if u_a >= A_FLOOR { W_FLOOR } else { Q_FLOOR };
    let rendered = render(style(u_max, Q_FLOOR, u_a, A_MIN, 0, true));
    let total_turns: usize = items.iter().map(|(_, cnt, _, _)| *cnt).sum();
    let marker = |n: usize, first: &str, last: &str| {
        let read = if !first.is_empty() && !last.is_empty() {
            format!("brigadier read {id}#{first} --to {last}")
        } else {
            range.to_string()
        };
        format!(
            "({n} older turns omitted: `{read}`, or `brigadier search \"<words>\" --in {id}`)\n"
        )
    };
    let mut left = cap.saturating_sub(marker(total_turns, "", "").len() + 16);
    let mut keep = vec![false; items.len()];
    // Keep the user's own turns longest; fill any remaining room with the newest worker/peer turns.
    for want_user in [true, false] {
        for i in (0..items.len()).rev() {
            if items[i].0.is_user() != want_user {
                continue;
            }
            if rendered[i].len() > left {
                break;
            }
            keep[i] = true;
            left -= rendered[i].len();
        }
    }
    let mut omitted = 0usize;
    let (mut first_at, mut last_at) = ("", "");
    for (i, &(f, cnt, _, start_at)) in items.iter().enumerate() {
        if keep[i] {
            continue;
        }
        omitted += cnt;
        for at in [start_at, f.at()] {
            if at.is_empty() {
                continue;
            }
            if first_at.is_empty() || key(at) < key(first_at) {
                first_at = at;
            }
            if last_at.is_empty() || key(at) > key(last_at) {
                last_at = at;
            }
        }
    }
    let more = match omitted {
        0 => String::new(),
        n => marker(n, first_at, last_at),
    };
    let kept: String = rendered
        .into_iter()
        .enumerate()
        .filter(|(i, _)| keep[*i])
        .map(|(_, l)| l)
        .collect();
    out + &more + &kept
}
