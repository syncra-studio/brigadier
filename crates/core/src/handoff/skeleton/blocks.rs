//! Per-turn verbatim talk rendering for skeleton hand-off packets (no routine `[Tools]` logs;
//! all tool calls and outputs remain saved and searchable via `brigadier search` / `read`).

use super::super::Past;
use super::super::records::key;
use super::super::text::{snap_head, snap_tail};
use super::fact::{Fact, FactOpen, Facts, LONG_FACT, report};
use crate::Spec;
use crate::archive::Entry;

/// History's verbatim ceilings per message: user or peer, assistant, worker report.
const VERBATIM: (usize, usize, usize) = (8_000, 4_000, 3_000);

pub(super) fn clean(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// An entry's words with each text it pasted after them, so a paste-only message isn't blank.
pub(in crate::handoff) fn words(dir: &std::path::Path, e: &Entry) -> String {
    crate::archive::words(dir, e, usize::MAX)
}

/// `s` whole up to `max` characters, else its word/run-snapped start and end around a pointer.
pub(super) fn clip(id: &str, e: &Entry, s: &str, max: usize) -> String {
    let s = s.trim_end();
    let n = s.chars().count();
    if n <= max {
        return s.into();
    }
    let (a, b) = (max / 2, max / 4);
    let start = snap_head(s, a);
    let end = snap_tail(s, b);
    let cut = n.saturating_sub(start.chars().count() + end.chars().count());
    let at = &e.at;
    format!("{start}\n...[truncated {cut} chars; full: brigadier read {id}#{at}]...\n{end}")
}

/// Strips Brigadier's `[From session …]` wrapper and wake instruction from a peer message.
pub(crate) fn peer_body(who: &str, text: &str) -> String {
    let body = text
        .starts_with(crate::agent::PEER_HEAD)
        .then(|| text.split_once("]\n\n").or_else(|| text.split_once("]\n")))
        .flatten()
        .map_or(text.trim(), |(_, rest)| rest.trim());
    let body = body.replace(crate::fold::WAKE, "");
    let body = body.trim();
    if who.is_empty() {
        body.into()
    } else {
        format!("[from {who}] {body}")
    }
}

/// Removes verbatim `brief` and Brigadier's own worker-start footer from a peer message body,
/// returning whatever extra words the lead wrote (empty if nothing besides the brief and footer).
pub(super) fn after_brief(who: &str, raw: &str, brief: &str) -> String {
    let body = peer_body(who, raw);
    let prefix = format!("[from {who}] ");
    let inner = if !who.is_empty() {
        body.strip_prefix(&prefix).unwrap_or(&body)
    } else {
        body.as_str()
    };
    let rest = inner.replace(brief, "");
    let cleaned = super::fact::strip_worker_boilerplate(&rest);
    let kept: Vec<&str> = cleaned
        .lines()
        .filter(|l| !l.trim().starts_with("You're a worker for "))
        .collect();
    let trimmed = kept
        .join("\n")
        .trim_matches(|c: char| c.is_whitespace() || c == '-')
        .trim()
        .to_string();
    if trimmed.is_empty() {
        String::new()
    } else if who.is_empty() {
        trimmed
    } else {
        format!("[from {who}] {trimmed}")
    }
}

/// A rendered history chunk tied to its turn number and its archived fact line.
pub(super) struct TurnBlock {
    pub(super) turn: usize,
    pub(super) text: String,
    pub(super) fact: Option<Fact>,
    /// Opened by the user's own message, not a worker's report or another session's.
    pub(super) user: bool,
    /// Frame refs (`e.at`) whose full text stands unclipped inside `text`.
    pub(super) whole_ats: Vec<String>,
}

/// Renders the conversation as per-turn talk blocks (`User`, `Session`, `Assistant`, `Worker`),
/// leaving routine tool steps out while still marking step boundaries for pre-step reasoning vs
/// final reply extraction in archived facts.
pub(super) fn blocks(spec: &Spec, p: &Past) -> Vec<TurnBlock> {
    let id = spec.id.as_str();
    let (user_max, agent_max, worker_max) = VERBATIM;
    let starts = super::super::pointers::conversations(p);
    let stretch = |at: &str| {
        starts
            .iter()
            .filter(|s| key(&s.0) <= key(at))
            .count()
            .max(1)
    };
    let (mut out, mut turn, mut on) = (vec![], 0, 0);
    let (mut cur, mut facts, mut user, mut whole_ats) =
        (String::new(), Facts::default(), false, Vec::new());
    let flush = |out: &mut Vec<TurnBlock>,
                 turn,
                 cur: &mut String,
                 facts: Facts,
                 user,
                 whole_ats: &mut Vec<String>| {
        if !cur.is_empty() {
            let fact = facts.finish(turn);
            let text = std::mem::take(cur);
            out.push(TurnBlock {
                turn,
                text,
                fact,
                user,
                whole_ats: std::mem::take(whole_ats),
            });
        }
    };
    let entries: Vec<&Entry> = p.entries.iter().filter(|e| e.from != "summary").collect();
    let last_idx = entries.len().saturating_sub(1);
    let opens = |e: &Entry| matches!(e.from, "user" | "peer" | "worker");
    let newest = entries.iter().rposition(|e| opens(e)).unwrap_or(0);
    for (idx, e) in entries.iter().enumerate() {
        if opens(e) || turn == 0 {
            flush(
                &mut out,
                turn,
                &mut cur,
                std::mem::take(&mut facts),
                user,
                &mut whole_ats,
            );
            turn += 1;
            user = e.from == "user";
        }
        // Routine tool steps stay out of history; only record the boundary so Facts splits
        // pre-tool reasoning from the final closing reply.
        if !matches!(e.from, "user" | "peer" | "agent" | "worker") {
            facts.step();
            continue;
        }
        // Drop silent NO_REPLY turns completely from verbatim history and archived facts.
        if e.from == "agent" && crate::fold::no_words(&e.text) {
            continue;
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
            _ => "Worker",
        };
        cur += &format!("[Turn {turn} | {now}]\n");
        let text = match e.from {
            "user" | "peer" => words(&spec.dir, e),
            _ => e.text.clone(),
        };
        // How to end a turn that a later one followed is spent.
        let text = match e.from {
            "peer" | "worker" if idx < newest => {
                text.replace(crate::fold::WAKE, "").trim_end().into()
            }
            _ => text,
        };
        match e.from {
            "user" => {
                facts.opened = Some(FactOpen::Prompt {
                    text: clean(&clip(id, e, &text, LONG_FACT)),
                    user: true,
                    at: e.at.clone(),
                });
                if text.trim_end().chars().count() <= user_max {
                    whole_ats.push(e.at.clone());
                }
                cur += &format!("{}\n", clip(id, e, &text, user_max));
            }
            "peer" => {
                let body = peer_body(&e.who, &text);
                facts.opened = Some(FactOpen::Prompt {
                    text: clean(&clip(id, e, &body, LONG_FACT)),
                    user: false,
                    at: e.at.clone(),
                });
                if text.trim_end().chars().count() <= user_max {
                    whole_ats.push(e.at.clone());
                }
                cur += &format!("{}\n", clip(id, e, &text, user_max));
            }
            "agent" => {
                facts.said(e);
                if text.trim_end().chars().count() <= agent_max {
                    whole_ats.push(e.at.clone());
                }
                cur += &format!("{}\n", clip(id, e, &text, agent_max));
            }
            _ => {
                facts.opened = Some(report(e));
                // Strip routine Brigadier boilerplate on finished workers (keeping failed/missing
                // checks, unmerged branches, caveats, and all of `Its words:`) plus conflict noise.
                let wtext = super::fact::strip_worker_boilerplate(&text);
                // Older worker permission-ask boilerplate crowds out real turns: keep only the ask.
                let tag = format!("({}) asks for permission (", e.who);
                let ask = idx < last_idx
                    && wtext
                        .lines()
                        .any(|l| l.starts_with("Worker ") && l.contains(&tag) && l.ends_with("):"));
                let body = if ask {
                    let core = wtext.split("\nJudge it yourself").next().unwrap_or(&wtext);
                    let core = core
                        .split("\nAnswer: `brigadier send ")
                        .next()
                        .unwrap_or(core);
                    clip(id, e, core, 400)
                } else {
                    if wtext.trim_end().chars().count() <= worker_max {
                        whole_ats.push(e.at.clone());
                    }
                    clip(id, e, &wtext, worker_max)
                };
                cur += &format!("{body} [ref: `brigadier read {}`]\n", e.who);
            }
        }
    }
    flush(&mut out, turn, &mut cur, facts, user, &mut whole_ats);
    out
}
