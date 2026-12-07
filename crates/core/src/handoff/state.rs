//! The hand-off's first section, the state now by Brigadier's record [D19, V3s]: the user's newest
//! words and their files, the session's own workers, what it left running, and its to-do list.
//! It holds every fact the old Open list did.

use super::open::{self, Standing};
use super::records::{key, when};
use super::text::{clock, fill, git, head};
use super::{Past, WORK, pointers};
use crate::{Spec, fold::Fold};
use serde_json::Value;
use std::path::Path;

/// The most background jobs listed one by one; the rest are counted.
const JOBS: usize = 5;
/// The most files of the user's newest words listed; the rest are counted.
const FILES: usize = 20;
/// The most other repos listed, and folders looked at for them (proposed): each costs git calls.
const REPOS: usize = 6;
const FOLDERS: usize = 64;
const WORKERS: usize = 8;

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
/// answer, their newest message too: with its reference first and whether any names a file.
pub(super) type Newest = (String, u64, String, Option<String>, bool);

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
        // Said twice, in State and Next: a message naming hundreds is pointed at, not copied.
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
            Some((a.0.clone(), ts, words, message.map(|m| m.0), named))
        }
        None => {
            let (words, named) = message?;
            Some((mine?.at.clone(), mine?.ts, words, None, named))
        }
    }
}

/// The turn that took the user's newest words (`at`) and was done: its last reply's reference.
fn answered<'a>(p: &'a Past, at: &str) -> Option<&'a String> {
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
/// to-do list to bring up to date, with the workers it names that have finished since [D61].
pub(super) fn next(spec: &Spec, f: &Fold, p: &Past) -> String {
    let mut out = newest(spec, p).map_or(String::new(), |(at, _, words, message, named)| {
        // A turn that took them and was done answered them: no step starts from them again.
        if let Some(last) = answered(p, &at) {
            let id = &spec.id;
            return format!("Your {id}#{last} answered the user's newest words, {words}. Don't answer them again.\n");
        }
        let message = message.map_or(String::new(), |m| format!("; their newest message is {m}"));
        let open = if named {
            " Open each file before you answer."
        } else {
            ""
        };
        format!("Start from the user's newest words, {words}{message}.{open}\n")
    });
    let steps = (f.plan.written.as_ref().and_then(Value::as_array)).map_or(&[][..], |s| s);
    let open: Vec<&str> = (steps.iter().filter(|s| s["status"] != "completed"))
        .filter_map(|s| s["text"].as_str())
        .collect();
    if open.is_empty() {
        return out;
    }
    // Ended: back with a result that isn't a question or a hold, said as it ended; one in review
    // isn't done.
    let results = open::results(&spec.dir);
    let ended = |w: &str| {
        let r = open::newest(&results, w)
            .map(|(_, r)| r)
            .filter(|r| r["how"] != "asks");
        r.map(|r| format!("{w} ({})", open::ended(&spec.dir.with_file_name(w), r)))
    };
    let done: Vec<String> = (open::workers(&spec.dir, &p.entries).into_iter())
        .filter(|(w, ..)| open.iter().any(|t| t.contains(w.as_str())))
        .filter(|(_, _, s)| matches!(s, Standing::Back))
        .filter_map(|(w, ..)| ended(&w))
        .collect();
    let done = match done.as_slice() {
        [] => String::new(),
        [w] => format!(", and {w}, which it names, has ended"),
        [rest @ .., last] => format!(
            ", and {} and {last}, which it names, have ended",
            rest.join(", ")
        ),
    };
    out += &format!(
        "Your to-do list is the old conversation's (written{}; {} of {} open){done}: bring it up to date before you go on.\n",
        pointers::written(p),
        open.len(),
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
            Standing::Working => "running; its result comes to you by itself".into(),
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
                running = false;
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
                match (logged.or(took), res) {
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
                }
            }
        };
        // What it found: its last message's first line, past the report's header.
        let said = res.and_then(|x| x["text"].as_str()).unwrap_or("");
        let said = said
            .split_once("Its last message:\n")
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
    if let Some((_, _, words, message, _)) = &newest(spec, p) {
        let message = message
            .as_ref()
            .map_or(String::new(), |m| format!(". Newest message: {m}"));
        out += &format!("- Newest from the user: {words}{message}\n");
    }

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
    out += &format!("- Your own background jobs still running: {listed}\n");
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

    let steps = f
        .plan
        .written
        .as_ref()
        .and_then(Value::as_array)
        .filter(|s| !s.is_empty());
    out += &match steps {
        Some(steps) => format!(
            "- Your to-do list: written{}; {} of {} items not completed\n",
            pointers::written(p),
            steps.iter().filter(|s| s["status"] != "completed").count(),
            steps.len()
        ),
        None => "- Your to-do list: none\n".into(),
    };
    out
}

