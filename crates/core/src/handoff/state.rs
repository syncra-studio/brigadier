//! The hand-off's state now by Brigadier's record [D19, V3s]: what the session left running, its own
//! workers, its work, and `## Next`, which opens with the user's newest words and their files. Each
//! fact is said in one of them only.

use super::open::{self, Standing};
use super::records::key;
use super::text::{clock, fill, git, head};
use super::{Past, WORK, pointers};
use crate::{Spec, fold::Fold};
use serde_json::Value;

/// The most files of the user's newest words listed; the rest are counted.
const FILES: usize = 20;
/// Pasted attachment size above which newest words show typed text + inline read pointer.
const PASTE_SOFT: usize = 1_200;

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

/// The user's (or lead's) newest words WHOLE (never cut at 200 chars), plus files and whether
/// already answered.
pub(super) struct Newest {
    pub at: String,
    pub words: String,
    pub message: Option<(String, String)>,
    pub named: bool,
}

pub(super) fn newest(spec: &Spec, p: &Past) -> Option<Newest> {
    let id = spec.id.as_str();
    let folder = crate::message::sent(&spec.dir);
    let quote = |at: &str, ts: u64, how: &str, typed: &str, full: &str, sent: &[String]| {
        let raw = if full.chars().count() > typed.chars().count() + PASTE_SOFT {
            let extra = full.chars().count().saturating_sub(typed.chars().count());
            let base = typed.trim();
            if base.is_empty() {
                format!(
                    "{} ...[pasted text truncated ({extra} chars); full: `brigadier read {id}#{at}`]",
                    head(full.trim(), PASTE_SOFT).trim_end_matches('…')
                )
            } else {
                format!(
                    "{base} ...[pasted text truncated ({extra} chars); full: `brigadier read {id}#{at}`]"
                )
            }
        } else {
            full.trim().to_string()
        };
        let mut files: Vec<String> = (sent.iter())
            .map(|f| folder.join(f).display().to_string())
            .collect();
        files.extend(crate::rules::paths(full).into_iter().map(String::from));
        let named = !files.is_empty();
        let more = files.len().saturating_sub(FILES);
        files.truncate(FILES);
        let files = match (named, more) {
            (false, _) => "none".into(),
            (true, 0) => files.join(", "),
            (true, n) => format!("{}, and {n} more in #{at}", files.join(", ")),
        };
        (
            format!(
                "#{at} ({}{how}):\n{raw}\n(files: {files})",
                clock(ts, p.end)
            ),
            named,
        )
    };
    let lead = super::note::lead(spec);
    let mine = p.entries.iter().enumerate().rfind(|(_, e)| {
        (e.from == "user" && e.who.is_empty())
            || (e.from == "peer" && lead.as_deref().is_some_and(|l| l == e.who))
    });
    let message = mine.map(|(orig_idx, e)| {
        let full = crate::archive::words(&spec.dir, e, usize::MAX);
        let (typed, body, mut how) = if e.from == "peer" {
            (
                super::skeleton::peer_body(&e.who, &e.text),
                super::skeleton::peer_body(&e.who, &full),
                ", from your lead".to_string(),
            )
        } else {
            (e.text.clone(), full, String::new())
        };
        if body.trim().chars().count() <= 80
            && e.sent.is_empty()
            && e.pasted.is_empty()
            && let Some(prev) = p.entries[..orig_idx]
                .iter()
                .rev()
                .take_while(|x| !matches!(x.from, "user" | "peer"))
                .find(|x| x.from == "agent" && !x.text.trim().is_empty())
        {
            let flat = prev.text.split_whitespace().collect::<Vec<_>>().join(" ");
            let q = if flat.chars().count() <= 240 {
                flat
            } else {
                format!("…{}", super::text::snap_tail(&flat, 240))
            };
            how += &format!(", in reply to #{}: \"{q}\"", prev.at);
        }
        quote(&e.at, e.ts, &how, &typed, &body, &e.sent)
    });
    let mine = mine.map(|(_, e)| e);
    let answer = (p.answers.iter())
        .filter(|a| a.2.is_empty())
        .max_by_key(|a| a.3);
    match answer.filter(|a| mine.is_none_or(|e| a.3 > key(&e.at))) {
        Some(a) => {
            let ts = p.answered.get(&a.0).copied().unwrap_or(p.end);
            let (words, named) = quote(&a.0, ts, ", answering your question", &a.1, &a.1, &[]);
            let named = named || message.as_ref().is_some_and(|m| m.1);
            let msg = mine.zip(message).map(|(e, (m, _))| (e.at.clone(), m));
            Some(Newest {
                at: a.0.clone(),
                words,
                message: msg,
                named,
            })
        }
        None => {
            let (words, named) = message?;
            Some(Newest {
                at: mine?.at.clone(),
                words,
                message: None,
                named,
            })
        }
    }
}

