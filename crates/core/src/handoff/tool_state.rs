//! Plain-state unresolved tool facts for `## Next`: routine tool logs stay out of the hand-off
//! (they remain saved and searchable via `brigadier search`), while only facts needed to continue
//! appear here as plain state: a step still running or cut off half-way, an unsolved failure, the
//! last check result not yet reported, and (in an unfinished turn) already-completed side effects
//! or subagent answers so the next agent never repeats them.

use super::Past;
use super::records::{ANSWERED, failure};
use super::text::head;
use crate::Spec;
use crate::archive::Entry;
use serde_json::Value;

const IMAGES: [&str; 9] = [
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".heic", ".tiff",
];

fn clean_line(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn rel<'a>(cwd: &str, path: &'a str) -> &'a str {
    path.strip_prefix(cwd)
        .and_then(|r| r.strip_prefix('/'))
        .unwrap_or(path)
}

fn cmd_label(cwd: &str, e: &Entry) -> String {
    let first = rel(cwd, e.text.lines().next().unwrap_or(""));
    match e.text.split_once('\n') {
        Some((_, ran)) if !first.contains(' ') && !ran.trim().is_empty() => {
            format!("{}: {}", head(first, 80), head(&clean_line(ran), 100))
        }
        _ => head(&clean_line(first), 140),
    }
}

