//! The hand-off's state now by Brigadier's record [D19, V3s]: what the session left running, its own
//! workers, its work, and `## Next`, which opens with the user's newest words and their files. Each
//! fact is said in one of them only.

use super::open::{self, Standing};
use super::records::{key, when};
use super::text::{clock, fill, git, head};
use super::{Past, WORK, pointers};
use crate::{Spec, fold::Fold};
use serde_json::Value;

/// The most background jobs listed one by one; the rest are counted.
const JOBS: usize = 5;
/// The most files of the user's newest words listed; the rest are counted.
const FILES: usize = 20;

/// A result not yet given to the lead, whatever its log holds.
const UNSENT: [&str; 6] = ["written", "held", "quiet", "sent", "uncertain", "dropped"];

/// The first `max` characters of `s`, cut at a word.
pub(super) fn short(s: &str, max: usize) -> String {
    let cut = head(s, max);
    match cut.strip_suffix('…').and_then(|c| c.rsplit_once(' ')) {
        Some((words, _)) => format!("{words}…"),
        None => cut,
    }
}

/// The user's newest words, `#n (clock[, answering your question]): "…"; files: …`, and after an
/// answer, their newest message too `(at, formatted)`: with its reference first and whether any names a file.
pub(super) type Newest = (String, u64, String, Option<(String, String)>, bool);

pub(super) fn newest(spec: &Spec, p: &Past) -> Option<Newest> {
    let folder = crate::message::sent(&spec.dir);
    let quote = |at: &str, ts: u64, how: &str, text: &str, sent: &[String]| {
        let lines = text
            .lines()
            .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "));
        let words = short(
            &lines
                .filter(|l| !l.is_empty())
                .collect::<Vec<_>>()
                .join(" / "),
            200,
        );
        let mut files: Vec<String> = (sent.iter())
            .map(|f| folder.join(f).display().to_string())
            .collect();
        files.extend(crate::rules::paths(text).into_iter().map(String::from));
        let named = !files.is_empty();
        // A message naming hundreds is pointed at, not copied.
        let more = files.len().saturating_sub(FILES);
        files.truncate(FILES);
        let files = match (named, more) {
            (false, _) => "none".into(),
            (true, 0) => files.join(", "),
            (true, n) => format!("{}, and {n} more in #{at}", files.join(", ")),
        };
        (
            format!(
                "#{at} ({}{how}): \"{words}\"; files: {files}",
                clock(ts, p.end)
            ),
            named,
        )
    };
    let mine = (p.entries.iter()).rfind(|e| e.from == "user" && e.who.is_empty());
    let message = mine.map(|e| quote(&e.at, e.ts, "", &e.text, &e.sent));
    let answer = (p.answers.iter())
        .filter(|a| a.2.is_empty())
        .max_by_key(|a| a.3);
    match answer.filter(|a| mine.is_none_or(|e| a.3 > key(&e.at))) {
        Some(a) => {
            let ts = p.answered.get(&a.0).copied().unwrap_or(p.end);
            let (words, named) = quote(&a.0, ts, ", answering your question", &a.1, &[]);
            let named = named || message.as_ref().is_some_and(|m| m.1);
            let msg = mine.zip(message).map(|(e, (m, _))| (e.at.clone(), m));
            Some((a.0.clone(), ts, words, msg, named))
        }
        None => {
            let (words, named) = message?;
            Some((mine?.at.clone(), mine?.ts, words, None, named))
        }
    }
}

/// The turn that took the user's newest words (`at`) and was done: its last reply's reference.
pub(super) fn answered<'a>(p: &'a Past, at: &str) -> Option<&'a String> {
    let done = (p.turns.iter()).find(|t| t.end == "done" && t.took.iter().any(|t| t == at));
    done.and_then(|t| t.texts.last())
}

/// Where "since then" counts from: the end of the turn that answered the user's newest words,
/// as `Next` says, or those words themselves; its reference and time.
pub(super) fn since(spec: &Spec, p: &Past) -> Option<(String, u64)> {
    let (at, ts, ..) = newest(spec, p)?;
    let Some(end) = answered(p, &at) else {
        return Some((at, ts));
    };
    let ts = (p.entries.iter())
        .find(|e| e.at == *end)
        .map_or(ts, |e| e.ts);
    Some((end.clone(), ts))
}

