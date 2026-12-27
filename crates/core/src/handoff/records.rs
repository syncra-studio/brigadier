//! The records' turns [repo-merge D86, D59; rev 2 §4.1], how each ended, and the last exchange's
//! lines.

use super::estimate::tokens;
use super::head;
use crate::archive::Entry;

/// One turn: the messages it took, the agent's words in it, and how it ended.
#[derive(Default)]
pub(super) struct Turn {
    pub took: Vec<String>,
    pub texts: Vec<String>,
    /// Its last text's entry, by index.
    pub answer: Option<usize>,
    /// done, cut, stopped or failed; empty while it runs.
    pub end: &'static str,
}

/// A turn begins at its CLI's start, or where none runs, at its first output after the messages it
/// takes, as the fold counts a turn from its input: some CLIs say it once for several. A start
/// while one runs is a step's in it (OpenCode's `run` says one at each), as the fold keeps it.
pub(super) fn begin(turns: &mut Vec<Turn>, waiting: &mut Vec<String>, running: &mut bool) {
    if !*running {
        let took = std::mem::take(waiting);
        turns.push(Turn {
            took,
            ..Default::default()
        });
        *running = true;
    }
}

/// The running turn ends `how`; if cut or failed (e.g. a limit), its inputs are held in `carried`
/// so the carry-on turn that finishes them counts as having answered them.
pub(super) fn end(
    turns: &mut [Turn],
    running: &mut bool,
    how: &'static str,
    carried: &mut Vec<String>,
) {
    if let Some(t) = turns.last_mut().filter(|_| *running) {
        t.end = how;
        if matches!(how, "cut" | "failed") {
            carried.extend(t.took.iter().cloned());
        } else {
            carried.clear();
        }
    }
    *running = false;
}

/// A carry-on input (limit switch, cut rebirth, or retry) inherits unfinished inputs from the
/// turn it carries on; a fresh user message supersedes them.
pub(super) fn carry_input(
    item: &serde_json::Value,
    waiting: &mut Vec<String>,
    carried: &mut Vec<String>,
) {
    if item["kind"] != "input" || !item["control"].is_null() {
        return;
    }
    if item["origin"] == "user" {
        carried.clear();
    } else if !carried.is_empty()
        && (item["retry_of"].is_string()
            || matches!(
                item["switch"]["why"].as_str(),
                Some("limited" | "cut" | "switched")
            ))
    {
        waiting.extend(std::mem::take(carried));
    }
}

/// How a frame that isn't its CLI's end ends the running turn, as the fold closes it: a stop, the
/// agent's process gone (done only where a process a turn exits cleanly), a limit, a sign-in or a
/// refused resume, or a lost host, said or a new host's start. `agent`: its pid and backend.
pub(super) fn ended(
    item: &serde_json::Value,
    agent: &(Option<i64>, String),
) -> Option<&'static str> {
    let per_turn = || crate::adapters::get(&agent.1).is_some_and(|a| a.per_turn());
    Some(match item["kind"].as_str()? {
        "stopped"
            if matches!(
                item["by"].as_str(),
                None | Some("" | "user" | "pause" | "lead")
            ) =>
        {
            "stopped"
        }
        "stopped" => "cut",
        "exited" if item["pid"].as_i64() != agent.0 => return None,
        "exited" if per_turn() && item["code"] == 0 => "done",
        "exited" | "limited" | "sign_in" | "unresumable" => "failed",
        "note"
            if matches!(
                item["event"].as_str(),
                Some("interrupted" | "owner_started")
            ) =>
        {
            "failed"
        }
        _ => return None,
    })
}

/// A message the running turn takes, steered in, or else the next turn.
pub(super) fn took(turns: &mut [Turn], waiting: &mut Vec<String>, running: bool, at: &str) {
    match turns.last_mut().filter(|_| running) {
        Some(t) => t.took.push(at.into()),
        None => waiting.push(at.into()),
    }
}

/// A reference's place in log order: a fork's inherited lines, then the session's own frames.
pub(super) fn key(at: &str) -> (u8, u64) {
    crate::archive::place(&serde_json::Value::Null, at)
}

/// The longest start of `s` within `max` estimated tokens; none when it fits whole.
pub(super) fn upto(s: &str, max: usize) -> Option<&str> {
    if tokens(s) <= max {
        return None;
    }
    let mut ends: Vec<usize> = s.char_indices().map(|(i, _)| i).collect();
    ends.push(s.len());
    // `lo` fits, `hi` doesn't: the estimate only grows as a start does.
    let (mut lo, mut hi) = (0, ends.len() - 1);
    while hi - lo > 1 {
        let mid = (lo + hi) / 2;
        match tokens(&s[..ends[mid]]) <= max {
            true => lo = mid,
            false => hi = mid,
        }
    }
    Some(&s[..ends[lo]])
}

