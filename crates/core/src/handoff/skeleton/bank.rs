//! Section 2 of skeleton hand-off packets: deterministic depth-1 archive of older turns.

use super::super::records::key;
use super::blocks::TurnBlock;
use super::fact::{Fact, LONG_FACT, REPLY, Style};
use super::fit_ceiling;
use std::collections::HashMap;

/// Body length ceilings (in characters) Section 2 water-fills down through so the user's own words
/// stay whole longest in any language while replies and worker/peer reports shrink first.
const W_FLOOR: usize = 400;
const A_FLOOR: usize = 140;
const Q_FLOOR: usize = 120;
const A_MIN: usize = 80;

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
    reasoning: bool,
    files: bool,
    compact: bool,
) -> Style {
    Style {
        u_max,
        other_max,
        u_a,
        other_a,
        reasoning,
        files,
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
    let out = String::from("\n=== 2. IMMUTABLE FACT BANK (DEPTH-1 ARCHIVE) ===\n");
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
    for st in [
        style(
            usize::MAX,
            usize::MAX,
            usize::MAX,
            usize::MAX,
            true,
            true,
            false,
        ),
        style(
            usize::MAX,
            usize::MAX,
            usize::MAX,
            usize::MAX,
            true,
            false,
            false,
        ),
        style(
            usize::MAX,
            usize::MAX,
            usize::MAX,
            usize::MAX,
            false,
            false,
            false,
        ),
    ] {
        let lines = render(st);
        if lines.iter().map(String::len).sum::<usize>() <= cap {
            return out + &lines.concat();
        }
    }
    let steps: &[Step] = &[
        (A_FLOOR, REPLY, |a| {
            style(usize::MAX, usize::MAX, a, a, false, false, false)
        }),
        (W_FLOOR, LONG_FACT, |w| {
            style(usize::MAX, w, A_FLOOR, A_FLOOR, false, false, false)
        }),
        (A_MIN, A_FLOOR, |a| {
            style(usize::MAX, W_FLOOR, a, a, false, false, false)
        }),
        (Q_FLOOR, W_FLOOR, |w| {
            style(usize::MAX, w, A_MIN, A_MIN, false, false, false)
        }),
        (W_FLOOR, LONG_FACT, |u| {
            style(u, Q_FLOOR, A_MIN, A_MIN, false, false, false)
        }),
        (Q_FLOOR, W_FLOOR, |u| {
            style(u, Q_FLOOR, A_MIN, A_MIN, false, false, true)
        }),
        (0, A_MIN, |a| {
            style(Q_FLOOR, Q_FLOOR, a, A_MIN, false, false, true)
        }),
    ];
    for &(lo, hi, make) in steps {
        if let Some(v) = fit_ceiling(lo, hi, cap, |v| size(make(v))) {
            return out + &render(make(v)).concat();
        }
    }
    // Keep replies on user turns too unless user turns alone exceed `cap`; worker and peer turns
    // always keep a readable floor (`Q_FLOOR` body + `A_MIN` reply) and drop oldest first.
    let floor_st = style(Q_FLOOR, Q_FLOOR, A_MIN, A_MIN, false, false, true);
    let user_floor: usize = items
        .iter()
        .filter(|(f, ..)| f.is_user())
        .map(|&(f, cnt, first, _)| {
            f.render(id, floor_st, (cnt > 1).then_some((cnt, first)))
                .len()
        })
        .sum();
    let u_a = if user_floor <= cap { A_MIN } else { 0 };
    let rendered = render(style(Q_FLOOR, Q_FLOOR, u_a, A_MIN, false, false, true));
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