/// Plain-state unresolved tool facts since the newest user/peer/worker message, or empty if none.
pub(super) fn unresolved(spec: &Spec, p: &Past, why: &str, last: &Value) -> String {
    let id = spec.id.as_str();
    let cwd = spec.cwd.as_str();
    let since = p
        .entries
        .iter()
        .rposition(|e| matches!(e.from, "user" | "peer" | "worker"))
        .map_or(0, |i| i + 1);
    let last_agent = (since..p.entries.len())
        .rev()
        .find(|&i| p.entries[i].from == "agent" && !p.entries[i].text.trim().is_empty());
    let unfinished = matches!(why, "cut" | "switched" | "limited")
        || last["outcome"] != "done"
        || p.turns.last().is_some_and(|t| t.end.is_empty());

    let mut lines: Vec<String> = Vec::new();
    let mut covered_cut = std::collections::HashSet::new();

    // 1. Steps still running or cut/stopped half-way in the latest turn.
    for (i, e) in p.entries.iter().enumerate().skip(since) {
        if e.from == "tool" && !e.who.is_empty() {
            match p.outcomes.get(&i) {
                None => {
                    let label = cmd_label(cwd, e);
                    lines.push(format!(
                        "- Still running or cut off before finishing: {} `{label}` [ref: {id}#{}] — check whether it took effect before repeating.\n",
                        e.who, e.at
                    ));
                }
                Some((how @ ("cut" | "stopped" | "led"), done_at)) => {
                    covered_cut.insert(done_at.as_str());
                    let label = cmd_label(cwd, e);
                    let desc = match *how {
                        "cut" => "cut off by Brigadier",
                        "stopped" => "stopped by the user",
                        _ => "stopped by your lead",
                    };
                    lines.push(format!(
                        "- Step {desc} mid-way: {} `{label}` [ref: {id}#{done_at}] — check whether it took effect before redoing.\n",
                        e.who
                    ));
                }
                _ => {}
            }
        } else if matches!(e.from, "cut" | "stopped" | "led")
            && !covered_cut.contains(e.at.as_str())
        {
            let desc = match e.from {
                "cut" => "cut off by Brigadier",
                "stopped" => "stopped by the user",
                _ => "stopped by your lead",
            };
            let label = head(&clean_line(&e.text), 140);
            lines.push(format!(
                "- Step {desc} mid-way: `{label}` [ref: {id}#{}].\n",
                e.at
            ));
        }
    }

    // 2. Unsolved failures in the latest turn (not superseded by a later passing run or closing reply).
    let mut last_check_idx: Option<usize> = None;
    for (i, e) in p.entries.iter().enumerate().skip(since) {
        if e.from == "tool"
            && (!brigadier_frames::commands::checks(&e.text).is_empty()
                || crate::fold::runs::tests_or_builds(&e.text))
        {
            last_check_idx = Some(i);
        }
    }
    let mut shown_fail_step = std::collections::HashSet::new();
    for (i, e) in p.entries.iter().enumerate().skip(since) {
        if e.from != "error" {
            continue;
        }
        if !unfinished && last_agent.is_some_and(|a| a > i) {
            continue;
        }
        let step_idx = p.failed.get(&i).copied();
        let step = step_idx.and_then(|s| p.entries.get(s));
        let cmd = step.map(|s| cmd_label(cwd, s)).unwrap_or_default();
        // A later successful run of the exact same command solves the earlier failure.
        let solved = !cmd.is_empty()
            && p.entries.iter().enumerate().skip(i + 1).any(|(j, next)| {
                next.from == "tool"
                    && p.outcomes.get(&j).is_some_and(|(h, _)| *h == "done")
                    && cmd_label(cwd, next) == cmd
            });
        if solved {
            continue;
        }
        if let Some(s) = step_idx {
            shown_fail_step.insert(s);
        }
        let why_err = failure(&e.text);
        if cmd.is_empty() {
            lines.push(format!(
                "- Unsolved failure: {why_err} [ref: {id}#{}]\n",
                e.at
            ));
        } else {
            lines.push(format!(
                "- Unsolved failure (`{cmd}`): {why_err} [ref: {id}#{}]\n",
                e.at
            ));
        }
    }

    // 3. Last check result not yet reported in a completed reply.
    if let Some(ci) = last_check_idx
        && (unfinished || last_agent.is_none_or(|a| ci > a))
        && !shown_fail_step.contains(&ci)
    {
        let e = &p.entries[ci];
        let chk = brigadier_frames::commands::checks(&e.text).join("; ");
        let cmd = if chk.is_empty() {
            cmd_label(cwd, e)
        } else {
            head(&chk, 160)
        };
        let (verdict, ref_at) = match p.outcomes.get(&ci) {
            Some(("done", done_at)) => ("passed", done_at.as_str()),
            Some(("error", done_at)) => ("failed", done_at.as_str()),
            Some(("cut" | "stopped" | "led", done_at)) => ("stopped", done_at.as_str()),
            _ => ("not finished", e.at.as_str()),
        };
        lines.push(format!(
            "- Last check (not yet reported): `{cmd}` — {verdict} [ref: {id}#{ref_at}]\n"
        ));
    }

    // 4. In an unfinished turn, preserve already-completed subagent answers, non-edit side effects,
    // and inspected images so the next agent never repeats them or forgets what it saw.
    if unfinished {
        for (i, e) in p.entries.iter().enumerate().skip(since) {
            if e.from != "tool" {
                continue;
            }
            if e.out.starts_with(ANSWERED) {
                lines.push(format!(
                    "- Subagent already answered in this turn ({}): {} [ref: {id}#{}]\n",
                    e.who, e.out, e.at
                ));
                continue;
            }
            let first = rel(cwd, e.text.lines().next().unwrap_or(""));
            let low = first.to_lowercase();
            if IMAGES.iter().any(|x| low.contains(x)) {
                lines.push(format!(
                    "- Image opened in this turn (out of context now, re-read to see it): {} [ref: {id}#{}]\n",
                    head(first, 300),
                    e.at
                ));
                continue;
            }
            if Some(i) != last_check_idx
                && p.changed.contains(&i)
                && e.files.is_empty()
                && p.outcomes.get(&i).is_some_and(|(h, _)| *h == "done")
            {
                let label = cmd_label(cwd, e);
                lines.push(format!(
                    "- Already ran in this unfinished turn (do not repeat): `{label}` [ref: {id}#{}]\n",
                    e.at
                ));
            }
        }
    }

    lines.concat()
}
