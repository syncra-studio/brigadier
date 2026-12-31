//! Orientation & live state sections at the top of every hand-off, ordered:
//! 1. `## What the user wants now` (brief, opening goal, newest request whole)
//! 2. `## Decisions, rules, card answers & kept lines in force` (rendered by `rules.rs`)
//! 3. `## Next` (where work stopped, plain-state unresolved tool facts, exact next step)
//! 4. `## Open to-do items` (all open items whole, never hidden behind completed items)
//! 5. `## Running & waiting` (all active/undelivered workers, active reviews, jobs, commands,
//!    open cards, `You now`, unfulfilled promises — all whole)
//! 6. `## What was changed` (branch, uncommitted files, non-git / outside-project / open-turn
//!    edits, dirty other repos, invoked skills)
//! 7. `## Finished work` (delivered workers, completed to-dos, finished reviews, recent commits,
//!    sent files — lower priority; yields FIRST when space tightens).

use super::super::text::{fill, head, head_lines};
use super::super::{FILES, Past, board, note, pointers, records, state, tool_state};
use super::Context;
use super::blocks::{peer_body, words};
use crate::{Spec, fold::Fold};
use serde_json::Value;
use std::collections::HashSet;
use std::path::Path;

const NEXT_HEAD: &str = "\n## Next\n";
const FINISHED_HEAD: &str = "\n## Finished work\n";

/// Recent completed replies checked for promises even when no to-do list was written recently.
const PROMISE_REPLIES: usize = 5;
/// Most promise lines shown directly before folding older ones into a count + search pointer.
const MAX_PROMISES: usize = 8;
/// Maximum session-changed files shown outside git / outside the project folder.
const MAX_CHANGED_OUTSIDE: usize = 25;
/// Pasted attachment ceiling when showing the opening goal.
const PASTE_SOFT: usize = 1_200;

fn paste_trimmed(spec: &Spec, e: &crate::archive::Entry) -> bool {
    if e.pasted.is_empty() {
        return false;
    }
    let full = words(&spec.dir, e);
    let (full, typed) = if e.from == "peer" {
        (peer_body(&e.who, &full), peer_body(&e.who, &e.text))
    } else {
        (full, e.text.clone())
    };
    full.chars().count() > typed.chars().count() + PASTE_SOFT
}

/// Returns `(top_refs, top_whole_refs)`: frame refs printed in `## What the user wants now`, and
/// the subset of those printed completely without paste truncation.
pub(super) fn top_shown_refs(spec: &Spec, p: &Past) -> (Vec<String>, HashSet<String>) {
    let (mut refs, mut whole) = (Vec::new(), HashSet::new());
    let brief = note::brief(spec);
    let newest = state::newest(spec, p);
    let is_user = |e: &&crate::archive::Entry| e.from == "user" && e.who.is_empty();
    let is_whole = |at: &str| {
        p.entries
            .iter()
            .find(|e| e.at == at)
            .is_none_or(|e| !paste_trimmed(spec, e))
    };
    if let Some(g) = (p.entries.iter()).find(|e| is_user(e) || e.from == "peer" && brief.is_none())
    {
        if is_whole(&g.at) {
            whole.insert(g.at.clone());
        }
        refs.push(g.at.clone());
    }
    if let Some(n) = newest {
        if is_whole(&n.at) {
            whole.insert(n.at.clone());
        }
        if !refs.iter().any(|r| r == &n.at) {
            refs.push(n.at);
        }
        if let Some((msg_at, _)) = n.message
            && state::answered(p, &msg_at).is_none()
        {
            if is_whole(&msg_at) {
                whole.insert(msg_at.clone());
            }
            if !refs.iter().any(|r| r == &msg_at) {
                refs.push(msg_at);
            }
        }
    }
    (refs, whole)
}

