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
/// The most files a turn's fact line, or a run of collapsed steps, names.
const NAMES: usize = 8;
/// History's verbatim ceilings per message: user or peer, assistant, worker report.
const VERBATIM: (usize, usize, usize) = (8_000, 4_000, 3_000);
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

/// The files these steps read or changed, the newest `NAMES` of them, or nothing.
fn names(cwd: &str, steps: &[&Entry]) -> String {
    let path = |line: &str| {
        let named = rel(cwd, line);
        let ext = named.rsplit_once('.').map_or("", |(_, e)| e);
        line.contains('/')
            && (1..=5).contains(&ext.len())
            && (named.chars()).all(|c| c.is_alphanumeric() || "/._-+@~".contains(c))
    };
    let mut all: Vec<&str> = vec![];
    for e in steps {
        let read = e.text.lines().next().filter(|l| path(l));
        for f in read.into_iter().chain(e.files.iter().map(String::as_str)) {
            let f = rel(cwd, f);
            all.retain(|x| *x != f);
            all.push(f);
        }
    }
    let older = all.len().saturating_sub(NAMES);
    let more = match older {
        0 => String::new(),
        n => format!(" (+{n} earlier)"),
    };
    match all.is_empty() {
        true => String::new(),
        false => format!("Files: {}{more}", all[older..].join(", ")),
    }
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

/// Compact output summary for a skeleton receipt: drops the redundant `whole output: brigadier
/// read ...` pointer (since `[ref: ...]` is already at the end of the line) and truncated tails.
fn brief_out(out: &str) -> String {
    let o = clean(out);
    if o.is_empty() {
        return o;
    }
    if let Some((size, _)) = o.split_once("; whole output:") {
        let size = size.strip_prefix("returned ").unwrap_or(size).trim();
        return format!(" ({size})");
    }
    format!(" -> {}", head(&o, 160))
}

/// Whether a tool step should stay explicit rather than collapsing into a read/shell summary.
fn keep_step(e: &Entry, outcome: Option<&str>) -> bool {
    if e.from != "tool" || !e.files.is_empty() || outcome.is_some_and(|h| h != "done") {
        return true;
    }
    let first = e.text.lines().next().unwrap_or("");
    let low = first.to_lowercase();
    IMAGES.iter().any(|x| low.contains(x))
        || first.contains("brigadier check")
        || first.contains("brigadier start")
        || first.contains("brigadier send")
}

/// Flushes a contiguous run of tool entries, collapsing runs of 3+ older routine read/shell steps
/// into one line while preserving edits, failures, images, key commands, and the newest 4 steps.
fn flush_tools(spec: &Spec, p: &Past, cur: &mut String, buf: &mut Vec<(usize, &Entry)>) {
    if buf.is_empty() {
        return;
    }
    let tail_from = buf.len().saturating_sub(4);
    let mut skipped: Vec<&Entry> = vec![];
    let emit_skipped = |cur: &mut String, skipped: &mut Vec<&Entry>| {
        if skipped.len() >= 3 {
            let (first, last) = (&skipped[0].at, &skipped[skipped.len() - 1].at);
            let files = match names(&spec.cwd, skipped) {
                n if n.is_empty() => n,
                n => format!(" {n};"),
            };
            *cur += &format!(
                "- (... {} earlier read/shell steps;{files} full: `brigadier read {}#{first} --to {last}`)\n",
                skipped.len(),
                spec.id
            );
        } else {
            for e in skipped.iter() {
                *cur += &receipt(spec, e);
            }
        }
        skipped.clear();
    };
    for (i, &(orig, e)) in buf.iter().enumerate() {
        let outcome = p.outcomes.get(&orig).map(|(h, _)| *h);
        let next_err = buf
            .get(i + 1)
            .is_some_and(|(_, n)| matches!(n.from, "error" | "cut" | "stopped" | "led"));
        if i >= tail_from || next_err || keep_step(e, outcome) {
            emit_skipped(cur, &mut skipped);
            *cur += &receipt(spec, e);
        } else {
            skipped.push(e);
        }
    }
    emit_skipped(cur, &mut skipped);
    buf.clear();
}

/// One-line deterministic receipt for a tool step: what it ran, the files it changed, and its
/// compact output size with one reference that opens it whole; a step that didn't finish says how.
fn receipt(spec: &Spec, e: &Entry) -> String {
    let (id, cwd) = (spec.id.as_str(), spec.cwd.as_str());
    let first = rel(cwd, e.text.lines().next().unwrap_or(""));
    let files: Vec<&str> = e.files.iter().map(|f| rel(cwd, f)).collect();
    let changed = if files.is_empty() {
        String::new()
    } else {
        format!(" (changed {})", files.join(", "))
    };
    let out = brief_out(&e.out);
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
                // A shell edit's file, then what it ran.
                false => match e.text.split_once('\n') {
                    Some((file, ran)) if !file.contains(' ') => (
                        format!("{}: {}", head(first, 80), head(&clean(ran), 80)),
                        "",
                    ),
                    _ => (head(first, 80), ""),
                },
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
struct Facts<'a> {
    opened: Option<String>,
    said: Vec<(String, String)>,
    cut: usize,
    steps: Vec<&'a Entry>,
}

impl Facts<'_> {
    fn said(&mut self, e: &Entry) {
        let line = clean(&e.text);
        if !line.is_empty() && !self.said.iter().any(|(l, _)| *l == line) {
            self.said.push((line, e.at.clone()));
        }
    }

    /// The turn's fact line: what opened it, the reasoning before its last step, and its final
    /// reply (the last line before a step when none came after), each reply with its reference, then
    /// the files its steps read or changed.
    fn line(self, id: &str, cwd: &str, turn: usize) -> Option<String> {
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
        let files = Some(names(cwd, &self.steps)).filter(|n| !n.is_empty());
        let parts: Vec<String> = [self.opened, r, a, files].into_iter().flatten().collect();
        (!parts.is_empty()).then(|| format!("- [T{turn}] {}\n", parts.join(" | ")))
    }
}

