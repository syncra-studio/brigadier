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
const RULES: usize = 12_000;
const FACT_BANK: usize = 16_000;
const HISTORY: usize = 60_000;
const RECOVERY_HISTORY: usize = 20_000;
const LIVE: usize = 8_000;
/// Short Q&A threshold for deterministic depth-1 archiving when history overflows `HISTORY`.
const SHORT_FACT: usize = 300;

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

/// `s` whole up to `max` characters, else its start and end around a pointer to it whole.
fn clip(id: &str, e: &Entry, max: usize) -> String {
    let s = e.text.trim_end();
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

/// A rendered history chunk tied to its turn number and whether it holds a short Q&A fact.
struct TurnBlock {
    turn: usize,
    text: String,
    fact: Option<String>,
}

/// Renders the conversation as per-turn blocks, capturing short raw Q&A pairs for depth-1 overflow.
fn blocks(id: &str, p: &Past) -> Vec<TurnBlock> {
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
        if e.from == "user" && e.text.trim().chars().count() <= SHORT_FACT {
            u_short = Some(clean(&e.text));
        }
        if e.from == "agent" && e.text.trim().chars().count() <= SHORT_FACT {
            let line = clean(&e.text);
            if !line.is_empty() && !a_short.contains(&line) {
                a_short.push(line);
            }
        }
        cur += &match e.from {
            "user" | "peer" => format!("{}\n", clip(id, e, 8_000)),
            "agent" => format!("{}\n", clip(id, e, 4_000)),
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
                format!("- [{id}#{}] {}\n", e.at, clip(id, e, 8_000)),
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
            out += &format!("(older ones: `brigadier read {id} --user`)\n");
            break;
        }
        left -= line.len();
        kept.push(line);
    }
    out + &kept.into_iter().rev().collect::<String>()
}

/// Section 2: explicit kept lines plus deterministic depth-1 short Q&A facts from spilled turns.
fn fact_bank(spec: &Spec, p: &Past, spilled: &[TurnBlock], cap: usize) -> String {
    let mut lines: Vec<String> = crate::keeps::list(&spec.dir)
        .into_iter()
        .map(|l| match l.ts {
            0 => format!("- [kept] {}\n", l.text.trim()),
            ts => format!("- [kept {}] {}\n", clock(ts, p.end), l.text.trim()),
        })
        .collect();
    for b in spilled {
        if let Some(f) = &b.fact {
            lines.push(f.clone());
        }
    }
    let out = String::from("\n=== 2. IMMUTABLE FACT BANK (DEPTH-1 ARCHIVE) ===\n");
    if lines.is_empty() || cap == 0 {
        return out + "Empty.\n";
    }
    let (mut kept, mut left) = (vec![], cap);
    for l in lines.into_iter().rev() {
        if l.len() > left {
            break;
        }
        left -= l.len();
        kept.push(l);
    }
    out + &kept.into_iter().rev().collect::<String>()
}

/// Continuation instruction for `## Next`, shared with the legacy note so cut/switched/stopped
/// renewals always tell the fresh conversation what to resume and what not to redo.
pub(super) fn next_step(
    id: &str,
    p: &Past,
    why: &str,
    last: &serde_json::Value,
    branch: &str,
    pending: &str,
    ahead: bool,
) -> String {
    let newest = p
        .entries
        .iter()
        .rev()
        .find(|e| matches!(e.from, "user" | "worker" | "peer"));
    match why {
        "cut" | "switched" if why == "cut" || last["outcome"] != "done" => {
            let tool = p
                .entries
                .iter()
                .rev()
                .find(|e| e.from == "tool" && !e.who.is_empty());
            let at = tool.map_or(String::new(), |t| {
                format!(", its last step {} ({id}#{})", t.who, t.at)
            });
            let asked = newest.map_or(String::new(), |n| {
                format!(" of the newest message ({id}#{})", n.at)
            });
            let check = if branch.is_empty() {
                "Carry on"
            } else {
                "Check `git status` first, then carry on"
            };
            let cause = match why {
                _ if last["outcome"] == "failed" && last["why"] == "context" => format!(
                    "The model's window refused your last turn{at}: the old conversation was too full to go on"
                ),
                _ => format!(
                    "Brigadier stopped your last turn mid-way{at} to renew its full context"
                ),
            };
            let cut = p
                .entries
                .iter()
                .rev()
                .take_while(|e| !matches!(e.from, "user" | "worker" | "peer"))
                .any(|e| e.from == "cut");
            let cut = if cut {
                " A step it stopped while starting is listed as stopped: redo it if still needed."
            } else {
                ""
            };
            format!(
                "{cause}; nobody refused anything.{cut} Any other that failed is listed as failed, the rest went through. {check} with the next step{asked}; don't redo what's done, nor what an older message asked. A step above that returned output gives its size and reference: take what you need from it, or for a file read only the lines you need, rather than running it again."
            )
        }
        "lost" | "picked" | "forked" if ahead => {
            "The user's command comes next, as its own message: say only that you're ready for it, and start nothing before it.".into()
        }
        "rebirth" | "lost" | "picked" | "forked" | "limited" if !pending.is_empty() => {
            super::FOLLOWS.into()
        }
        _ if last["outcome"] == "done" => {
            "Your last turn was done. Look at the live state above, then say only that you're ready for the next message.".into()
        }
        _ if last["began"] == true => {
            "The last turn stopped early. Check the files, carry on from where it stopped, and don't redo anything already done.".into()
        }
        _ => "The last message wasn't worked on yet. Do it now.".into(),
    }
}