/// 1. `## What the user wants now`: worker brief (if any), opening goal whole with timestamp &
/// status (when distinct from newest), and the user's newest words/answer WHOLE with files/status.
pub(super) fn wants_now(spec: &Spec, p: &Past, moved: bool) -> String {
    let id = spec.id.as_str();
    let mut out = String::from("\n## What the user wants now\n");
    let brief = note::brief(spec);
    if let Some(b) = &brief {
        out += &format!("Your brief from your lead, verbatim:\n{b}\n");
    }
    let newest = state::newest(spec, p);
    let newest_at = newest.as_ref().map(|n| n.at.as_str());
    let is_user = |e: &&crate::archive::Entry| e.from == "user" && e.who.is_empty();
    let first = (p.entries.iter()).find(|e| is_user(e) || e.from == "peer" && brief.is_none());
    if let Some(g) = first
        && newest_at != Some(g.at.as_str())
    {
        let full = words(&spec.dir, g);
        let full = if g.from == "peer" {
            peer_body(&g.who, &full)
        } else {
            full
        };
        let typed = if g.from == "peer" {
            peer_body(&g.who, &g.text)
        } else {
            g.text.clone()
        };
        let shown = if full.chars().count() > typed.chars().count() + PASTE_SOFT {
            let extra = full.chars().count().saturating_sub(typed.chars().count());
            let base = typed.trim();
            if base.is_empty() {
                format!(
                    "{} ...[pasted text truncated ({extra} chars); full: `brigadier read {id}#{}`]",
                    head(full.trim(), PASTE_SOFT).trim_end_matches('…'),
                    g.at
                )
            } else {
                format!(
                    "{base} ...[pasted text truncated ({extra} chars); full: `brigadier read {id}#{}`]",
                    g.at
                )
            }
        } else {
            full.trim().to_string()
        };
        let when = match g.ts {
            0 => String::new(),
            ts => format!(", {}", records::when(ts)),
        };
        out += &format!(
            "Opening goal ({id}#{}{when}; later decisions below win): {shown}\n",
            g.at
        );
    }
    if let Some(n) = newest {
        let status = if let Some(last) = state::answered(p, &n.at) {
            format!("already answered by {id}#{last} — do not answer again")
        } else if moved && p.turns.iter().any(|t| t.took.contains(&n.at)) {
            "already begun by the previous agent — continue, do not restart".into()
        } else {
            "current request to work on".into()
        };
        out += &format!("Newest words ({status}): {}\n", n.words);
        if let Some((msg_at, msg_text)) = n.message
            && state::answered(p, &msg_at).is_none()
        {
            out += &format!("Newest message (still open): {msg_text}\n");
        }
    } else if brief.is_none() {
        out += "(no user request yet)\n";
    }
    out
}

/// Splits the agent's last to-do list into `(open_section, completed_summary)`:
/// ALL open `[in_progress]` / `[pending]` items stay listed (shortening only long line text under
/// `line_cap` when ceiling pressure requires it); completed items move into `## Finished work`.
pub(in crate::handoff) fn todo_split(f: &Fold, p: &Past, line_cap: usize) -> (String, String) {
    let Some(steps) = (f.plan.written.as_ref().and_then(Value::as_array)).filter(|s| !s.is_empty())
    else {
        return ("\n## Open to-do items\nNone.\n".into(), String::new());
    };
    let mut open_lines = String::new();
    let mut done_lines = String::new();
    let (mut open_n, mut done_n) = (0usize, 0usize);
    for s in steps {
        let st = s["status"].as_str().unwrap_or("");
        let raw = s["text"].as_str().unwrap_or("");
        if st == "completed" {
            done_n += 1;
            done_lines += &format!("- [{st}] {raw}\n");
        } else {
            open_n += 1;
            let text = if line_cap < usize::MAX {
                head(raw, line_cap)
            } else {
                raw.to_string()
            };
            open_lines += &format!("- [{st}] {text}\n");
        }
    }
    let when = pointers::written(p);
    let open_sec = if open_n == 0 {
        format!(
            "\n## Open to-do items (0 open, {done_n} completed; written{when})\nAll items completed.\n"
        )
    } else {
        format!(
            "\n## Open to-do items ({open_n} open, {done_n} completed; written{when})\n{open_lines}"
        )
    };
    let done_sec = if done_n == 0 {
        String::new()
    } else {
        format!("Completed to-do items ({done_n}):\n{done_lines}")
    };
    (open_sec, done_sec)
}

/// Unfulfilled promises from recent completed replies (last `PROMISE_REPLIES` done replies, or
/// since the to-do list was last written), newest first; older promises fold into one count line.
fn promised(id: &str, p: &Past, line_cap: usize) -> String {
    let plan_key = p.plan.as_ref().map(|(at, _)| records::key(at));
    let done: Vec<&crate::archive::Entry> = (p.turns.iter().rev())
        .filter(|t| t.end == "done")
        .filter_map(|t| p.entries.get(t.answer?))
        .filter(|e| records::real_reply(e))
        .collect();
    let mut seen = std::collections::HashSet::new();
    let mut out = String::new();
    let (mut shown_n, mut older_n) = (0usize, 0usize);
    for (ri, e) in done.iter().enumerate() {
        let recent = ri < PROMISE_REPLIES || plan_key.is_some_and(|pk| records::key(&e.at) >= pk);
        let lines = e.text.lines().filter(|l| !l.starts_with('#'));
        for s in lines.flat_map(|l| l.split_inclusive(". ")) {
            let low = s.replace('\u{2019}', "'").to_lowercase();
            let offer = ["if ", "say ", "tell me", "once you", "when you"];
            if !(low.contains("i'll ") || low.contains("i will "))
                || offer.iter().any(|o| low.contains(o))
            {
                continue;
            }
            let clean = s.trim().trim_start_matches(['-', '*', '[', ']', ' ']);
            let shown = head(clean, 200.min(line_cap));
            if !seen.insert(shown.to_lowercase()) {
                continue;
            }
            if recent && shown_n < MAX_PROMISES {
                out += &format!("- {id}#{}: {shown}\n", e.at);
                shown_n += 1;
            } else {
                older_n += 1;
            }
        }
    }
    if shown_n == 0 {
        return if older_n > 0 {
            format!(
                "- Earlier promises ({older_n} older lines omitted; `brigadier search \"I'll\" --in {id} --from agent` / `brigadier search \"I will\" --in {id} --from agent`)\n"
            )
        } else {
            String::new()
        };
    }
    if older_n > 0 {
        out += &format!(
            "- ({older_n} earlier promise lines omitted; `brigadier search \"I'll\" --in {id} --from agent` / `brigadier search \"I will\" --in {id} --from agent`)\n"
        );
    }
    format!("What you said you'd do (check each is done):\n{out}")
}