/// The work's state: branch, uncommitted files, last commits, files this conversation touched,
/// under `was` too, a fork's source folder; and the branch, empty outside a git checkout.
pub(super) fn work(spec: &Spec, p: &Past, was: Option<&str>) -> (String, String) {
    let cwd = spec.cwd.as_str();
    let mut work = String::new();
    let branch = git(cwd, &["rev-parse", "--abbrev-ref", "HEAD"]);
    if !branch.is_empty() {
        work += &format!("Branch: {branch}\n");
        let dirty = git(cwd, &["status", "--porcelain"]);
        if !dirty.is_empty() {
            work += &format!(
                "Uncommitted:\n{}",
                fill(
                    dirty.lines().map(|l| format!("  {l}\n")),
                    WORK / 2,
                    "`git status`"
                )
            );
        }
        work += &format!("Last commits:\n{}\n", git(cwd, &["log", "--oneline", "-5"]));
    }
    let since = p.starts.last().map(|(at, _)| at.as_str());
    let from_here = since
        .and_then(|s| p.entries.iter().position(|e| e.at == s))
        .unwrap_or(0);
    let mut touched: Vec<&str> = vec![];
    for e in p.entries[from_here..].iter().rev() {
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
    work += &others(spec, p, was);
    (work, branch)
}

/// The paths a step names: the files it changed, and each absolute or home path in its input,
/// as a command's `cd` or `git -C` gives one.
fn named(e: &crate::archive::Entry) -> Vec<String> {
    let home = std::env::var("HOME").unwrap_or_default();
    let words = (e.from == "tool")
        .then(|| e.text.split_whitespace())
        .into_iter()
        .flatten();
    let words = words.map(|w| w.trim_matches(|c: char| "'\"`;&|()<>,".contains(c)));
    let words = words.filter_map(|w| match w.strip_prefix("~/") {
        Some(rest) if !home.is_empty() => Some(format!("{home}/{rest}")),
        _ => w.starts_with('/').then(|| w.to_string()),
    });
    e.files.iter().cloned().chain(words).collect()
}

/// Other repos the session worked in (issue 7): the roots of the files its steps named outside
/// its folder, and the folders its workers run in outside their own worktree, each with its
/// branch and what isn't committed or pushed. Checkouts of the session's own repo are not others.
fn others(spec: &Spec, p: &Past, was: Option<&str>) -> String {
    let common = |dir: &str| {
        git(
            dir,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )
    };
    let mine = common(&spec.cwd);
    let inside = |f: &str, base: &str| Path::new(f).starts_with(base);
    let mut folders: Vec<String> = vec![];
    let mut add = |dir: &Path| {
        // The nearest folder still on disk.
        let dir = dir
            .ancestors()
            .find(|d| d.is_dir())
            .map(|d| d.display().to_string());
        if let Some(d) = dir.filter(|d| !folders.contains(d) && folders.len() < FOLDERS) {
            folders.push(d);
        }
    };
    // Sessions' own worktrees are their workers', each on its own line already.
    let sessions = spec
        .dir
        .parent()
        .map_or(String::new(), |d| d.display().to_string());
    let elsewhere = |f: &str, cwd: &str| {
        f.starts_with('/') && !inside(f, cwd) && (sessions.is_empty() || !inside(f, &sessions))
    };
    let mut files: Vec<String> = (p.entries.iter().rev().flat_map(named))
        .filter(|f| elsewhere(f, &spec.cwd) && was.is_none_or(|w| !inside(f, w)))
        .collect();
    // The newest workers' folders and the files their steps named outside them: reading each
    // one's record costs, so only the newest few (proposed).
    let mut records = open::records(&spec.dir);
    records.reverse();
    for r in records.iter().take(WORKERS) {
        let dir = spec.dir.with_file_name(r["wid"].as_str().unwrap_or(""));
        let link = std::fs::read(dir.join("session.json")).ok();
        let link: Value = link
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let cwd = link["cwd"].as_str().unwrap_or("");
        if !cwd.is_empty() && elsewhere(cwd, &dir.display().to_string()) {
            add(Path::new(cwd));
        }
        let _ = crate::archive::each(&dir, |item, at| {
            let theirs = crate::archive::entry(item, at).map_or(vec![], |e| named(&e));
            files.extend(theirs.into_iter().filter(|f| elsewhere(f, cwd)));
        });
    }
    for f in &files {
        add(Path::new(f));
    }
    let mut roots: Vec<String> = vec![];
    for dir in &folders {
        let root = git(dir, &["rev-parse", "--show-toplevel"]);
        if !root.is_empty() && !roots.contains(&root) && (mine.is_empty() || common(&root) != mine)
        {
            roots.push(root);
        }
    }
    // Only one with work left: nothing to say of a repo only read.
    let lines = roots.iter().filter_map(|root| {
        let dirty = git(root, &["status", "--porcelain"]).lines().count();
        let ahead = git(root, &["rev-list", "--count", "HEAD", "--not", "--remotes"]);
        let branch = git(root, &["rev-parse", "--abbrev-ref", "HEAD"]);
        (dirty > 0 || ahead.parse().unwrap_or(0) > 0)
            .then(|| format!("- {root}: branch {branch}, {dirty} uncommitted, {ahead} unpushed\n"))
    });
    let lines: String = lines.take(REPOS).collect();
    match lines.is_empty() {
        true => lines,
        false => format!(
            "Other repos you or your workers worked in, with work not committed or pushed:\n{lines}"
        ),
    }
}