/// `## Next` opens with the user's newest words, their files to open first [D19], then the old
/// to-do list to bring up to date, the workers it names by their own section [D61].
pub(super) fn next(spec: &Spec, f: &Fold, p: &Past) -> String {
    let mut out = newest(spec, p).map_or(String::new(), |(at, _, words, message, named)| {
        // A turn that took them and was done answered them: no step starts from them again.
        if let Some(last) = answered(p, &at) {
            let id = &spec.id;
            return format!("Your {id}#{last} answered the user's newest words, {words}. Don't answer them again.\n");
        }
        let message = message
            .filter(|(msg_at, _)| answered(p, msg_at).is_none())
            .map_or(String::new(), |(_, m)| format!("; their newest message is {m}"));
        let open = if named {
            " Open each file before you answer."
        } else {
            ""
        };
        format!("Start from the user's newest words, {words}{message}.{open}\n")
    });
    let steps = (f.plan.written.as_ref().and_then(Value::as_array)).map_or(&[][..], |s| s);
    let open = (steps.iter().filter(|s| s["status"] != "completed")).count();
    if open == 0 {
        return out;
    }
    out += &format!(
        "Your to-do list is the old conversation's (written{}; {} of {} open): bring it up to date by the state above before you go on.\n",
        pointers::written(p),
        open,
        steps.len()
    );
    out
}

/// One of the session's own workers as the state says it, its result's first line when one is
/// in: `before`, delivered before the user's newest words; `running`, its result still to come.
pub(super) struct Row {
    pub wid: String,
    pub title: String,
    pub words: String,
    pub said: String,
    pub before: bool,
    pub running: bool,
}

/// What the worker in `dir` does now that its records don't say: none when it only runs its first
/// turn or has no turn of the session's open.
/// shortcut: one whose new message still waits in its queue reads as done; read the queue if seen.
fn now(dir: &std::path::Path, back: bool) -> Option<&'static str> {
    let link = std::fs::read(dir.join("worker.json")).ok()?;
    let link: Value = serde_json::from_slice(&link).ok()?;
    if link["paused"] == true {
        return Some("paused");
    }
    let turn = crate::fold(dir, true).ok()?.fold.turn?;
    let told = |id: &str| (link["report"].as_array()).is_some_and(|r| r.iter().any(|t| t == id));
    if !told(&turn.id) && !turn.retry_of.as_deref().is_some_and(told) {
        return None;
    }
    if !brigadier_frames::lock_held(&dir.join("owner.lock")) {
        return (!back).then_some("cut off: its agent is gone");
    }
    let to = |who: &str| {
        turn.asks
            .values()
            .any(|a| a["to"].as_str().unwrap_or("") == who)
    };
    match () {
        _ if to("") => Some("waiting on the user"),
        _ if to("parent") => Some("waiting on your answer"),
        _ if turn.question.is_some() => Some("waiting on the user"),
        _ => back.then_some("running again"),
    }
}