/// Files changed by session steps outside git (when `branch` is empty) or outside `spec.cwd`,
/// plus edits already made in an unfinished open turn (Point 12).
pub(in crate::handoff) fn extra_changed_files(
    spec: &Spec,
    p: &Past,
    was: Option<&str>,
    branch: &str,
    unfinished: bool,
) -> String {
    let id = spec.id.as_str();
    let cwd = spec.cwd.as_str();
    let inside =
        |f: &str| Path::new(f).starts_with(cwd) || was.is_some_and(|w| Path::new(f).starts_with(w));
    let rel = |f: &str| {
        [Some(cwd), was]
            .into_iter()
            .flatten()
            .find_map(|b| f.strip_prefix(b)?.strip_prefix('/'))
            .unwrap_or(f)
            .to_string()
    };
    let mut out = String::new();
    if unfinished {
        let since = tool_state::open_turn_start(p, true);
        let mut turn_files: Vec<(String, &str)> = Vec::new();
        for e in p.entries.iter().skip(since) {
            for f in &e.files {
                let name = rel(f);
                turn_files.retain(|(x, _)| *x != name);
                turn_files.push((name, &e.at));
            }
        }
        if !turn_files.is_empty() {
            out += "Edits already made in this unfinished turn (do not redo):\n";
            for (f, at) in turn_files.iter().rev().take(MAX_CHANGED_OUTSIDE) {
                out += &format!("  - {f} [ref: {id}#{at}]\n");
            }
            if turn_files.len() > MAX_CHANGED_OUTSIDE {
                out += &format!(
                    "  ({} more; search with `brigadier search --file <path> --in {id}`)\n",
                    turn_files.len() - MAX_CHANGED_OUTSIDE
                );
            }
        }
    }
    let no_git = branch.is_empty();
    let mut outside: Vec<(String, &str)> = Vec::new();
    for e in &p.entries {
        for f in &e.files {
            if no_git || !inside(f) {
                let name = if no_git { rel(f) } else { f.clone() };
                outside.retain(|(x, _)| *x != name);
                outside.push((name, &e.at));
            }
        }
    }
    if !outside.is_empty() {
        let label = if no_git {
            "Files changed in this session (no git repo; newest first):"
        } else {
            "Files changed outside this project folder (newest first):"
        };
        out += &format!("{label}\n");
        for (f, at) in outside.iter().rev().take(MAX_CHANGED_OUTSIDE) {
            out += &format!("  - {f} [last edit: {id}#{at}]\n");
        }
        if outside.len() > MAX_CHANGED_OUTSIDE {
            out += &format!(
                "  ({} more; `brigadier search --file <path> --in {id}`)\n",
                outside.len() - MAX_CHANGED_OUTSIDE
            );
        }
    }
    out
}

/// Files sent with messages, newest first (for `## Finished work`).
fn sent(spec: &Spec, p: &Past) -> String {
    let id = spec.id.as_str();
    let sent = (p.entries.iter().rev())
        .flat_map(|e| (e.sent.iter()).map(move |file| format!("- {id}#{}: {file}\n", e.at)));
    let sent = fill(sent, FILES, "they're in that folder");
    if sent.is_empty() {
        return sent;
    }
    let folder = crate::message::sent(&spec.dir);
    format!(
        "Files sent with the messages (in {}):\n{sent}",
        folder.display()
    )
}