/// The turn that took the user's newest words (`at`) and was done: its last reply's reference.
pub(super) fn answered<'a>(p: &'a Past, at: &str) -> Option<&'a String> {
    let done = (p.turns.iter()).find(|t| t.end == "done" && t.took.iter().any(|t| t == at));
    done.and_then(|t| t.texts.last())
}

/// Brief status line in `## Next` referencing the full newest request already shown at the top,
/// plus to-do staleness reminder when open items exist.
pub(super) fn next(spec: &Spec, f: &Fold, p: &Past, moved: bool) -> String {
    let mut out = newest(spec, p).map_or(String::new(), |n| {
        let id = &spec.id;
        if let Some(last) = answered(p, &n.at) {
            return format!(
                "Your {id}#{last} already answered the newest words ({id}#{}, shown above). Don't answer them again.\n",
                n.at
            );
        }
        let open = if n.named {
            " Open each named file before you answer."
        } else {
            ""
        };
        let lead = match moved && p.turns.iter().any(|t| t.took.contains(&n.at)) {
            true => "The agent before you already began on the newest words",
            false => "Start from the newest words",
        };
        format!("{lead} ({id}#{}, shown whole at the top).{open}\n", n.at)
    });
    let steps = (f.plan.written.as_ref().and_then(Value::as_array)).map_or(&[][..], |s| s);
    let open = (steps.iter().filter(|s| s["status"] != "completed")).count();
    if open == 0 {
        return out;
    }
    out += &format!(
        "Your to-do list is the old conversation's (written{}; {} of {} open): bring it up to date by the state below before you go on.\n",
        pointers::written(p),
        open,
        steps.len()
    );
    out
}

