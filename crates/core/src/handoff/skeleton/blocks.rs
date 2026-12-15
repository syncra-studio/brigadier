//! Per-turn rendering and deterministic receipts for skeleton hand-off packets.

use super::super::Past;
use super::super::records::key;
use super::super::state::short;
use super::super::text::head;
use crate::Spec;
use crate::archive::Entry;

/// Short final-reply threshold for archived turns, and clip ceiling for long archived messages.
const SHORT_FACT: usize = 300;
const LONG_FACT: usize = 5_000;

/// An entry's words with each text it pasted after them, read from the session's sent files, so a
/// paste-only message isn't blank.
pub(super) fn words(dir: &std::path::Path, e: &Entry) -> String {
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
pub(super) fn clip(id: &str, e: &Entry, s: &str, max: usize) -> String {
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

fn rel<'a>(cwd: &str, path: &'a str) -> &'a str {
    path.strip_prefix(cwd)
        .and_then(|r| r.strip_prefix('/'))
        .unwrap_or(path)
}

/// Strips Brigadier's `[From session …]` wrapper from a peer message for compact archiving.
fn peer_body(who: &str, text: &str) -> String {
    let body = text
        .starts_with(crate::agent::PEER_HEAD)
        .then(|| text.split_once("]\n\n").or_else(|| text.split_once("]\n")))
        .flatten()
        .map_or(text.trim(), |(_, rest)| rest.trim());
    if who.is_empty() {
        body.into()
    } else {
        format!("[from {who}] {body}")
    }
}

/// One-line deterministic receipt for a tool step or worker result (no raw tool output).
fn receipt(spec: &Spec, e: &Entry) -> String {
    let (id, cwd) = (spec.id.as_str(), spec.cwd.as_str());
    let first = rel(cwd, e.text.lines().next().unwrap_or(""));
    let files: Vec<&str> = e.files.iter().map(|f| rel(cwd, f)).collect();
    let changed = if files.is_empty() {
        String::new()
    } else {
        format!(" (changed {})", files.join(", "))
    };
    match e.from {
        "error" => format!("- failed: {} [ref: {id}#{}]\n", head(first, 80), e.at),
        "worker" => {
            let keep = |l: &&str| {
                ["Worker ", "Checks:", "Merged into ", "Not checked:"]
                    .iter()
                    .any(|p| l.starts_with(p))
            };
            let s: String = e
                .text
                .lines()
                .filter(keep)
                .take(3)
                .map(|l| short(l, 160))
                .collect::<Vec<_>>()
                .join(" | ");
            let s = if s.is_empty() { short(first, 120) } else { s };
            format!(
                "- Worker {} reported: {} [ref: brigadier read {}]\n",
                e.who, s, e.who
            )
        }
        _ if e.who.is_empty() => format!("- changed {} [ref: {id}#{}]\n", files.join(", "), e.at),
        _ => format!(
            "- {} {}{changed} [ref: {id}#{}]\n",
            e.who,
            head(first, 80),
            e.at
        ),
    }
}

/// A rendered history chunk tied to its turn number and its archived fact line.
pub(super) struct TurnBlock {
    pub(super) turn: usize,
    pub(super) text: String,
    pub(super) fact: Option<String>,
}

/// Renders the conversation as per-turn blocks, capturing each turn's user/peer message and
/// post-tool reply (discarding pre-tool narration) for depth-1 overflow.
pub(super) fn blocks(spec: &Spec, p: &Past) -> Vec<TurnBlock> {
    let id = spec.id.as_str();
    let starts = super::super::pointers::conversations(p);
    let stretch = |at: &str| {
        starts
            .iter()
            .filter(|s| key(&s.0) <= key(at))
            .count()
            .max(1)
    };
    let (mut out, mut turn, mut on, mut lane, mut starter) = (vec![], 0, 0, "", "");
    let (mut cur, mut u_short) = (String::new(), None::<String>);
    let (mut a_after, mut a_prev) = (Vec::<String>::new(), Vec::<String>::new());
    let clean = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    let flush = |out: &mut Vec<TurnBlock>,
                 turn: usize,
                 starter: &str,
                 cur: &mut String,
                 u_short: &mut Option<String>,
                 a_after: &mut Vec<String>,
                 a_prev: &mut Vec<String>| {
        if cur.is_empty() {
            return;
        }
        let (after, prev) = (std::mem::take(a_after), std::mem::take(a_prev));
        let chosen = if after.is_empty() { prev } else { after };
        let a = (starter != "worker" && !chosen.is_empty())
            .then(|| head(&chosen.join(" | "), SHORT_FACT * 2));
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
    for e in p.entries.iter().filter(|e| e.from != "summary") {
        if matches!(e.from, "user" | "peer" | "worker") || turn == 0 {
            flush(
                &mut out,
                turn,
                starter,
                &mut cur,
                &mut u_short,
                &mut a_after,
                &mut a_prev,
            );
            turn += 1;
            lane = "";
            starter = e.from;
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
        if e.from == "user" {
            u_short = Some(clean(&clip(id, e, &text, LONG_FACT)));
        } else if e.from == "peer" {
            u_short = Some(clean(&clip(id, e, &peer_body(&e.who, &text), LONG_FACT)));
        } else if e.from == "tool" && !a_after.is_empty() {
            // A tool call supersedes earlier commentary ("I'll read X…"); keep as fallback only.
            a_prev = std::mem::take(&mut a_after);
        } else if e.from == "agent" {
            let line = clean(&e.text);
            if !line.is_empty() && !a_after.contains(&line) {
                a_after.push(line);
            }
        }
        cur += &match e.from {
            "user" | "peer" => format!("{}\n", clip(id, e, &text, 8_000)),
            "agent" => format!("{}\n", clip(id, e, &text, 4_000)),
            _ => receipt(spec, e),
        };
    }
    flush(
        &mut out,
        turn,
        starter,
        &mut cur,
        &mut u_short,
        &mut a_after,
        &mut a_prev,
    );
    out
}