/// Protected top-of-packet sections AFTER `## Decisions...`:
/// `## Next`, `## Open to-do items`, `## Running & waiting`, `## What was changed`.
/// `open_line_cap == usize::MAX` keeps every open item whole; smaller values shorten only verbose
/// line text while preserving every open item and its reference under ceiling pressure.
pub(super) fn after_decisions(
    spec: &Spec,
    f: &Fold,
    p: &Past,
    ctx: &Context<'_>,
    open_line_cap: usize,
) -> (String, Vec<String>) {
    let (work, others, branch) = state::work(spec, p, ctx.was);
    let moved = ctx.why == "switched";
    let unfinished = matches!(ctx.why, "cut" | "switched" | "limited")
        || ctx.last["outcome"] != "done"
        || p.turns.last().is_some_and(|t| t.end != "done");

    // 3. ## Next
    let mut out = String::from(NEXT_HEAD);
    if p.stopped {
        out += "Note: The user pressed Stop on a turn since their last message. A Stop isn't a refusal: a step it cut may have run in part or in full.\n";
    } else if p.led {
        out += "Note: Your lead stopped a turn of yours since the user's last message. A stop isn't a refusal: a step it cut may have run in part or in full.\n";
    }
    out += &state::next(spec, f, p, moved);
    out += &tool_state::unresolved(spec, p, ctx.why, ctx.last);
    let (active_workers, finished_workers, has_undelivered) =
        note::workers_split(spec, f, p, open_line_cap);
    let step = super::super::step::next(
        &spec.id,
        p,
        ctx.why,
        ctx.last,
        &branch,
        ctx.pending,
        ctx.ahead,
        has_undelivered,
    );
    out += &format!("{step}\n");

    // 4. ## Open to-do items (ALL open items listed)
    let (open_todo, done_todo) = todo_split(f, p, open_line_cap);
    out += &open_todo;

    // 5. ## Running & waiting (ALL active workers, active reviews, jobs, commands, cards, promises)
    let (active_reviews, finished_reviews) = board::reviews_split(spec, p);
    let to = (!ctx.to.is_empty()).then_some((ctx.to, ctx.model));
    let view = ctx.from == "note";
    out += "\n## Running & waiting\n";
    out += &active_workers;
    if !active_reviews.is_empty() {
        out += "Active reviews:\n";
        out += &active_reviews;
    }
    let running = state::running(spec, f, p, view);
    if open_line_cap < usize::MAX {
        for l in running.lines() {
            out += &format!("{}\n", head(l, open_line_cap.max(100)));
        }
    } else {
        out += &running;
    }
    out += &board::now(spec, f, to, view);
    out += &promised(&spec.id, p, open_line_cap);

    // 6. ## What was changed
    let extra_files = extra_changed_files(spec, p, ctx.was, &branch, unfinished);
    let skills = super::super::skills::section(spec, p);
    out += "\n## What was changed\n";
    if work.is_empty() && others.is_empty() && extra_files.is_empty() {
        out += "No uncommitted or session file changes recorded.\n";
    } else if open_line_cap < usize::MAX {
        let cap = (open_line_cap * 16).max(1_000);
        let combined = format!("{work}{extra_files}{others}");
        out += &fill(
            combined.lines().map(|l| format!("{l}\n")),
            cap,
            "`git status`",
        );
    } else {
        out += &work;
        out += &extra_files;
        out += &others;
    }
    out += &skills;

    // Lower-priority finished items (yield FIRST in `skeleton::fit`).
    let commits = super::super::text::git(&spec.cwd, &["log", "-n", "8", "--format=%h %s"]);
    let commits = match commits.is_empty() {
        true => String::new(),
        false => format!("Recent commits:\n{commits}\n"),
    };
    let fin_reviews = match finished_reviews.is_empty() {
        true => String::new(),
        false => format!("Finished reviews (newest first):\n{finished_reviews}"),
    };
    let finished = vec![
        finished_workers,
        done_todo,
        fin_reviews,
        commits,
        sent(spec, p),
    ];
    (out, finished)
}

/// Renders `## Finished work` fitted to `cap` bytes (returns empty string when `cap == 0` so
/// finished work yields FIRST before older/recent conversation or any open work).
pub(super) fn finished_work(parts: &[String], cap: usize) -> String {
    if cap == 0 || parts.iter().all(|s| s.is_empty()) {
        return String::new();
    }
    let body: String = parts.iter().map(String::as_str).collect();
    if body.len() + FINISHED_HEAD.len() <= cap {
        return format!("{FINISHED_HEAD}{body}");
    }
    let budget = cap.saturating_sub(FINISHED_HEAD.len() + 48);
    if budget < 64 {
        return String::new();
    }
    let kept = head_lines(&body, budget);
    if kept.is_empty() {
        return String::new();
    }
    let omitted = body[kept.len()..]
        .lines()
        .filter(|l| !l.trim().is_empty())
        .count();
    let note = if omitted > 0 {
        format!(
            "({omitted} more finished lines omitted; `brigadier sessions --limit 100` / `git log`)\n"
        )
    } else {
        String::new()
    };
    format!("{FINISHED_HEAD}{kept}{note}")
}