/// One of the session's own workers as the state says it, its result's first lines when one is
/// in: `running`, its result still to come; `undelivered`, finished but result not yet delivered;
/// `open_reason`, non-empty when a delivered finished worker still needs attention (check failed,
/// not merged, cut off, failed, limit, context full, refused).
pub(super) struct Row {
    pub wid: String,
    pub title: String,
    pub words: String,
    pub said: String,
    pub running: bool,
    pub undelivered: bool,
    pub open_reason: String,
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
    let mut clean_finished = std::collections::HashSet::new();
    for (wid, title, s) in &mine {
        let (r, file) = (record(wid), open::newest(&results, wid));
        let res = file.map(|(_, x)| x);
        let dir = spec.dir.with_file_name(wid);
        let mut running = true;
        let mut ended_how = "";
        let words = match s {
            Standing::Reviewing(of) => format!("review of {of}: reports to it, not you; running"),
            Standing::Working if stopped(wid) => {
                running = false;
                "stopped; no result".into()
            }
            Standing::Working => format!(
                "{}; its result comes to you by itself",
                now(&dir, false).unwrap_or("running")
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
                let again = now(&dir, true);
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
                let how = res.map_or("finished", |x| open::ended(&dir, x));
                ended_how = how;
                let last = match (logged.or(took), res) {
                    (Some(ts), _) => {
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
        // What it found: up to 3 lines of its last message (past header & without footer noise),
        // so 2-line errors like `error[...] / --> file:line` keep their location; never an ask.
        let said_raw = res
            .filter(|x| !running && x["how"] != "asks")
            .and_then(|x| x["text"].as_str())
            .unwrap_or("");
        let said_body = said_raw
            .split_once("Its words:\n")
            .or_else(|| said_raw.split_once("Its last message:\n"))
            .map_or(said_raw, |(_, m)| m);
        let said = super::skeleton::strip_worker_boilerplate(said_body)
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .take(3)
            .collect::<Vec<_>>()
            .join(" ");
        let undelivered = !running && words.contains("not delivered to you");
        let reason = if !running && !undelivered && matches!(s, Standing::Back) {
            let r_str = open::open_reason(&dir, ended_how, res, r["state"].as_str().unwrap_or(""));
            if r_str.is_empty() && ended_how == "finished" {
                clean_finished.insert(wid.clone());
            }
            r_str
        } else {
            String::new()
        };
        rows.push(Row {
            wid: wid.clone(),
            title: title.clone(),
            words,
            said,
            running,
            undelivered,
            open_reason: reason,
        });
    }
    let solved = open::retry_solved(&records, &clean_finished);
    for row in &mut rows {
        if solved.contains(&row.wid) && !row.open_reason.contains("not merged") {
            row.open_reason.clear();
        }
    }
    (rows, reviews)
}

/// What it left running: its own background jobs, and the user's `!` commands; and unless this is a
/// live `view`, what of its own ended with the old conversation. Listed whole (no silent drops).
pub(super) fn running(spec: &Spec, f: &Fold, p: &Past, view: bool) -> String {
    let (jobs, ended) = open::jobs(spec, f, view);
    let listed: Vec<String> = jobs.iter().map(|j| open::job(j, p.end)).collect();
    let listed = if listed.is_empty() {
        "none".into()
    } else {
        listed.join("; ")
    };
    let mut out = format!("- Your own background jobs still running: {listed}\n");
    if !view {
        let ids = (p.background.iter()).filter_map(|id| Some(f.job(id)?.0));
        let rest = ended.into_iter().filter(|(_, task)| {
            task.as_ref()
                .is_none_or(|t| !p.background.iter().any(|id| id == t))
        });
        let jobs = (ids.chain(rest.map(|(label, _)| label)))
            .filter(|label| !jobs.iter().any(|j| j.0 == *label))
            .map(|label| {
                format!(
                    "background command `{}`",
                    short(label.lines().next().unwrap_or(""), 200)
                )
            });
        let subs = (p.subs.values()).map(|(at, what)| {
            let what = what.split_whitespace().collect::<Vec<_>>().join(" ");
            format!("subagent \"{}\" ({}#{at})", short(&what, 120), spec.id)
        });
        let all: Vec<String> = subs.chain(jobs).collect();
        if !all.is_empty() {
            out += &format!(
                "- Stopped with the old conversation before they ended: {}. Check what each already did, and start again only what is still needed.\n",
                all.join("; ")
            );
        }
    }
    let all = open::commands(spec);
    let commands: Vec<String> = all
        .iter()
        .map(|(line, t)| format!("`{line}` (`brigadier terminal read {t}`)"))
        .collect();
    if !commands.is_empty() {
        out += &format!(
            "- The user's `!` commands still running, each telling you when it ends: {}\n",
            commands.join("; ")
        );
    }
    out
}

/// The work's state: branch and uncommitted files; and the branch, empty outside a git checkout.
/// The other repos come apart, bounded by their own count, so they never push this one's out.
pub(super) fn work(spec: &Spec, p: &Past, was: Option<&str>) -> (String, String, String) {
    let cwd = spec.cwd.as_str();
    let mut work = String::new();
    let branch = git(cwd, &["rev-parse", "--abbrev-ref", "HEAD"]);
    if !branch.is_empty() {
        work += &format!("Branch: {branch}\n");
        let dirty = git(cwd, &["status", "--porcelain"]);
        if !dirty.is_empty() {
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
                    WORK * 3,
                    "`git status`"
                )
            );
        }
    }
    (work, super::repos::others(spec, p, was), branch)
}
