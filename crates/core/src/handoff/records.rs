//! The records' turns [repo-merge D86, D59; rev 2 §4.1], and how each ended.

use super::estimate::tokens;
use super::head;

/// One turn: the messages it took, the agent's words in it, and how it ended.
#[derive(Default)]
pub(super) struct Turn {
    pub took: Vec<String>,
    pub texts: Vec<String>,
    /// Its last real reply's entry, by index (never blank or `NO_REPLY`).
    pub answer: Option<usize>,
    /// Its turn-ending real reply (non-commentary, non-NO_REPLY, with no tool call after it).
    pub reply: Option<usize>,
    /// True when the turn's last agent text was `NO_REPLY` (or `unanswered`).
    pub ended_silent: bool,
    /// done, cut, stopped or failed; empty while it runs.
    pub end: &'static str,
    /// Who stopped/cut the turn, or why it failed, when on record.
    pub by: String,
    /// `p.entries.len()` when this turn ended.
    pub end_idx: usize,
}

/// Whether `e` is a real agent reply with words the user or lead sees (not blank or `NO_REPLY`).
pub(super) fn real_reply(e: &crate::archive::Entry) -> bool {
    e.from == "agent" && !crate::fold::no_words(&e.text)
}

/// Records an agent text entry on the open turn, distinguishing turn-ending replies from
/// commentary and silent `NO_REPLY`.
pub(super) fn on_agent(
    turns: &mut Vec<Turn>,
    waiting: &mut Vec<String>,
    running: &mut bool,
    entry: Option<&crate::archive::Entry>,
    item: &serde_json::Value,
    at: &str,
    entry_idx: usize,
) {
    begin(turns, waiting, running);
    let commentary = item["commentary"] == true;
    if entry.is_some_and(real_reply) {
        if let Some(t) = turns.last_mut() {
            t.texts.push(at.into());
            t.answer = Some(entry_idx);
            if !commentary {
                t.reply = Some(entry_idx);
                t.ended_silent = false;
            }
        }
    } else if entry.is_some_and(|e| crate::fold::no_words(&e.text))
        && let Some(t) = turns.last_mut()
    {
        t.reply = None;
        t.ended_silent = true;
    }
}

