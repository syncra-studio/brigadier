//! The hand-off's first section, the state now by Brigadier's record [D19, V3s]: the user's newest
//! words and their files, the session's own workers, what it left running, and its to-do list.
//! It holds every fact the old Open list did.

use super::open::{self, Standing};
use super::records::{key, when};
use super::text::{clock, fill, head};
use super::{OPEN, Past, pointers};
use crate::{Spec, fold::Fold};
use serde_json::Value;

/// The most background jobs listed one by one; the rest are counted.
const JOBS: usize = 5;
/// The most files of the user's newest words listed; the rest are counted.
const FILES: usize = 20;

/// A result not yet given to the lead, whatever its log holds.
const UNSENT: [&str; 6] = ["written", "held", "quiet", "sent", "uncertain", "dropped"];

/// The first `max` characters of `s`, cut at a word.
fn short(s: &str, max: usize) -> String {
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

/// `## Next` opens with the user's newest words, their files to open first [D19], then the old
/// to-do list to bring up to date, with the workers it names that have finished since [D61].
pub(super) fn next(spec: &Spec, f: &Fold, p: &Past) -> String {
    let mut out = newest(spec, p).map_or(String::new(), |(_, _, words, message, named)| {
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
    // Finished: back with a result that isn't a question or a hold; one in review isn't done.
    let results = open::results(&spec.dir);
    let finished = |w: &str| open::newest(&results, w).is_some_and(|(_, r)| r["how"] != "asks");
    let done: Vec<String> = (open::workers(&spec.dir, &p.entries).into_iter())
        .filter(|(w, ..)| open.iter().any(|t| t.contains(w.as_str())))
        .filter(|(w, _, s)| matches!(s, Standing::Back) && finished(w))
        .map(|(w, ..)| w)
        .collect();
    let done = match done.as_slice() {
        [] => String::new(),
        [w] => format!(", and {w}, which it names, has finished"),
        [rest @ .., last] => format!(
            ", and {} and {last}, which it names, have finished",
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

pub(super) fn section(spec: &Spec, f: &Fold, p: &Past) -> String {
    let mut out = format!(
        "\n## State now (from Brigadier's record, {})\n",
        when(p.end)
    );
    let newest = newest(spec, p);
    let since = newest.as_ref().map(|n| n.1);
    if let Some((_, _, words, message, _)) = &newest {
        let message = message
            .as_ref()
            .map_or(String::new(), |m| format!(". Newest message: {m}"));
        out += &format!("- Newest from the user: {words}{message}\n");
    }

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
            && crate::fold(&dir, true).is_ok_and(|f| f.fold.turns.is_empty())
    };
    let at = |r: Option<&Value>, k: &str| clock(r.and_then(|r| r[k].as_u64()).unwrap_or(0), p.end);
    let (mut lines, mut before, mut reviews) = (vec![], 0, 0);
    for (wid, title, s) in &mine {
        let (r, file) = (record(wid), open::newest(&results, wid));
        let res = file.map(|(_, x)| x);
        let words = match s {
            Standing::Reviewing(of) => format!("review of {of}: reports to it, not you; running"),
            Standing::Working if stopped(wid) => "stopped; no result".into(),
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
                match (logged.or(took), res) {
                    (Some(ts), _) if since.is_none_or(|n| ts < n) => {
                        before += 1;
                        continue;
                    }
                    (Some(ts), _) => {
                        format!("finished, result delivered to you at {}", clock(ts, p.end))
                    }
                    (None, Some(x)) => format!(
                        "finished at {}; result {}, not delivered to you (`brigadier read {wid}`)",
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
        lines.push(format!("  - {wid} ({}): {words}\n", short(title, 30)));
    }
    if mine.is_empty() {
        out += "- Your workers: none\n";
    } else {
        out += "- Your workers:\n";
        out += &fill(lines, OPEN, "`brigadier sessions` lists them");
        let to = newest
            .as_ref()
            .map_or(String::new(), |n| format!(" before #{}", n.0));
        let delivered = format!("{before} more finished, delivered to you{to}");
        let reported = format!("{reviews} reviews reported to their workers");
        let counts = [(before, delivered), (reviews, reported)];
        let counts: Vec<String> = counts
            .into_iter()
            .filter(|c| c.0 > 0)
            .map(|c| c.1)
            .collect();
        if !counts.is_empty() {
            out += &format!("  - {}\n", counts.join("; "));
        }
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
    let commands: Vec<String> = (open::commands(spec).into_iter())
        .map(|(line, t)| format!("`{line}` (`brigadier terminal read {t}`)"))
        .collect();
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