/// The session's own workers, oldest first, and how many reviews reported to their workers.
pub(super) fn rows(spec: &Spec, f: &Fold, p: &Past) -> (Vec<Row>, usize) {
    let since = since(spec, p).map(|n| n.1);
    let (records, results) = (open::records(&spec.dir), open::results(&spec.dir));
    let record = |wid: &str| {
        records
            .iter()
            .find(|r| r["wid"] == wid)
            .unwrap_or(&Value::Null)
    };
    let mine = open::workers(&spec.dir, &p.entries);
    let back = |wid: &str| {
        mine.iter()
            .any(|(w, _, s)| w == wid && matches!(s, Standing::Back))
    };
    // Stopped with no turn of it reporting (a mockup's before Use) and none open since.
    let stopped = |wid: &str| {
        let dir = spec.dir.with_file_name(wid);
        let link = std::fs::read(dir.join("worker.json")).ok();
        let link: Option<Value> = link.and_then(|b| serde_json::from_slice(&b).ok());
        link.is_some_and(|l| l["last"]["how"] == "stopped")
            && crate::fold(&dir, true).is_ok_and(|f| f.fold.turn.is_none())
    };
    let at = |r: Option<&Value>, k: &str| clock(r.and_then(|r| r[k].as_u64()).unwrap_or(0), p.end);
    let (mut rows, mut reviews) = (vec![], 0);
    for (wid, title, s) in &mine {
        let (r, file) = (record(wid), open::newest(&results, wid));
        let res = file.map(|(_, x)| x);
        let (mut before, mut running) = (false, true);
        let words = match s {
            Standing::Reviewing(of) => format!("review of {of}: reports to it, not you; running"),
            Standing::Working if stopped(wid) => {
                running = false;
                "stopped; no result".into()
            }
            Standing::Working => format!(
                "{}; its result comes to you by itself",
                now(&spec.dir.with_file_name(wid), false).unwrap_or("running")
            ),
            Standing::Reviewed(by) if !back(by) => format!(
                "finished; its result comes after its review {by} (since {})",
                at(Some(record(by)), "at")
            ),
            Standing::Reviewed(by) => format!(
                "its review {by} sent it findings at {}; no result from it since",
                at(open::newest(&results, by).map(|(_, x)| x), "at")
            ),
            // A review of another worker reported to that worker, not to the session.
            Standing::Back if r["review"]["switch"] == true && r["review"]["of"].is_string() => {
                reviews += 1;
                continue;
            }
            Standing::Back => {
                let again = now(&spec.dir.with_file_name(wid), true);
                running = again.is_some();
                // Delivered only when the session's log holds the result, given and not held back;
                // or the lead's own `wait` took it, or its carrier message reached the agent: then
                // its record was rewritten at that moment.
                let after = res.and_then(|x| x["at"].as_u64()).unwrap_or(0);
                let state = res.map_or("", |x| x["state"].as_str().unwrap_or(""));
                let going = res.map_or("", |x| x["going"].as_str().unwrap_or(""));
                let logged = (p.entries.iter().rev())
                    .find(|e| e.from == "worker" && e.who == *wid && e.ts >= after)
                    .filter(|_| !UNSENT.contains(&state))
                    .map(|e| e.ts);
                let waited = state == "taken" && going.is_empty();
                let carried = matches!(state, "taken" | "quiet")
                    && f.cids.contains_key(going)
                    && open::settled(f, going, "") == Some("delivered");
                let took = file.filter(|_| waited || carried).and_then(|(name, _)| {
                    let file = std::fs::metadata(spec.dir.join("results").join(name)).ok()?;
                    let at = file
                        .modified()
                        .ok()?
                        .duration_since(std::time::UNIX_EPOCH)
                        .ok()?;
                    Some(at.as_millis() as u64)
                });
                // How it ended, not only that it did (issue 3).
                let how = res.map_or("finished", |x| {
                    open::ended(&spec.dir.with_file_name(wid), x)
                });
                let last = match (logged.or(took), res) {
                    (Some(ts), _) => {
                        before = since.is_none_or(|n| ts < n);
                        format!("{how}, result delivered to you at {}", clock(ts, p.end))
                    }
                    (None, Some(x)) => format!(
                        "{how} at {}; result {}, not delivered to you (`brigadier read {wid}`)",
                        at(Some(x), "end"),
                        if matches!(state, "uncertain" | "dropped") {
                            state
                        } else {
                            "written"
                        }
                    ),
                    (None, None) => {
                        format!("{}, no result", r["state"].as_str().unwrap_or("ended"))
                    }
                };
                match again {
                    Some(now) => {
                        format!("{now}; its next result comes to you by itself; before: {last}")
                    }
                    None => last,
                }
            }
        };
        // What it found: its last message's first line, past the report's header; never a permission ask on a running worker.
        let said = res
            .filter(|x| !running && x["how"] != "asks")
            .and_then(|x| x["text"].as_str())
            .unwrap_or("");
        let said = said
            .split_once("Its words:\n")
            .or_else(|| said.split_once("Its last message:\n"))
            .map_or(said, |(_, m)| m);
        let said = said.lines().map(str::trim).find(|l| !l.is_empty());
        rows.push(Row {
            wid: wid.clone(),
            title: title.clone(),
            words,
            said: said.unwrap_or("").into(),
            before,
            running,
        });
    }
    (rows, reviews)
}

