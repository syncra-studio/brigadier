//! Per-turn rendering and deterministic receipts for skeleton hand-off packets.

use super::super::Past;
use super::super::records::{ANSWERED, failure, key};
use super::super::text::{head, tail};
use super::fact::{Fact, FactOpen, Facts, LONG_FACT, report};
use crate::Spec;
use crate::archive::Entry;

/// The most files a turn's fact line, or a run of collapsed steps, names.
const NAMES: usize = 8;
/// The newest steps whose output's end is shown.
const ENDS: usize = 3;
/// History's verbatim ceilings per message: user or peer, assistant, worker report.
const VERBATIM: (usize, usize, usize) = (8_000, 4_000, 3_000);
/// Picture endings a step's line may name: its receipt keeps the path whole.
const IMAGES: [&str; 9] = [
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".heic", ".tiff",
];

pub(super) fn clean(s: &str) -> String {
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

/// The files these steps read or changed, the newest `NAMES` of them not already named in `seen`,
/// or nothing.
pub(super) fn names(cwd: &str, steps: &[&Entry], seen: &str) -> String {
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
            if !seen.is_empty() && seen.contains(f) {
                continue;
            }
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

/// Strips Brigadier's `[From session …]` wrapper and wake instruction from a peer message.
pub(super) fn peer_body(who: &str, text: &str) -> String {
    let body = text
        .starts_with(crate::agent::PEER_HEAD)
        .then(|| text.split_once("]\n\n").or_else(|| text.split_once("]\n")))
        .flatten()
        .map_or(text.trim(), |(_, rest)| rest.trim());
    let body = body.split(crate::fold::WAKE).next().unwrap_or(body).trim();
    if who.is_empty() {
        body.into()
    } else {
        format!("[from {who}] {body}")
    }
}

/// Compact output summary for a skeleton receipt: drops the redundant `whole output: brigadier
/// read ...` pointer (since `[ref: ...]` is already at the end of the line) and truncated tails.
/// `ends`: with the output's end.
fn brief_out(out: &str, ends: bool) -> String {
    let o = clean(out);
    if o.is_empty() {
        return o;
    }
    if o.starts_with(ANSWERED) {
        return format!(" {o}");
    }
    if let Some((size, _)) = o.split_once("; whole output:") {
        let size = size.strip_prefix("returned ").unwrap_or(size).trim();
        // An end that is one long word is a file's bytes, not words.
        let end = o.split_once("it ends: ").map(|(_, end)| end);
        return match end.filter(|e| ends && e.contains(' ')) {
            Some(end) => format!(
                " ({size}; it ends: …{})",
                tail(end.trim_start_matches('…'), 160)
            ),
            None => format!(" ({size})"),
        };
    }
    format!(" -> {}", head(&o, if ends { 200 } else { 160 }))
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
        || e.out.starts_with(ANSWERED)
}

/// Flushes a contiguous run of tool entries, collapsing runs of 3+ older routine read/shell steps
/// into one line while preserving edits, changing commands, subagents' answers, failures, images,
/// key commands, and the newest 3 steps.
/// The last `ENDS` steps since the newest message that set a task show their output's end.
fn flush_tools(spec: &Spec, p: &Past, cur: &mut String, buf: &mut Vec<(usize, &Entry)>) {
    if buf.is_empty() {
        return;
    }
    let tail_from = buf.len().saturating_sub(3);
    let task = (p.entries.iter())
        .rposition(|e| e.from == "peer" || e.from == "user" && e.who.is_empty())
        .unwrap_or(0);
    let steps = (p.entries.iter().enumerate().skip(task).rev()).filter(|(_, e)| e.from == "tool");
    let last = steps.take(ENDS).last().map_or(usize::MAX, |(i, _)| i);
    let mut skipped: Vec<&Entry> = vec![];
    let emit_skipped = |cur: &mut String, skipped: &mut Vec<&Entry>| {
        if skipped.len() >= 3 {
            let (first, last) = (&skipped[0].at, &skipped[skipped.len() - 1].at);
            let files = match names(&spec.cwd, skipped, "") {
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
                *cur += &receipt(spec, e, false);
            }
        }
        skipped.clear();
    };
    for (i, &(orig, e)) in buf.iter().enumerate() {
        let outcome = p.outcomes.get(&orig).map(|(h, _)| *h);
        let next_err = buf
            .get(i + 1)
            .is_some_and(|(_, n)| matches!(n.from, "error" | "cut" | "stopped" | "led"));
        if i >= tail_from || next_err || p.changed.contains(&orig) || keep_step(e, outcome) {
            emit_skipped(cur, &mut skipped);
            let mut line = receipt(spec, e, orig >= last);
            // A step that failed beside others: the line above isn't its own.
            if let Some(&step) = p.failed.get(&orig).filter(|_| e.from == "error")
                && i.checked_sub(1).is_none_or(|i| buf[i].0 != step)
            {
                let ran = head(p.entries[step].text.lines().next().unwrap_or(""), 80);
                line = line.replacen("failed: ", &format!("failed: `{ran}`: "), 1);
            }
            *cur += &line;
        } else {
            skipped.push(e);
        }
    }
    emit_skipped(cur, &mut skipped);
    buf.clear();
}

/// One-line deterministic receipt for a tool step: what it ran, the files it changed, and its
/// compact output size with one reference that opens it whole; a step that didn't finish says how.
fn receipt(spec: &Spec, e: &Entry, ends: bool) -> String {
    let (id, cwd) = (spec.id.as_str(), spec.cwd.as_str());
    let first = rel(cwd, e.text.lines().next().unwrap_or(""));
    let files: Vec<&str> = e.files.iter().map(|f| rel(cwd, f)).collect();
    let changed = if files.is_empty() {
        String::new()
    } else {
        format!(" (changed {})", files.join(", "))
    };
    let out = brief_out(&e.out, ends);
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
    let first = match e.from {
        "error" => failure(&e.text),
        _ => head(first, 200),
    };
    format!("- {status}: {first}{changed} [ref: {id}#{}]\n", e.at)
}

/// A rendered history chunk tied to its turn number and its archived fact line.
pub(super) struct TurnBlock {
    pub(super) turn: usize,
    pub(super) text: String,
    pub(super) fact: Option<Fact>,
    /// Opened by the user's own message, not a worker's report or another session's.
    pub(super) user: bool,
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
            let fact = facts.finish(&spec.cwd, turn);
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
    let opens = |e: &Entry| matches!(e.from, "user" | "peer" | "worker");
    let newest = entries.iter().rposition(|(_, e)| opens(e)).unwrap_or(0);
    for (idx, &(orig, e)) in entries.iter().enumerate() {
        if opens(e) || turn == 0 {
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
            }
            "peer" => {
                let body = peer_body(&e.who, &text);
                facts.opened = Some(FactOpen::Prompt {
                    text: clean(&clip(id, e, &body, LONG_FACT)),
                    user: false,
                    at: e.at.clone(),
                });
            }
            "worker" => facts.opened = Some(report(e)),
            // A step splits the turn's lines: those before it are reasoning, not its reply.
            "agent" => facts.said(e),
            _ => facts.step(e),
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
                    // The footer's older words, then today's.
                    let core = text.split("\nJudge it yourself").next().unwrap_or(&text);
                    let core = core
                        .split("\nAnswer: `brigadier send ")
                        .next()
                        .unwrap_or(core);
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
