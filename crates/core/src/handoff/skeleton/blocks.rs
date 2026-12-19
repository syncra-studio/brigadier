//! Per-turn rendering and deterministic receipts for skeleton hand-off packets.

use super::super::Past;
use super::super::records::key;
use super::super::text::head;
use crate::Spec;
use crate::archive::Entry;

/// An archived turn's final reply and its earlier reasoning, a worker report's head, and the clip
/// ceiling for long archived messages, in characters.
const REPLY: usize = 2_000;
const REASONING: usize = 800;
const REPORT: usize = 1_200;
const LONG_FACT: usize = 5_000;
/// History's verbatim ceilings per message, (user or peer, assistant, worker report): lean, and on
/// a large window.
const VERBATIM: [(usize, usize, usize); 2] = [(8_000, 4_000, 3_000), (24_000, 12_000, 8_000)];
/// Picture endings a step's line may name: its receipt keeps the path whole.
const IMAGES: [&str; 9] = [
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".heic", ".tiff",
];

fn clean(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// An entry's words with each text it pasted after them, so a paste-only message isn't blank.
pub(super) fn words(dir: &std::path::Path, e: &Entry) -> String {
    crate::archive::words(dir, e, usize::MAX)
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

/// One-line deterministic receipt for a tool step: what it ran, the files it changed, and its
/// output's size or end with the reference that opens it whole; a step that didn't finish says how.
fn receipt(spec: &Spec, e: &Entry) -> String {
    let (id, cwd) = (spec.id.as_str(), spec.cwd.as_str());
    let first = rel(cwd, e.text.lines().next().unwrap_or(""));
    let files: Vec<&str> = e.files.iter().map(|f| rel(cwd, f)).collect();
    let changed = if files.is_empty() {
        String::new()
    } else {
        format!(" (changed {})", files.join(", "))
    };
    let out = match clean(&e.out) {
        o if o.is_empty() => o,
        o => format!(" -> {}", head(&o, 240)),
    };
    let status = match e.from {
        "error" => "failed",
        "cut" => "cut off by Brigadier",
        "stopped" => "stopped by the user",
        "led" => "stopped by your lead",
        _ if e.who.is_empty() => {
            return format!("- changed {}{out} [ref: {id}#{}]\n", files.join(", "), e.at);
        }
        _ => {
            let low = first.to_lowercase();
            let (what, seen) = match IMAGES.iter().any(|x| low.contains(x)) {
                true => (
                    head(first, 400),
                    " [an image: out of context now, re-read it to see it]",
                ),
                false => (head(first, 80), ""),
            };
            return format!(
                "- {} {what}{changed}{out}{seen} [ref: {id}#{}]\n",
                e.who, e.at
            );
        }
    };
    format!(
        "- {status}: {}{changed} [ref: {id}#{}]\n",
        head(first, 200),
        e.at
    )
}

/// A worker's report for the fact bank: how it ended, its checks, branch and merge, then its own
/// words, with the references that read it whole.
fn report(id: &str, e: &Entry) -> String {
    let (top, said) = e.text.split_once("Its words:").unwrap_or((&e.text, ""));
    let top: Vec<&str> = (top.lines())
        .filter(|l| !l.trim().is_empty() && !l.starts_with(' '))
        .collect();
    let said = clean(said);
    let words = match said.is_empty() {
        true => String::new(),
        false => format!(" | Its words: {}", head(&said, REPLY)),
    };
    let who = &e.who;
    format!(
        "Worker report: {}{words} [ref: {id}#{}; `brigadier read {who}`]",
        head(&top.join(" | "), REPORT),
        e.at
    )
}

/// A rendered history chunk tied to its turn number and its archived fact line.
pub(super) struct TurnBlock {
    pub(super) turn: usize,
    pub(super) text: String,
    pub(super) fact: Option<String>,
    /// Opened by the user's own message, not a worker's report or another session's.
    pub(super) user: bool,
}

/// One turn's facts as they come: what opened it, and the assistant's lines with how many of them
/// came before its last step.
#[derive(Default)]
struct Facts {
    opened: Option<String>,
    said: Vec<(String, String)>,
    cut: usize,
}

impl Facts {
    fn said(&mut self, e: &Entry) {
        let line = clean(&e.text);
        if !line.is_empty() && !self.said.iter().any(|(l, _)| *l == line) {
            self.said.push((line, e.at.clone()));
        }
    }

    /// The turn's fact line: what opened it, the reasoning before its last step, and its final
    /// reply (the last line before a step when none came after), each reply with its reference.
    fn line(self, id: &str, turn: usize) -> Option<String> {
        let (before, after) = self.said.split_at(self.cut.min(self.said.len()));
        let (thought, reply) = match (after.is_empty(), before.split_last()) {
            (true, Some((last, rest))) => (rest, std::slice::from_ref(last)),
            _ => (before, after),
        };
        let a = reply.last().map(|(_, at)| {
            let text: Vec<&str> = reply.iter().map(|(l, _)| l.as_str()).collect();
            let text = text.join(" | ");
            format!("A: {} [ref: {id}#{at}]", head(&text, REPLY))
        });
        let r = (!thought.is_empty()).then(|| {
            let shown: Vec<String> = (thought.iter().rev().take(4).rev())
                .map(|(l, _)| head(l, 200))
                .collect();
            format!("Reasoning: {}", head(&shown.join(" / "), REASONING))
        });
        let parts: Vec<String> = [self.opened, r, a].into_iter().flatten().collect();
        (!parts.is_empty()).then(|| format!("- [T{turn}] {}\n", parts.join(" | ")))
    }
}

/// Renders the conversation as per-turn blocks, capturing each turn's opening message (the user's,
/// another session's or a worker's report), the assistant's reasoning and final reply for depth-1
/// overflow. `big`: a large window, whose history keeps longer messages whole.
pub(super) fn blocks(spec: &Spec, p: &Past, big: bool) -> Vec<TurnBlock> {
    let id = spec.id.as_str();
    let (user_max, agent_max, worker_max) = VERBATIM[usize::from(big)];
    let starts = super::super::pointers::conversations(p);
    let stretch = |at: &str| {
        starts
            .iter()
            .filter(|s| key(&s.0) <= key(at))
            .count()
            .max(1)
    };
    let (mut out, mut turn, mut on, mut lane) = (vec![], 0, 0, "");
    let (mut cur, mut facts, mut user) = (String::new(), Facts::default(), false);
    let flush = |out: &mut Vec<TurnBlock>, turn, cur: &mut String, facts: Facts, user| {
        if !cur.is_empty() {
            let fact = facts.line(id, turn);
            let text = std::mem::take(cur);
            out.push(TurnBlock {
                turn,
                text,
                fact,
                user,
            });
        }
    };
    for e in p.entries.iter().filter(|e| e.from != "summary") {
        if matches!(e.from, "user" | "peer" | "worker") || turn == 0 {
            flush(&mut out, turn, &mut cur, std::mem::take(&mut facts), user);
            turn += 1;
            lane = "";
            user = e.from == "user";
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
        match e.from {
            "user" => facts.opened = Some(format!("Q: {}", clean(&clip(id, e, &text, LONG_FACT)))),
            "peer" => {
                let body = peer_body(&e.who, &text);
                facts.opened = Some(format!("Q: {}", clean(&clip(id, e, &body, LONG_FACT))));
            }
            "worker" => facts.opened = Some(report(id, e)),
            // A step splits the turn's lines: those before it are reasoning, not its reply.
            "agent" => facts.said(e),
            _ => facts.cut = facts.said.len(),
        }
        cur += &match e.from {
            "user" | "peer" => format!("{}\n", clip(id, e, &text, user_max)),
            "agent" => format!("{}\n", clip(id, e, &text, agent_max)),
            "worker" => format!(
                "{} [ref: `brigadier read {}`]\n",
                clip(id, e, &text, worker_max),
                e.who
            ),
            _ => receipt(spec, e),
        };
    }
    flush(&mut out, turn, &mut cur, facts, user);
    out
}