/// "26 Nov 14:02", local time.
pub(super) fn when(ms: u64) -> String {
    let tm = crate::os::local_time((ms / 1000) as i64);
    let months = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let month = months[tm.tm_mon as usize % 12];
    format!("{} {month} {:02}:{:02}", tm.tm_mday, tm.tm_hour, tm.tm_min)
}

/// An Overnight decision's note, in place among the answers, as Overnight's [repo-merge §8]:
/// where it was made, though read under the reference it was logged at.
pub(super) fn decided(item: &serde_json::Value, at: &str) -> Option<super::Answer> {
    let text = crate::archive::decision(item)?;
    Some((
        at.into(),
        text,
        "decided".into(),
        crate::archive::place(item, at),
    ))
}

/// How a failed `tool_done` reads when a stop was in progress, else `"error"`.
pub(super) fn tool_fail(cutting: &str) -> &'static str {
    match cutting {
        "rebirth" | "stall" => "cut",
        "user" => "stopped",
        "lead" => "led",
        _ => "error",
    }
}

/// Formats a finished step's output pointer (and optional tail) for `e.out`.
pub(super) fn tool_out(id: &str, at: &str, o: &str, tails: bool) -> String {
    let end = super::tail(o, 300);
    let whole = end.len() == o.len();
    let end = end.replace('\n', "\n    ");
    let mut out = match (tails, whole) {
        (true, true) => format!("  returned:\n    {end}\n"),
        _ => format!(
            "  returned {} lines, {} chars; whole output: `brigadier read {id}#{at}`\n",
            o.lines().count(),
            o.chars().count(),
        ),
    };
    if tails && !whole {
        out += &format!("  it ends:\n    …{end}\n");
    }
    out
}

/// What a failed step's output says went wrong, on one line: its first line, or where that only
/// gives an exit code or a frame around the output, the line that names the error, else the last.
pub(super) fn failure(text: &str) -> String {
    let frame = |l: &str| {
        let low = l.to_lowercase();
        let code = low.trim_end_matches(|c: char| c == '.' || c.is_ascii_digit());
        low.ends_with(':')
            || code.ends_with(" code ")
            || low.starts_with("duration: ")
            || low.contains("output was truncated")
    };
    let lines = || text.lines().map(str::trim).filter(|l| !l.is_empty());
    let first = lines().next().unwrap_or("");
    let names = |l: &&str| {
        let low = l.to_lowercase();
        [
            "error",
            "fatal",
            "fail",
            "denied",
            "not found",
            "not recognized",
            "no such",
            "cannot",
            "can't",
        ]
        .iter()
        .any(|w| low.contains(w))
    };
    let told = || lines().skip(1).filter(|l| !frame(l));
    match told()
        .find(names)
        .or_else(|| told().last())
        .filter(|_| frame(first))
    {
        Some(why) => format!(
            "{}: {}",
            head(first, 60).trim_end_matches(['.', ':']),
            head(why, 200)
        ),
        None => head(first, 200),
    }
}

/// One entry as the last exchange shows it: messages whole, steps on one short line, then where
/// their output is.
pub(super) fn line(id: &str, e: &Entry) -> String {
    let at = format!("{id}#{}", e.at);
    match e.from {
        "user" => format!("\n[{at} the user]\n{}\n", e.text.trim_end()),
        "worker" => format!(
            "\n[{at} worker {}'s result]\n{}\n",
            e.who,
            e.text.trim_end()
        ),
        "peer" => format!(
            "\n[{at} session {}'s message]\n{}\n",
            e.who,
            e.text.trim_end()
        ),
        "agent" => format!("\n[{at} you]\n{}\n", e.text.trim_end()),
        "cut" => "- stopped mid-way by Brigadier, not refused: redo it if still needed\n".into(),
        "stopped" => "- stopped by the user's Stop after any approval it had, not refused: it may have run, so check before redoing it\n".into(),
        "led" => "- stopped by your lead's stop after any approval it had, not refused: it may have run, so check before redoing it\n".into(),
        "error" => format!("- failed: {}\n", failure(&e.text)),
        _ if e.who.is_empty() => format!("- changed {}\n", e.files.join(", ")),
        _ => format!(
            "- {}: {}\n{}",
            e.who,
            head(e.text.lines().next().unwrap_or(""), 200),
            e.out
        ),
    }
}