/// Renders the conversation as per-turn blocks, capturing each turn's opening message (the user's,
/// another session's or a worker's report), the assistant's reasoning and final reply for depth-1
/// overflow.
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
    let (mut out, mut turn, mut on, mut lane) = (vec![], 0, 0, "");
    let (mut cur, mut facts, mut user) = (String::new(), Facts::default(), false);
    let mut tools: Vec<(usize, &Entry)> = vec![];
    let flush = |out: &mut Vec<TurnBlock>, turn, cur: &mut String, facts: Facts, user| {
        if !cur.is_empty() {
            let fact = facts.line(id, &spec.cwd, turn);
            let text = std::mem::take(cur);
            out.push(TurnBlock {
                turn,
                text,
                fact,
                user,
            });
        }
    };
    let entries: Vec<(usize, &Entry)> = p
        .entries
        .iter()
        .enumerate()
        .filter(|(_, e)| e.from != "summary")
        .collect();
    let last_idx = entries.len().saturating_sub(1);
    for (idx, &(orig, e)) in entries.iter().enumerate() {
        if matches!(e.from, "user" | "peer" | "worker") || turn == 0 {
            flush_tools(spec, p, &mut cur, &mut tools);
            flush(&mut out, turn, &mut cur, std::mem::take(&mut facts), user);
            turn += 1;
            lane = "";
            user = e.from == "user";
        }
        let k = stretch(&e.at);
        if k != on {
            flush_tools(spec, p, &mut cur, &mut tools);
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
        if now != "Tools" {
            flush_tools(spec, p, &mut cur, &mut tools);
        }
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
            _ => {
                facts.cut = facts.said.len();
                facts.steps.push(e);
            }
        }
        match e.from {
            "user" | "peer" => cur += &format!("{}\n", clip(id, e, &text, user_max)),
            "agent" => cur += &format!("{}\n", clip(id, e, &text, agent_max)),
            "worker" => {
                // Older worker permission-ask boilerplate crowds out real turns: keep only the ask.
                let tag = format!("({}) asks for permission (", e.who);
                let ask = idx < last_idx
                    && text
                        .lines()
                        .any(|l| l.starts_with("Worker ") && l.contains(&tag) && l.ends_with("):"));
                let body = if ask {
                    let core = text.split("\nJudge it yourself").next().unwrap_or(&text);
                    clip(id, e, core, 400)
                } else {
                    clip(id, e, &text, worker_max)
                };
                cur += &format!("{body} [ref: `brigadier read {}`]\n", e.who);
            }
            _ => tools.push((orig, e)),
        };
    }
    flush_tools(spec, p, &mut cur, &mut tools);
    flush(&mut out, turn, &mut cur, facts, user);
    out
}