pub(super) fn section(spec: &Spec, f: &Fold, p: &Past) -> String {
    let mut out = format!(
        "\n## State now (from Brigadier's record, {})\n",
        when(p.end)
    );
    out += &running(spec, f, p);

    // A written one is shown whole in its own section.
    let written = f.plan.written.as_ref().and_then(Value::as_array);
    if written.is_none_or(|s| s.is_empty()) {
        out += "- Your to-do list: none\n";
    }
    out
}

/// What it left running: its own background jobs, and the user's `!` commands.
pub(super) fn running(spec: &Spec, f: &Fold, p: &Past) -> String {
    let jobs = open::jobs(spec, f);
    let mut listed: Vec<String> = jobs
        .iter()
        .take(JOBS)
        .map(|j| open::job(j, p.end))
        .collect();
    if jobs.len() > JOBS {
        listed.push(format!("and {} more", jobs.len() - JOBS));
    }
    let listed = if listed.is_empty() {
        "none".into()
    } else {
        listed.join("; ")
    };
    let mut out = format!("- Your own background jobs still running: {listed}\n");
    let all = open::commands(spec);
    let mut commands: Vec<String> = (all.iter().take(JOBS))
        .map(|(line, t)| format!("`{line}` (`brigadier terminal read {t}`)"))
        .collect();
    if all.len() > JOBS {
        commands.push(format!("and {} more", all.len() - JOBS));
    }
    if !commands.is_empty() {
        out += &format!(
            "- The user's `!` commands still running, each telling you when it ends: {}\n",
            commands.join("; ")
        );
    }
    out
}

/// The work's state: branch, uncommitted files, and with `commits` the last ones and the files this
/// conversation touched (else they have a section of their own), under `was` too, a fork's source
/// folder; and the branch, empty outside a git checkout.
/// The other repos come apart, bounded by their own count, so they never push this one's out.
pub(super) fn work(
    spec: &Spec,
    p: &Past,
    was: Option<&str>,
    commits: bool,
) -> (String, String, String) {
    let cwd = spec.cwd.as_str();
    let mut work = String::new();
    let branch = git(cwd, &["rev-parse", "--abbrev-ref", "HEAD"]);
    if !branch.is_empty() {
        work += &format!("Branch: {branch}\n");
        let dirty = git(cwd, &["status", "--porcelain"]);
        if !dirty.is_empty() {
            // How much each tracked file's edits add and take, by its path.
            let stat = git(
                cwd,
                &[
                    "diff",
                    "--numstat",
                    "--no-ext-diff",
                    "--no-textconv",
                    "HEAD",
                ],
            );
            let edits: std::collections::HashMap<&str, String> = (stat.lines())
                .filter_map(|l| l.split_once('\t'))
                .filter_map(|(a, rest)| Some((a, rest.split_once('\t')?)))
                .map(|(add, (cut, path))| (path, format!(" +{add} -{cut}")))
                .collect();
            let edit = |l: &str| {
                let path = l.get(3..).unwrap_or("").trim_matches('"');
                edits.get(path).cloned().unwrap_or_default()
            };
            work += &format!(
                "Uncommitted:\n{}",
                fill(
                    dirty.lines().map(|l| format!("  {l}{}\n", edit(l))),
                    WORK / 2,
                    "`git status`"
                )
            );
        }
        if commits {
            work += &format!("Last commits:\n{}\n", git(cwd, &["log", "--oneline", "-5"]));
        }
    }
    let since = p.starts.last().map(|(at, _)| at.as_str());
    let from_here = since
        .and_then(|s| p.entries.iter().position(|e| e.at == s))
        .unwrap_or(0);
    let mut touched: Vec<&str> = vec![];
    for e in p.entries[from_here..].iter().rev().filter(|_| commits) {
        for file in &e.files {
            let base = [Some(spec.cwd.as_str()), was];
            let rel = base
                .into_iter()
                .flatten()
                .find_map(|b| file.strip_prefix(b)?.strip_prefix('/'));
            let file = rel.unwrap_or(file);
            if touched.len() < 15 && !touched.contains(&file) {
                touched.push(file);
            }
        }
    }
    if !touched.is_empty() {
        work += &format!(
            "Files touched lately, newest first: {}\n",
            touched.join(", ")
        );
    }
    (work, super::repos::others(spec, p, was), branch)
}
