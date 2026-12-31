//! Section 4 of a skeleton packet, the live state: what may be trimmed, then the slots it never
//! cuts (workers, to-do list, git, recent commits, the session's file and check index), then the
//! volatile tail with its snapshot time last, so everything before it stays the same between builds.

use super::super::text::{fill, head, head_lines};
use super::super::{FILES, Past, board, note, pointers, records, state};
use super::Context;
use crate::{Spec, fold::Fold};
use serde_json::Value;

/// The to-do list's and the work's most, in characters.
const PLAN: usize = 2_000;
const WORK: usize = 2_000;
/// The most of its own promises listed.
const PROMISES: usize = 4;

/// The agent's own last to-do list, as it wrote it, or nothing.
fn todo(f: &Fold, p: &Past) -> String {
    let Some(steps) = (f.plan.written.as_ref().and_then(Value::as_array)).filter(|s| !s.is_empty())
    else {
        return String::new();
    };
    let plan = steps.iter().map(|s| {
        format!(
            "- [{}] {}\n",
            s["status"].as_str().unwrap_or(""),
            s["text"].as_str().unwrap_or("")
        )
    });
    let when = pointers::written(p);
    format!(
        "\n## Your own last to-do list, as you wrote it{when}\n{}",
        fill(plan, PLAN, "they're in the archive")
    )
}

/// What the agent's closing replies said it would still do, the newest first.
/// shortcut: English only, and a kept promise stays listed; the to-do list holds the rest.
fn promised(id: &str, p: &Past) -> String {
    let said = (p.turns.iter().rev()).filter(|t| t.end == "done");
    let said = said.filter_map(|t| p.entries.get(t.answer?));
    let lines = said.flat_map(|e| {
        let said = e.text.lines().filter(|l| !l.starts_with('#'));
        let mine = said.flat_map(|l| l.split_inclusive(". ")).filter(|s| {
            let s = s.replace('\u{2019}', "'").to_lowercase();
            // An offer waits for the user's word: not a promise.
            let offer = ["if ", "say ", "tell me", "once you", "when you"];
            (s.contains("i'll ") || s.contains("i will ")) && !offer.iter().any(|o| s.contains(o))
        });
        mine.map(|s| {
            let s = s.trim().trim_start_matches(['-', '*', '[', ']', ' ']);
            format!("- {id}#{}: {}\n", e.at, head(s, 160))
        })
    });
    let lines: String = lines.take(PROMISES).collect();
    match lines.is_empty() {
        true => lines,
        false => format!("\n## What you said you'd do, newest first: check each is done\n{lines}"),
    }
}

/// What came with the messages, the newest first.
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
        "\n## Files sent with the messages, in {}\n{sent}",
        folder.display()
    )
}

/// Each slot within its fair share of `max`: one that needs less gives the rest to the others, so
/// no long slot cuts off those after it.
fn shares(slots: &[String], max: usize) -> String {
    let mut caps: Vec<usize> = slots.iter().map(String::len).collect();
    let (mut left, mut open): (usize, Vec<usize>) = (max, (0..slots.len()).collect());
    while !open.is_empty() {
        let share = left / open.len();
        let (fits, over): (Vec<usize>, Vec<usize>) = open.iter().partition(|&&i| caps[i] <= share);
        if fits.is_empty() {
            over.iter().for_each(|&i| caps[i] = share);
            break;
        }
        left -= fits.iter().map(|&i| caps[i]).sum::<usize>();
        open = over;
    }
    (slots.iter().zip(caps))
        .map(|(s, c)| match s.len() > c {
            true => {
                let kept = head_lines(s, c.saturating_sub(32));
                let more = s[kept.len()..]
                    .lines()
                    .filter(|l| !l.trim().is_empty())
                    .count();
                match (kept.is_empty(), more) {
                    (true, _) => String::new(),
                    (false, 0) => format!("{kept}\n"),
                    (false, n) => format!("{kept}({n} more lines omitted)\n"),
                }
            }
            false => s.clone(),
        })
        .collect()
}

/// Section 4: authoritative live ground truth & workboard, always placed last for recency. The
/// state and board give way first; the workers, to-do list, git, commits, delta index, skills and
/// files sent only once nothing else is left within `cap`, each then to its share, never `## Next`;
/// the snapshot time comes last. What changes as the session goes on lives here, never above, so
/// Sections 1-3 stay one prefix the prompt cache keeps.
pub(super) fn live(spec: &Spec, f: &Fold, p: &Past, ctx: &Context<'_>, cap: usize) -> String {
    let (work, others, branch) = state::work(spec, p, ctx.was);
    let work = match work.is_empty() && others.is_empty() {
        true => String::new(),
        false => format!(
            "\n## The work\n{}{}",
            head(&work, WORK),
            head(&others, WORK)
        ),
    };
    let commits = super::super::text::git(&spec.cwd, &["log", "-n", "8", "--format=%h %s"]);
    let commits = match commits.is_empty() {
        true => commits,
        false => format!("\n## Recent commits\n{commits}\n"),
    };
    let slots = [
        note::workers(spec, f, p),
        todo(f, p),
        promised(&spec.id, p),
        work,
        commits,
        super::super::skills::section(spec, p),
        sent(spec, p),
    ];
    let mut tail = String::new();
    if p.stopped {
        tail += "\n## Stopped\nThe user pressed Stop on a turn since their last message. A Stop isn't a refusal: a step it cut may read as refused or failed above, but it was stopped while it ran, after any approval it had, and may have run in part or in full.\n";
    } else if p.led {
        tail += "\n## Stopped\nYour lead stopped a turn of yours since the user's last message. A stop isn't a refusal: a step it cut may read as refused or failed above, but it was stopped while it ran, after any approval it had, and may have run in part or in full.\n";
    }
    tail += &pointers::section(&spec.id, p, note::CONVERSATIONS);
    let step = super::super::step::next(
        &spec.id,
        p,
        ctx.why,
        ctx.last,
        &branch,
        ctx.pending,
        ctx.ahead,
    );
    let moved = ctx.why == "switched";
    let tools = super::super::tool_state::unresolved(spec, p, ctx.why, ctx.last);
    tail += &format!(
        "\n## Next\n{}{tools}{step}\n",
        state::next(spec, f, p, moved)
    );
    tail += &format!("(Snapshot as of {}.)\n", records::when(p.end));
    // Core live state (background jobs, open cards, current agent/model) stays
    // reserved alongside `tail` instead of being dropped when workers or commits fill the cap.
    let to = (!ctx.to.is_empty()).then_some((ctx.to, ctx.model));
    // `brigadier read <id> --note` looks on: the conversation goes on, and what it runs with it.
    let view = ctx.from == "note";
    let core_raw = state::section(spec, f, p, view) + &board::section(spec, f, p, to, view);
    let core_cap = cap.saturating_sub(tail.len()) / 2;
    let core = if core_raw.len() > core_cap {
        head_lines(&core_raw, core_cap).to_string()
    } else {
        core_raw
    };
    let kept = shares(&slots, cap.saturating_sub(core.len() + tail.len()));
    format!(
        "\n=== 4. LIVE STATE & WORKBOARD (RECHECK WITH `brigadier sessions` / `git` BEFORE REPORTING) ===\n{core}{kept}{tail}"
    )
}