/// Clears `reply` when a top-level tool starts (prior text was mid-turn) or marks silent on `unanswered`.
pub(super) fn on_turn_event(turns: &mut [Turn], kind: &str, top_level: bool) {
    if let Some(t) = turns.last_mut() {
        if kind == "tool" && top_level {
            t.reply = None;
        } else if kind == "unanswered" {
            t.reply = None;
            t.ended_silent = true;
        }
    }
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

/// The running turn ends `how` (with optional actor/cause `by`); if cut or failed (e.g. a limit),
/// its inputs are held in `carried` so the carry-on turn that finishes them counts as taking them.
pub(super) fn end(
    turns: &mut [Turn],
    running: &mut bool,
    how: &'static str,
    by: &str,
    carried: &mut Vec<String>,
    end_idx: usize,
) {
    if let Some(t) = turns.last_mut().filter(|_| *running) {
        t.end = how;
        t.by = by.to_string();
        t.end_idx = end_idx;
        if how != "done" {
            t.reply = None;
        }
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
            || item["cid"].as_str().is_some_and(|c| c.starts_with("rb-"))
            || matches!(
                item["switch"]["why"].as_str(),
                Some("limited" | "cut" | "switched")
            ))
    {
        waiting.extend(std::mem::take(carried));
    }
}

/// Withdrawn inbox messages by command id and by log frame reference (`at`), shared across
/// skeleton, Regime 1, and Regime 2 so deleted/edited queued messages never resurface anywhere.
#[derive(Default)]
pub(crate) struct Withdrawn {
    pub(crate) cids: std::collections::HashSet<String>,
    pub(crate) ats: std::collections::HashSet<String>,
}

/// The messages the user deleted or took back while they waited in their agent's own inbox, by
/// command id and frame reference: no request any more. Its cancel comes between the change they
/// asked for and that change's own reply, which says it worked; one a Stop cancelled or its agent
/// refused has no such change, or one that failed, and stays.
pub(crate) fn withdrawn(dir: &std::path::Path) -> std::io::Result<Withdrawn> {
    // Each change still unanswered: its message, and whether that one's error came meanwhile.
    let mut asked = std::collections::HashMap::<String, (String, bool)>::new();
    let mut cid_at = std::collections::HashMap::<String, Vec<String>>::new();
    let mut gone = Withdrawn::default();
    crate::archive::each(dir, |item, at| {
        let s = |v: &serde_json::Value| v.as_str().unwrap_or("").to_string();
        if item["kind"] == "input" {
            if item["control"]["kind"] == "inbox" {
                asked.insert(s(&item["cid"]), (s(&item["control"]["of"]), false));
            } else {
                let cid = s(&item["cid"]);
                if !cid.is_empty() {
                    cid_at.entry(cid).or_default().push(at);
                }
            }
        } else if item["kind"] == "reply" {
            let (id, failed) = (s(&item["id"]), item["error"].is_string());
            match asked.remove(&id) {
                Some((of, true)) if !failed => {
                    if !of.is_empty() {
                        if let Some(ats) = cid_at.get(&of) {
                            gone.ats.extend(ats.iter().cloned());
                        }
                        gone.cids.insert(of);
                    }
                }
                None if failed => {
                    for (_, cancelled) in asked.values_mut().filter(|(of, _)| *of == id) {
                        *cancelled = true;
                    }
                }
                _ => {}
            }
        }
    })?;
    Ok(gone)
}

/// How a frame that isn't its CLI's end ends the running turn, as the fold closes it: `(how, by)`.
pub(super) fn ended(
    item: &serde_json::Value,
    agent: &(Option<i64>, String),
) -> Option<(&'static str, String)> {
    let per_turn = || crate::adapters::get(&agent.1).is_some_and(|a| a.per_turn());
    let s = |k: &str| item[k].as_str().unwrap_or("").to_string();
    Some(match item["kind"].as_str()? {
        "stopped"
            if matches!(
                item["by"].as_str(),
                None | Some("" | "user" | "pause" | "lead")
            ) =>
        {
            ("stopped", s("by"))
        }
        "stopped" => ("cut", s("by")),
        "exited" if item["pid"].as_i64() != agent.0 => return None,
        "exited" if per_turn() && item["code"] == 0 => ("done", String::new()),
        "exited" => ("failed", "process exited".into()),
        "limited" => ("failed", "usage limit".into()),
        "sign_in" => ("failed", "sign-in required".into()),
        "unresumable" => ("failed", "unresumable".into()),
        "note"
            if matches!(
                item["event"].as_str(),
                Some("interrupted" | "owner_started")
            ) =>
        {
            ("failed", s("event"))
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

/// A finished step's last output lines on one line (`(shown, was_cut)`), bounded to ~200 chars so
/// a non-own-exit check can show its real tail without claiming "passed".
pub(super) fn output_tail(o: &str) -> (String, bool) {
    let lines: Vec<&str> = o.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let keep = lines.len().min(4);
    let tail_lines = &lines[lines.len() - keep..];
    let joined = tail_lines.join(" | ");
    let clipped = super::text::snap_tail(&joined, 200);
    let cut = lines.len() > keep || clipped.len() < joined.len();
    (clipped.to_string(), cut)
}

/// A finished step's output for `e.out`: whole where short, else its size, reference and end.
pub(super) fn tool_out(id: &str, at: &str, o: &str) -> String {
    let end = super::tail(o, 300);
    let whole = end.len() == o.len();
    let end = end.replace('\n', "\n    ");
    if whole {
        return format!("  returned:\n    {end}\n");
    }
    format!(
        "  returned {} lines, {} chars; whole output: `brigadier read {id}#{at}`\n  it ends:\n    …{end}\n",
        o.lines().count(),
        o.chars().count(),
    )
}

/// How a subagent's answer opens in `e.out`.
pub(super) const ANSWERED: &str = "answered: ";

/// A finished subagent's answer for `e.out`, on one line: whole up to 1,000 characters, else its
/// start and end.
pub(super) fn answer(o: &str) -> String {
    let o = o.split_whitespace().collect::<Vec<_>>().join(" ");
    match o.chars().count() > 1_000 {
        true => format!("{ANSWERED}{} …{}", head(&o, 700), super::tail(&o, 300)),
        false => format!("{ANSWERED}{o}"),
    }
}

/// What a failed step's output says went wrong, on one line: finds the actual error line rather
/// than grabbing normal stdout or JSON data lines before it.
pub(super) fn failure(text: &str) -> String {
    let frame = |l: &str| {
        let low = l.to_lowercase();
        let code = low.trim_end_matches(|c: char| c == '.' || c.is_ascii_digit());
        low.ends_with(':')
            || code.ends_with(" code ")
            || low.starts_with("duration: ")
            || low.contains("output was truncated")
    };
    let looks_like_data = |l: &str| {
        if l.starts_with('[') || l.contains("[{\"") || l.contains("\":{\"") {
            return true;
        }
        if l.starts_with('{') {
            let low = l.to_lowercase();
            let err_obj = l.len() <= 200
                && low.contains("\"error\"")
                && !low.contains("\"error\":null")
                && !low.contains("\"error\": null")
                && !low.contains("\"error\":\"none\"")
                && !low.contains("\"error\": \"none\"");
            return !err_obj;
        }
        false
    };
    let prefix_low = |l: &str| l[..l.floor_char_boundary(120)].to_lowercase();
    let generic_summary = |low: &str| {
        low.starts_with("traceback (most recent call last)")
            || low.starts_with("error: could not compile ")
            || low.starts_with("error: aborting due to ")
    };
    let strong = |l: &&str| {
        if looks_like_data(l) {
            return false;
        }
        let low = prefix_low(l);
        [
            "error:",
            "error[",
            "fatal:",
            "panicked at",
            "panic:",
            "syntaxerror",
            "typeerror",
            "valueerror",
            "nameerror",
            "keyerror",
            "attributeerror",
            "filenotfounderror",
            "permissionerror",
            "modulenotfounderror",
            "importerror",
            "runtimeerror",
            "oserror",
            "assertionerror",
            "referenceerror",
            "rangeerror",
            "exception:",
            "command not found",
            "no such file",
            "permission denied",
            "operation not permitted",
            "failed to ",
            "cannot ",
            "can't ",
            "not recognized",
            "stderr:",
            "segmentation fault",
        ]
        .iter()
        .any(|w| low.contains(w))
    };
    let weak = |l: &&str| {
        if looks_like_data(l) {
            return false;
        }
        let low = prefix_low(l);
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
            "invalid",
            "refused",
            "timed out",
        ]
        .iter()
        .any(|w| low.contains(w))
    };
    let all: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let first = all.first().copied().unwrap_or("");
    let body: Vec<&str> = all.iter().copied().filter(|l| !frame(l)).collect();
    let picked = body
        .iter()
        .rev()
        .find(|l| strong(l) && !generic_summary(&prefix_low(l)))
        .or_else(|| body.iter().find(|l| strong(l)))
        .or_else(|| body.iter().rev().find(|l| weak(l)))
        .or_else(|| body.iter().rev().find(|l| !looks_like_data(l)))
        .copied();
    if frame(first) {
        match picked {
            Some(why) => format!(
                "{}: {}",
                head(first, 60).trim_end_matches(['.', ':']),
                head(why, 200)
            ),
            None => head(first, 200),
        }
    } else {
        head(picked.unwrap_or(first), 200)
    }
}
