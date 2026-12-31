//! Plain-state unresolved tool facts for `## Next`: routine tool logs stay out of the hand-off
//! (they remain saved and searchable via `brigadier search`), while only facts needed to continue
//! appear here in strict order: (1) steps still running or cut off half-way, (2) unsolved failures
//! (never read-only looks), (3) last check result not yet reported, and (4) bounded, deduplicated
//! side effects / subagent answers already completed in an unfinished turn.

use super::Past;
use super::records::{ANSWERED, failure, real_reply};
use super::text::head;
use crate::Spec;
use crate::archive::Entry;
use brigadier_frames::commands::{asked_line, basename, checks, parts, words};
use serde_json::Value;

fn own_exit_inner(ran: &str, depth: u8) -> bool {
    if depth == 0 {
        return false;
    }
    let line = asked_line(ran);
    let line = line.trim();
    if line.is_empty() {
        return false;
    }
    let (mut quote, mut chars) = (None, line.chars().peekable());
    while let Some(c) = chars.next() {
        match (quote, c) {
            (Some('\''), '\'') | (Some('"'), '"') => quote = None,
            (q, '\\') if q != Some('\'') => drop(chars.next()),
            (Some(_), _) => {}
            (None, '\'' | '"') => quote = Some(c),
            (None, '&') if chars.next_if_eq(&'&').is_some() || chars.next_if_eq(&'>').is_some() => {
            }
            (None, '>') => drop(chars.next_if_eq(&'&')),
            (None, ';' | '|' | '&' | '\n' | '(' | ')') => return false,
            _ => {}
        }
    }
    let ps: Vec<String> = parts(line)
        .into_iter()
        .map(|p| p.text.trim().to_string())
        .filter(|t| !t.is_empty())
        .collect();
    if ps.is_empty() {
        return false;
    }
    for p in &ps {
        let ws = words(p);
        let Some(first) = ws.first().map(String::as_str) else {
            return false;
        };
        if matches!(
            first,
            "!" | "if" | "then" | "else" | "elif" | "while" | "until" | "for" | "case"
        ) {
            return false;
        }
        let Some(i) = super::shell::command_start(&ws) else {
            return false;
        };
        let tail = &ws[i..];
        let nested = tail.len() >= 3
            && ((matches!(basename(&tail[0]), "sh" | "bash" | "zsh")
                && matches!(tail[1].as_str(), "-c" | "-lc")
                && !own_exit_inner(&tail[2], depth - 1))
                || (basename(&tail[0]) == "brigadier"
                    && tail[1] == "check"
                    && !matches!(tail[2].as_str(), "--list" | "--help")
                    && !own_exit_inner(&tail[2..].join(" "), depth - 1)));
        if nested {
            return false;
        }
    }
    true
}

/// Whether exit code 0 of a logged tool step belongs strictly to its own commands (joined by `&&`
/// only, no pipes, `;`, `||`, `&`, subshells, or negation — recursively through `brigadier check`
/// and `sh -c`). Non-shell tools always own their exit.
pub(super) fn own_exit(item: &Value) -> bool {
    let cmd = item["command"].as_str().unwrap_or("");
    let inp = item["input"].as_str().unwrap_or("");
    let ran = if !cmd.is_empty() { cmd } else { inp };
    match item["step"].as_str() {
        Some("run") => own_exit_inner(ran, 4),
        Some("edit") if !cmd.is_empty() && cmd != inp => own_exit_inner(cmd, 4),
        _ => true,
    }
}

/// Whether exit code 0 of `ran` proves its check passed: `own_exit` and the last part is a check.
pub(super) fn check_own_exit(ran: &str) -> bool {
    own_exit_inner(ran, 4)
        && parts(&asked_line(ran))
            .into_iter()
            .map(|p| p.text.trim().to_string())
            .rfind(|t| !t.is_empty())
            .is_some_and(|last| !checks(&last).is_empty() || crate::fold::runs::tests_or_builds(&last))
}

const IMAGES: [&str; 9] = [
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".heic", ".tiff",
];
/// Most already-ran lines listed individually in group 4 before collapsing older ones into a range.
const MAX_RAN: usize = 10;
/// Most unreported checks listed individually in group 3 before collapsing older ones into a range.
const MAX_CHECKS: usize = 12;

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

