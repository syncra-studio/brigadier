//! The records' turns [repo-merge D86, D59; rev 2 §4.1], and how each ended.

use super::estimate::tokens;
use super::head;

/// One turn: the messages it took, the agent's words in it, and how it ended.
#[derive(Default)]
pub(super) struct Turn {
    pub took: Vec<String>,
    pub texts: Vec<String>,
    /// Its last text's entry, by index.
    pub answer: Option<usize>,
    /// done, cut, stopped or failed; empty while it runs.
    pub end: &'static str,
    /// `p.entries.len()` when this turn ended.
    pub end_idx: usize,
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
    end_idx: usize,
) {
    if let Some(t) = turns.last_mut().filter(|_| *running) {
        t.end = how;
        t.end_idx = end_idx;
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

/// Whether a step's command may have changed something: neither a look, a test nor a build.
pub(super) fn changes(item: &serde_json::Value) -> bool {
    let ran = [&item["command"], &item["input"]];
    let ran = ran.iter().find_map(|v| v.as_str()).unwrap_or("");
    let looks = |part: &String| {
        let mut words = part.split_whitespace();
        let prog = brigadier_frames::commands::basename(words.next().unwrap_or(""));
        match prog {
            "git" => {
                let mut sub = None;
                while let Some(w) = words.next() {
                    if matches!(w, "-C" | "-c") {
                        let _ = words.next();
                        continue;
                    }
                    if w.starts_with('-') {
                        continue;
                    }
                    sub = Some(w);
                    break;
                }
                match sub {
                    Some("diff") => !words.any(|w| w == "--output" || w.starts_with("--output=")),
                    Some(sub) => matches!(
                        sub,
                        "status"
                            | "log"
                            | "show"
                            | "blame"
                            | "rev-parse"
                            | "rev-list"
                            | "ls-files"
                            | "ls-tree"
                            | "grep"
                            | "describe"
                            | "merge-base"
                            | "cat-file"
                            | "shortlog"
                            | "show-ref"
                    ),
                    None => false,
                }
            }
            "sed" => {
                let args: Vec<&str> = words.collect();
                let quiet = args.iter().any(|w| {
                    *w == "--quiet"
                        || *w == "--silent"
                        || (w.starts_with('-') && !w.starts_with("--") && w.contains('n'))
                });
                let mutates = args.iter().any(|w| {
                    *w == "-i"
                        || w.starts_with("--in-place")
                        || *w == "-f"
                        || w.starts_with("--file")
                        || (w.starts_with('-') && !w.starts_with("--") && w.contains('i'))
                });
                quiet && !mutates
            }
            "brigadier" => words.next().is_some_and(|sub| {
                matches!(sub, "read" | "search" | "status" | "models" | "sessions")
            }),
            "find" => !words.any(|w| {
                matches!(
                    w,
                    "-delete"
                        | "-exec"
                        | "-execdir"
                        | "-ok"
                        | "-okdir"
                        | "-fls"
                        | "-fprint"
                        | "-fprint0"
                        | "-fprintf"
                )
            }),
            "fd" => !words.any(|w| {
                w == "--exec"
                    || w == "--exec-batch"
                    || w.starts_with("--exec=")
                    || w.starts_with("--exec-batch=")
                    || (w.starts_with('-')
                        && !w.starts_with("--")
                        && (w.contains('x') || w.contains('X')))
            }),
            "sort" => !words.any(|w| {
                w == "--output"
                    || w.starts_with("--output=")
                    || (w.starts_with('-') && !w.starts_with("--") && w.contains('o'))
            }),
            "rg" => !words.any(|w| w == "--pre" || w.starts_with("--pre=")),
            "cd" | "echo" | "printf" | "true" | "false" | "pwd" | "which" | "type" | "sleep"
            | "cut" | "tr" | "jq" | "diff" | "stat" | "du" | "df" | "ps" | "lsof" | "date"
            | "test" | "[" | "cat" | "head" | "tail" | "nl" | "bat" | "wc" | "ls" | "tree"
            | "eza" | "exa" | "grep" | "egrep" | "fgrep" | "ag" | "ack" | "file" | "realpath"
            | "readlink" | "dirname" | "basename" | "printenv" | "uname" | "whoami" | "id" | "" => {
                true
            }
            _ => false,
        }
    };
    match item["step"].as_str() {
        Some("edit") => true,
        Some("run") => {
            !crate::fold::runs::tests_or_builds(ran)
                && (brigadier_frames::commands::parts(ran)
                    .iter()
                    .any(|p| !p.writes.is_empty())
                    || !brigadier_frames::commands::programs(ran).iter().all(looks))
        }
        _ => false,
    }
}

/// Whether a step is strictly a read-only look (never a check, build, edit, or changing command):
/// used so a failing look (e.g. `grep` or `test` exiting 1, `ls` on a missing path) isn't listed
/// as an unsolved failure.
pub(super) fn is_look(item: &serde_json::Value) -> bool {
    let ran = [&item["command"], &item["input"]];
    let ran = ran.iter().find_map(|v| v.as_str()).unwrap_or("");
    match item["step"].as_str() {
        Some("read" | "search" | "list" | "glob" | "grep") => true,
        Some("run") => {
            brigadier_frames::commands::checks(ran).is_empty()
                && !crate::fold::runs::tests_or_builds(ran)
                && !changes(item)
        }
        _ => false,
    }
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