/// Section 4: authoritative live ground truth & workboard, always placed last for recency.
/// Reserves full room for `## Next` (and any `## Stopped` notice) before trimming supporting detail.
#[allow(clippy::too_many_arguments)]
fn live(
    spec: &Spec,
    f: &Fold,
    p: &Past,
    why: &str,
    last: &serde_json::Value,
    pending: &str,
    ahead: bool,
    cap: usize,
) -> String {
    let mut body = state::section(spec, f, p);
    body += &note::workers(spec, f, p).0;
    body += &board::section(spec, f, p);
    body += &super::todo(f, p);
    let (work, others, branch) = state::work(spec, p, None);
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
    let step = if why.is_empty() {
        String::new()
    } else {
        format!(
            "{}\n",
            next_step(&spec.id, p, why, last, &branch, pending, ahead)
        )
    };
    tail_block += &format!("\n## Next\n{}{step}", state::next(spec, f, p));
    let body_cap = cap.saturating_sub(tail_block.len()).max(512);
    format!(
        "\n=== 4. LIVE STATE & WORKBOARD (AUTHORITATIVE — CURRENT TRUTH) ===\n{}{tail_block}",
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
#[allow(clippy::too_many_arguments)]
fn render(
    spec: &Spec,
    f: &Fold,
    p: &Past,
    all: &[TurnBlock],
    why: &str,
    last: &serde_json::Value,
    pending: &str,
    ahead: bool,
    caps: (usize, usize, usize, usize),
) -> String {
    let id = spec.id.as_str();
    let (rules_cap, bank_cap, hist_cap, live_cap) = caps;
    let mut out = format!(
        "[This conversation carries on session {id}: its context was renewed. Below are the user's words, the conversation so far with each step on one line and its output left out, then the state now. Any record whole: `brigadier read {id}#<n>`.]\n"
    );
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
    out += &live(spec, f, p, why, last, pending, ahead, live_cap);
    if !pending.is_empty() && !ahead {
        out += "\n\n=== CURRENT INPUT ===";
    }
    out
}

/// The full renewal packet for a fresh conversation, fitted to `room` estimated tokens.
#[allow(clippy::too_many_arguments)]
pub(super) fn packet(
    spec: &Spec,
    f: &Fold,
    p: &Past,
    why: &str,
    last: &serde_json::Value,
    pending: &str,
    ahead: bool,
    room: usize,
) -> String {
    let all = blocks(&spec.id, p);
    let mut caps = (RULES, FACT_BANK, HISTORY, LIVE);
    let mut out = render(spec, f, p, &all, why, last, pending, ahead, caps);
    // Fit to the destination model's token room: trim history -> fact bank -> rules -> live body.
    for _ in 0..10 {
        let used = super::estimate::tokens(&out);
        if used <= room || room == 0 {
            break;
        }
        let excess_chars = (used - room).saturating_mul(3).max(1_024);
        if caps.2 > 0 {
            caps.2 = caps.2.saturating_sub(excess_chars);
        } else if caps.1 > 0 {
            caps.1 = caps.1.saturating_sub(excess_chars);
        } else if caps.0 > 1_024 {
            caps.0 = caps.0.saturating_sub(excess_chars).max(1_024);
        } else if caps.3 > 1_536 {
            caps.3 = caps.3.saturating_sub(excess_chars).max(1_536);
        } else {
            break;
        }
        out = render(spec, f, p, &all, why, last, pending, ahead, caps);
    }
    out
}

/// Emergency post-compaction recovery block: never reads any CLI's compaction summary text.
pub(super) fn recovery(spec: &Spec, f: &Fold, p: &Past) -> String {
    let id = spec.id.as_str();
    let all = blocks(id, p);
    let (spilled, recent) = split_history(&all, RECOVERY_HISTORY);
    let mut out = format!(
        "[Brigadier, after this compaction: session {id}'s rules, fact bank, recent conversation skeleton and live state; `brigadier read {id} --note` shows all of it.]\n"
    );
    out += &rules(spec, p, RULES);
    out += &fact_bank(spec, p, spilled, FACT_BANK);
    out += "\n=== 3. RECENT CONVERSATION SKELETON ===\n";
    out += &recent;
    out += &live(spec, f, p, "", &serde_json::Value::Null, "", false, LIVE);
    out
}