/// Folds identical entries (by `key`), keeping the newest occurrence's ref and an `(×N)` count.
fn fold_lines(items: Vec<(String, String, String)>) -> Vec<(String, String)> {
    let mut folded: Vec<(String, String, String, usize)> = Vec::new();
    for (key, line, at) in items {
        if let Some(pos) = folded.iter().position(|(k, ..)| *k == key) {
            let count = folded[pos].3 + 1;
            folded.remove(pos);
            folded.push((key, line, at, count));
        } else {
            folded.push((key, line, at, 1));
        }
    }
    folded
        .into_iter()
        .map(|(_, line, at, count)| {
            let out = if count > 1 {
                line.replacen(" [ref: ", &format!(" (×{count}) [ref: "), 1)
            } else {
                line
            };
            (out, at)
        })
        .collect()
}

/// Start index of the current open/unfinished turn (including everything before mid-turn steers or
/// worker reports, and any earlier cut/failed turn carried into it), or the last completed turn.
pub(super) fn open_turn_start(p: &Past, unfinished: bool) -> usize {
    let Some(last_done) = p.turns.iter().rposition(|t| t.end == "done") else {
        return 0;
    };
    let done_end = p.turns[last_done].end_idx.min(p.entries.len());
    if unfinished || last_done + 1 < p.turns.len() || done_end < p.entries.len() {
        done_end
    } else {
        last_done
            .checked_sub(1)
            .map_or(0, |prev| p.turns[prev].end_idx.min(p.entries.len()))
    }
}

/// Plain-state unresolved tool facts for the open/latest turn, or empty if none.
pub(super) fn unresolved(spec: &Spec, p: &Past, why: &str, last: &Value) -> String {
    let id = spec.id.as_str();
    let cwd = spec.cwd.as_str();
    let unfinished = matches!(why, "cut" | "switched" | "limited")
        || last["outcome"] != "done"
        || p.turns.last().is_some_and(|t| t.end != "done");
    let since = open_turn_start(p, unfinished);
    // Walk past any silent NO_REPLY turns so unreported checks and unsolved failures stay visible
    // until a real reply with words reports them.
    let last_agent = if unfinished {
        p.entries[..since].iter().rposition(real_reply)
    } else {
        p.entries.iter().rposition(real_reply)
    };
    let report_since = last_agent.map_or(0, |a| a + 1);

    let mut g1_cut: Vec<(String, String, String)> = Vec::new();
    let mut g2_fail: Vec<(String, String, String)> = Vec::new();
    let mut g3_check: Vec<(String, String)> = Vec::new();
    let mut g4_ran: Vec<(String, String, String)> = Vec::new();
    let mut covered_cut = std::collections::HashSet::new();

    // 1. Steps still running or cut/stopped half-way in the open turn.
    for (i, e) in p.entries.iter().enumerate().skip(since) {
        if e.from == "tool" && !e.who.is_empty() {
            match p.outcomes.get(&i) {
                None => {
                    let label = cmd_label(cwd, e);
                    let line = format!(
                        "- Still running or cut off before finishing: {} `{label}` [ref: {id}#{}] — check whether it took effect before repeating.\n",
                        e.who, e.at
                    );
                    g1_cut.push((format!("run:{}:{label}", e.who), line, e.at.clone()));
                }
                Some((how @ ("cut" | "stopped" | "led"), done_at)) => {
                    covered_cut.insert(done_at.as_str());
                    let label = cmd_label(cwd, e);
                    let desc = match *how {
                        "cut" => "cut off by Brigadier",
                        "stopped" => "stopped by the user",
                        _ => "stopped by your lead",
                    };
                    let line = format!(
                        "- Step {desc} mid-way: {} `{label}` [ref: {id}#{done_at}] — check whether it took effect before redoing.\n",
                        e.who
                    );
                    g1_cut.push((
                        format!("cut:{desc}:{}:{label}", e.who),
                        line,
                        done_at.clone(),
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
            let line = format!("- Step {desc} mid-way: `{label}` [ref: {id}#{}].\n", e.at);
            g1_cut.push((format!("rawcut:{desc}:{label}"), line, e.at.clone()));
        }
    }

    // 2. Unsolved failures: ONLY for checks, builds, known state changes, or raw unlinked errors
    // (never read-only looks; failed unknown-effect commands carry their error line in group 4).
    let mut checks_newest: Vec<(String, usize)> = Vec::new();
    for (i, e) in p.entries.iter().enumerate().skip(report_since) {
        if e.from != "tool" || e.who.is_empty() {
            continue;
        }
        let step_chks: Vec<String> = if let Some(list) = p.step_checks.get(&i) {
            list.clone()
        } else if p.checked.contains(&i)
            || !checks(&e.text).is_empty()
            || crate::fold::runs::tests_or_builds(&e.text)
        {
            let fallback = super::shell::extract_checks(&e.text);
            if fallback.is_empty() {
                vec![cmd_label(cwd, e)]
            } else {
                fallback
            }
        } else {
            continue;
        };
        for chk in step_chks {
            checks_newest.retain(|(c, _)| c != &chk);
            checks_newest.push((chk, i));
        }
    }
    let mut shown_fail_step = std::collections::HashSet::new();
    let mut uncertain_err: std::collections::HashMap<usize, (String, String)> =
        std::collections::HashMap::new();
    for (i, e) in p.entries.iter().enumerate().skip(report_since) {
        if e.from != "error" {
            continue;
        }
        let step_idx = p.failed.get(&i).copied();
        let step = step_idx.and_then(|s| p.entries.get(s));
        let cmd = step.map(|s| cmd_label(cwd, s)).unwrap_or_default();
        let solved = step_idx.is_some_and(|s| {
            let full_s = p.step_cmd.get(&s);
            let s_chks = p.step_checks.get(&s);
            let s_ent = &p.entries[s];
            p.entries.iter().enumerate().skip(i + 1).any(|(j, next)| {
                next.from == "tool"
                    && p.outcomes.get(&j).is_some_and(|(h, _)| *h == "done")
                    && p.own_exit.contains(&j)
                    && (match full_s {
                        Some(fs) => p.step_cmd.get(&j) == Some(fs),
                        None => next.who == s_ent.who && next.text == s_ent.text,
                    } || s_chks.is_some_and(|sc| {
                        !sc.is_empty()
                            && p.step_checks
                                .get(&j)
                                .is_some_and(|jc| sc.iter().all(|c| jc.contains(c)))
                    }))
            })
        });
        if solved {
            continue;
        }
        if let Some(s) = step_idx
            && !p.changed.contains(&s)
            && !p.checked.contains(&s)
        {
            if p.uncertain.contains(&s) {
                uncertain_err.insert(s, (failure(&e.text), e.at.clone()));
            }
            continue;
        }
        if let Some(s) = step_idx {
            shown_fail_step.insert(s);
        }
        let why_err = failure(&e.text);
        let (key, line) = if cmd.is_empty() {
            (
                format!("err:{why_err}"),
                format!("- Unsolved failure: {why_err} [ref: {id}#{}]\n", e.at),
            )
        } else {
            (
                format!("err:{cmd}:{why_err}"),
                format!(
                    "- Unsolved failure (`{cmd}`): {why_err} [ref: {id}#{}]\n",
                    e.at
                ),
            )
        };
        g2_fail.push((key, line, e.at.clone()));
    }

    // 3. Every distinct check since the last real reply, once, with its newest result.
    let kept_checks: Vec<(String, usize)> = checks_newest
        .into_iter()
        .filter(|(_, ci)| !shown_fail_step.contains(ci))
        .collect();
    let mut last_for_step = std::collections::HashMap::new();
    for (pos, &(_, ci)) in kept_checks.iter().enumerate() {
        last_for_step.insert(ci, pos);
    }
    for (pos, (chk, ci)) in kept_checks.iter().enumerate() {
        let ci = *ci;
        let e = &p.entries[ci];
        let cmd = head(chk, 160);
        let (line, ref_at) = match p.outcomes.get(&ci) {
            Some(("done", done_at)) if p.check_own_exit.contains(&ci) => (
                format!("- Check (not yet reported): `{cmd}` — passed [ref: {id}#{done_at}]\n"),
                done_at.clone(),
            ),
            Some(("done", done_at)) => {
                let mut l = format!(
                    "- Check (not yet reported): `{cmd}` — finished (whole command exited 0, not the check's own exit) [ref: {id}#{done_at}]\n"
                );
                if last_for_step.get(&ci) == Some(&pos) {
                    match p.step_tail.get(&ci) {
                        Some((tail, true)) if !tail.is_empty() => {
                            l += &format!(
                                "  last output of {id}#{done_at}: `…{tail}` (cut; full: `brigadier read {id}#{done_at} --raw`)\n"
                            );
                        }
                        Some((tail, false)) if !tail.is_empty() => {
                            l += &format!("  output of {id}#{done_at}: `{tail}`\n");
                        }
                        _ => {
                            l += &format!(
                                "  read output: `brigadier read {id}#{done_at} --raw`\n"
                            );
                        }
                    }
                }
                (l, done_at.clone())
            }
            Some(("error", done_at)) => (
                format!("- Check (not yet reported): `{cmd}` — failed [ref: {id}#{done_at}]\n"),
                done_at.clone(),
            ),
            Some(("cut" | "stopped" | "led", done_at)) => (
                format!("- Check (not yet reported): `{cmd}` — stopped [ref: {id}#{done_at}]\n"),
                done_at.clone(),
            ),
            _ => (
                format!(
                    "- Check (not yet reported): `{cmd}` — not finished [ref: {id}#{}]\n",
                    e.at
                ),
                e.at.clone(),
            ),
        };
        g3_check.push((line, ref_at));
    }

    // 4. Already completed in an unfinished turn (subagent answers, inspected images, side effects).
    if unfinished {
        for (i, e) in p.entries.iter().enumerate().skip(since) {
            if e.from != "tool" || e.who.is_empty() {
                continue;
            }
            if e.out.starts_with(ANSWERED) {
                let line = format!(
                    "- Subagent already answered in this turn ({}): {} [ref: {id}#{}]\n",
                    e.who, e.out, e.at
                );
                g4_ran.push((format!("sub:{}:{}", e.who, e.out), line, e.at.clone()));
                continue;
            }
            let first = rel(cwd, e.text.lines().next().unwrap_or(""));
            let low = first.to_lowercase();
            if IMAGES.iter().any(|x| low.contains(x)) {
                let shown = head(first, 300);
                let line = format!(
                    "- Image opened in this turn (out of context now, re-read to see it): {shown} [ref: {id}#{}]\n",
                    e.at
                );
                g4_ran.push((format!("img:{shown}"), line, e.at.clone()));
                continue;
            }
            if !p.checked.contains(&i) && e.files.is_empty() {
                let extra = |n: usize, noun: &str| match n {
                    0 => String::new(),
                    1 => format!(" (+1 more {noun} part)"),
                    n => format!(" (+{n} more {noun} parts)"),
                };
                if p.changed.contains(&i) && p.outcomes.get(&i).is_some_and(|(h, _)| *h == "done") {
                    let (label, more) = p
                        .step_changed
                        .get(&i)
                        .cloned()
                        .unwrap_or_else(|| (cmd_label(cwd, e), 0));
                    let note = extra(more, "changing");
                    let line = format!(
                        "- Already ran in this unfinished turn (do not repeat): `{label}`{note} [ref: {id}#{}]\n",
                        e.at
                    );
                    g4_ran.push((format!("ran:{label}{note}"), line, e.at.clone()));
                }
                if p.uncertain.contains(&i) {
                    let (label, more) = p
                        .step_uncertain
                        .get(&i)
                        .cloned()
                        .unwrap_or_else(|| (cmd_label(cwd, e), 0));
                    let note = extra(more, "unknown-effect");
                    if let Some((why_err, err_at)) = uncertain_err.get(&i) {
                        let line = format!(
                            "- Ran in this unfinished turn (effect unknown; exited with {why_err} — check before repeating): `{label}`{note} [ref: {id}#{err_at}]\n"
                        );
                        g4_ran.push((format!("unkerr:{label}{note}"), line, err_at.clone()));
                    } else if p.outcomes.get(&i).is_some_and(|(h, _)| *h == "done") {
                        let line = format!(
                            "- Ran in this unfinished turn (effect unknown — check whether it changed state before repeating): `{label}`{note} [ref: {id}#{}]\n",
                            e.at
                        );
                        g4_ran.push((format!("unk:{label}{note}"), line, e.at.clone()));
                    }
                }
            }
        }
    }

    let mut out = String::new();
    for (line, _) in fold_lines(g1_cut) {
        out += &line;
    }
    for (line, _) in fold_lines(g2_fail) {
        out += &line;
    }
    if g3_check.len() > MAX_CHECKS {
        let hidden = g3_check.len() - MAX_CHECKS;
        let (first_at, last_at) = (&g3_check[0].1, &g3_check[hidden - 1].1);
        out += &format!(
            "- ({hidden} earlier checks since the last reply; full: `brigadier read {id}#{first_at} --to {last_at}`)\n"
        );
        for (line, _) in &g3_check[hidden..] {
            out += line;
        }
    } else {
        for (line, _) in g3_check {
            out += &line;
        }
    }
    let ran = fold_lines(g4_ran);
    if ran.len() > MAX_RAN {
        let hidden = ran.len() - MAX_RAN;
        let first_at = &ran[0].1;
        let last_at = &ran[hidden - 1].1;
        out += &format!(
            "- ({hidden} earlier steps in this unfinished turn; full: `brigadier read {id}#{first_at} --to {last_at}`)\n"
        );
        for (line, _) in &ran[hidden..] {
            out += line;
        }
    } else {
        for (line, _) in ran {
            out += &line;
        }
    }
    out
}
