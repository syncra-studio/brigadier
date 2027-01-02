//! Running/waiting, open to-dos, and git state renderers for `brigadier now`.

use super::super::open;
use super::super::text::{clock, fill, git_result, head};
use super::super::{Past, board, note, pointers, repos, state};
use crate::{Spec, fold::Fold};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

/// Maximum bytes of uncommitted git files listed before folding the rest into a count line.
const GIT_DIRTY_CAP: usize = 2_400;
/// Minimum recent git commits always listed.
const GIT_COMMITS: usize = 5;
/// Maximum recent git commits listed while not older than the session's `created`.
const GIT_COMMITS_MAX: usize = 24;
/// Maximum bytes of commit lines listed before pointing to `git log`.
const GIT_COMMITS_CAP: usize = 1_300;
/// Character cap on a single commit subject line.
const GIT_SUBJECT_CHARS: usize = 100;
/// Maximum session-changed files shown outside git or outside the project folder.
const MAX_CHANGED_OUTSIDE: usize = 25;

pub(super) fn render_todos(f: &Fold, p: &Past) -> String {
    let Some(steps) = (f.plan.written.as_ref().and_then(Value::as_array)).filter(|s| !s.is_empty())
    else {
        return "Open to-do items:\nNone.\n".into();
    };
    let mut open_lines = String::new();
    let (mut open_n, mut done_n) = (0usize, 0usize);
    for s in steps {
        let st = s["status"].as_str().unwrap_or("");
        let raw = s["text"].as_str().unwrap_or("");
        if st == "completed" {
            done_n += 1;
        } else {
            open_n += 1;
            open_lines += &format!("- [{st}] {raw}\n");
        }
    }
    let when = pointers::written(p);
    if open_n == 0 {
        format!(
            "Open to-do items (0 open, {done_n} completed; written{when}):\nAll items completed.\n"
        )
    } else {
        format!(
            "Open to-do items ({open_n} open, {done_n} completed; written{when}):\n{open_lines}"
        )
    }
}

fn extra_changed_files(spec: &Spec, p: &Past, was: Option<&str>, branch: &str) -> String {
    let id = spec.id.as_str();
    let cwd = spec.cwd.as_str();
    // OpenCode names a file in the folder without the folder.
    let inside = |f: &str| {
        let f = Path::new(f);
        (!f.has_root() && !f.starts_with(".."))
            || f.starts_with(cwd)
            || was.is_some_and(|w| f.starts_with(w))
    };
    let rel = |f: &str| {
        [Some(cwd), was]
            .into_iter()
            .flatten()
            .find_map(|b| f.strip_prefix(b)?.strip_prefix('/'))
            .unwrap_or(f)
            .to_string()
    };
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
    if outside.is_empty() {
        return String::new();
    }
    let label = if no_git {
        "Files changed in this session (no git repo; newest first):"
    } else {
        "Files changed outside this project folder (newest first):"
    };
    let mut out = format!("{label}\n");
    for (f, at) in outside.iter().rev().take(MAX_CHANGED_OUTSIDE) {
        out += &format!("  - {f} [last edit: {id}#{at}]\n");
    }
    if outside.len() > MAX_CHANGED_OUTSIDE {
        out += &format!(
            "  ({} more; `brigadier search --file <path> --in {id}`)\n",
            outside.len() - MAX_CHANGED_OUTSIDE
        );
    }
    out
}

fn read_queue(dir: &Path, f: &Fold) -> Result<(bool, Vec<String>, Value), String> {
    let path = dir.join("queue.json");
    let raw = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            if f.waiting.is_empty() {
                return Ok((false, vec![], json!([])));
            }
            let lines: Vec<String> = f.waiting.iter().map(|w| head(w.text.trim(), 120)).collect();
            let j = json!(lines);
            return Ok((false, lines, j));
        }
        Err(e) => return Err(format!("could not read queue.json: {e}")),
    };
    let q: Value =
        serde_json::from_slice(&raw).map_err(|e| format!("could not parse queue.json: {e}"))?;
    let paused = q["paused"] == true;
    let mut lines = Vec::new();
    for item in q["items"].as_array().into_iter().flatten() {
        let text = item["text"].as_str().unwrap_or("").trim();
        let who = item["origin"]
            .as_str()
            .or_else(|| item["to"].as_str())
            .unwrap_or("user");
        lines.push(format!("[{who}] {}", head(text, 120)));
    }
    if let Some(ed) = q["editing"].as_object() {
        let text = ed.get("text").and_then(Value::as_str).unwrap_or("").trim();
        lines.push(format!("[editing] {}", head(text, 120)));
    }
    let j = json!({"paused": paused, "items": lines});
    Ok((paused, lines, j))
}

fn check_dir_readable(path: &Path, label: &str) -> Option<String> {
    match std::fs::read_dir(path) {
        Ok(_) => None,
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => Some(format!("could not read {label}: {e}")),
    }
}

/// What a start stopped, told to its agent; empty for nothing.
pub(in crate::handoff) fn stopped_line(stopped: &Value) -> String {
    let list: Vec<&str> = (stopped.as_array().into_iter().flatten())
        .filter_map(Value::as_str)
        .collect();
    if list.is_empty() {
        return String::new();
    }
    format!(
        "- Stopped when you took over; restart what's still needed: {}\n",
        list.join("; ")
    )
}

/// `ending`: a fresh conversation is about to take over, which stops what the old agent still runs.
pub(super) fn render_running(spec: &Spec, f: &Fold, p: &Past, ending: bool) -> (String, Value) {
    let mut out = String::from("Running & waiting:\n");
    let mut none_list: Vec<&str> = Vec::new();
    let mut errors: Vec<String> = Vec::new();

    // 1. Background jobs
    let (jobs, ended) = open::jobs(spec, f, !ending);
    let job_lines: Vec<String> = jobs.iter().map(|j| open::job(j, p.end)).collect();
    if job_lines.is_empty() {
        none_list.push("background jobs");
    } else {
        out += &format!("- Background jobs ({}):\n", job_lines.len());
        for j in &job_lines {
            out += &format!("  - {j}\n");
        }
    }

    // 2. User `!` commands
    let cmds = match check_dir_readable(&spec.dir.join("commands"), "commands/") {
        Some(err) => {
            errors.push(err);
            vec![]
        }
        None => open::commands(spec),
    };
    if !cmds.is_empty() {
        out += &format!("- User `!` commands running ({}):\n", cmds.len());
        for (line, t) in &cmds {
            out += &format!("  - `{line}` (`brigadier terminal read {t}`)\n");
        }
    }

    // 3. Subagents
    let task = |id: &String| match f.calls.iter().rfind(|c| c["id"] == id.as_str()) {
        Some(c) if !ending => head(c["description"].as_str().unwrap_or("a subagent"), 80),
        _ => (p.step_by_id.get(id).filter(|_| ending))
            .map(|&i| p.steps[i].task())
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| format!("a subagent ({id})")),
    };
    // The fold lets go of a failed or limited turn's own, which only the log still has.
    let cut = ending && p.turns.last().is_some_and(|t| t.end != "done");
    let agents = if cut { &p.agents } else { &f.agents };
    let mut subs: Vec<String> = agents.iter().map(task).collect();
    let mut stopped = vec![];
    if ending {
        // An agent that ran no step since, at its own limit say, never dealt with the last list.
        let (told, at) = &p.stopped;
        if !p.entries[*at..].iter().any(|e| e.from == "tool") {
            stopped.clone_from(told);
        }
        let line = |l: &String| format!("`{}`", head(l.lines().next().unwrap_or(""), 200));
        stopped.extend(ended.iter().map(line));
        stopped.extend(subs.drain(..).map(|s| format!("subagent \"{s}\"")));
    }
    let stopped = json!(stopped);
    out += &stopped_line(&stopped);
    if subs.is_empty() {
        none_list.push("subagents");
    } else {
        out += &format!("- Subagents running: {}\n", subs.join("; "));
    }

    // 4. Workers & reviews
    for (sub, lbl) in [("workers", "workers/"), ("results", "results/")] {
        if let Some(err) = check_dir_readable(&spec.dir.join(sub), lbl) {
            errors.push(err);
        }
    }
    let (rows, _) = state::rows(spec, f, p);
    let active_w: Vec<&state::Row> = rows.iter().filter(|r| r.running || r.undelivered).collect();
    let left_w: Vec<&state::Row> = rows
        .iter()
        .rev()
        .filter(|r| !r.running && !r.undelivered && !r.open_reason.is_empty())
        .collect();
    let settled_n = rows
        .iter()
        .filter(|r| !r.running && !r.undelivered && r.open_reason.is_empty())
        .count();
    if active_w.is_empty() && left_w.is_empty() {
        if settled_n > 0 {
            out += &format!(
                "- Workers: none active or unread ({settled_n} settled finished; `brigadier sessions`)\n"
            );
        } else {
            none_list.push("workers");
        }
    } else {
        if !active_w.is_empty() {
            out += &format!(
                "- Workers running or with unread results ({}; {settled_n} settled finished):\n",
                active_w.len()
            );
            for r in &active_w {
                out += &format!("  {}", note::format_row(spec, r, 200));
            }
        }
        if !left_w.is_empty() {
            out += &format!(
                "- Workers ended with something left ({}; check whether dealt with since):\n",
                left_w.len()
            );
            for r in left_w.iter().take(6) {
                out += &format!("  {}", note::format_row(spec, r, 200));
            }
            if left_w.len() > 6 {
                out += &format!(
                    "  - ({} more; `brigadier sessions --limit 100`)\n",
                    left_w.len() - 6
                );
            }
        }
    }
    let active_rev = board::active_reviews(spec, p);
    if active_rev.is_empty() {
        none_list.push("active reviews");
    } else {
        out += "- Active reviews:\n";
        for l in active_rev.lines() {
            out += &format!("  {l}\n");
        }
    }

    // 5. Cards & approvals waiting on user
    let asks =
        (f.turn.as_ref()).map_or(0, |t| t.asks.values().filter(|r| r["to"].is_null()).count());
    let open_cards = asks + f.kept.len();
    if open_cards == 0 {
        none_list.push("cards/approvals");
    } else {
        let left = (f.kept.values()).find_map(|r| r["items"][0]["text"].as_str());
        let q = f
            .turn
            .as_ref()
            .and_then(|t| t.question.as_deref())
            .or(left)
            .map(|q| {
                let flat = q.split_whitespace().collect::<Vec<_>>().join(" ");
                format!(" (\"{}\")", head(&flat, 200))
            })
            .unwrap_or_default();
        out += &format!("- Cards & approvals waiting on the user: {open_cards}{q}\n");
    }

    // 6. Queued messages
    let queued_json = match read_queue(&spec.dir, f) {
        Ok((paused, items, j)) => {
            if items.is_empty() {
                none_list.push("queued messages");
            } else {
                let tag = if paused { " (paused)" } else { "" };
                out += &format!("- Queued messages ({}){tag}:\n", items.len());
                for item in items.iter().take(6) {
                    out += &format!("  - {item}\n");
                }
                if items.len() > 6 {
                    out += &format!("  - ({} more queued)\n", items.len() - 6);
                }
            }
            j
        }
        Err(err) => {
            errors.push(err.clone());
            json!({"error": err})
        }
    };

    for err in &errors {
        out += &format!("- Read error: {err}\n");
    }
    if !none_list.is_empty() {
        out += &format!("- None running or waiting: {}.\n", none_list.join(", "));
    }
    let j = json!({
        "background_jobs": job_lines,
        "user_commands": cmds.iter().map(|(l, t)| json!({"line": l, "terminal": t})).collect::<Vec<_>>(),
        "subagents": subs,
        "stopped": stopped,
        "active_workers": active_w.iter().map(|r| json!({"id": r.wid, "title": r.title, "status": r.words})).collect::<Vec<_>>(),
        "ended_with_left_workers": left_w.iter().map(|r| json!({"id": r.wid, "title": r.title, "reason": r.open_reason, "status": r.words})).collect::<Vec<_>>(),
        "settled_workers": settled_n,
        "active_reviews": active_rev.lines().collect::<Vec<_>>(),
        "open_cards": open_cards,
        "queued": queued_json,
        "errors": errors,
    });
    (out, j)
}

pub(super) fn render_git(spec: &Spec, p: &Past, was: Option<&str>) -> (String, Value) {
    let cwd = spec.cwd.as_str();
    let mut out = String::from("Git:\n");
    let mut branch_name = String::new();
    let mut j = json!({"cwd": cwd});

    if !Path::new(cwd).is_dir() {
        out += &format!("- Folder not found: {cwd}\n");
        j["error"] = "folder not found".into();
    } else {
        match git_result(cwd, &["rev-parse", "--abbrev-ref", "HEAD"]) {
            Err(e) if e.to_ascii_lowercase().contains("not a git repository") => {
                out += "- Not a git repository.\n";
                j["git"] = false.into();
            }
            Err(e) => {
                out += &format!("- Could not read git branch: {}\n", head(&e, 140));
                j["error"] = e.into();
            }
            Ok(branch) => {
                branch_name = branch.clone();
                j["git"] = true.into();
                j["branch"] = branch.clone().into();
                let (sync_txt, _, sync_j) = repos::git_sync(cwd);
                if let Some(obj) = sync_j.as_object() {
                    for (k, v) in obj {
                        j[k] = v.clone();
                    }
                }
                out += &format!("- Branch: {branch} · {sync_txt}\n");

                match git_result(cwd, &["status", "--porcelain"]) {
                    Ok(dirty) if dirty.is_empty() => {
                        out += "- Uncommitted: none\n";
                        j["uncommitted"] = json!([]);
                    }
                    Ok(dirty) => {
                        let stat = git_result(
                            cwd,
                            &[
                                "diff",
                                "--numstat",
                                "--no-ext-diff",
                                "--no-textconv",
                                "HEAD",
                            ],
                        )
                        .unwrap_or_default();
                        let edits: std::collections::HashMap<&str, String> = stat
                            .lines()
                            .filter_map(|l| l.split_once('\t'))
                            .filter_map(|(a, rest)| Some((a, rest.split_once('\t')?)))
                            .map(|(add, (cut, path))| (path, format!(" +{add} -{cut}")))
                            .collect();
                        let lines: Vec<String> = dirty
                            .lines()
                            .map(|l| {
                                let path = l.get(3..).unwrap_or("").trim_matches('"');
                                let diff = edits.get(path).cloned().unwrap_or_default();
                                format!("  {l}{diff}\n")
                            })
                            .collect();
                        j["uncommitted"] =
                            json!(dirty.lines().map(str::to_string).collect::<Vec<_>>());
                        out += &format!(
                            "- Uncommitted ({} {}):\n{}",
                            lines.len(),
                            if lines.len() == 1 { "file" } else { "files" },
                            fill(lines, GIT_DIRTY_CAP, "`git status`")
                        );
                    }
                    Err(e) => {
                        out += &format!("- Uncommitted: could not read ({})\n", head(&e, 100));
                        j["uncommitted_error"] = e.into();
                    }
                }

                let fetch = (GIT_COMMITS_MAX + 1).to_string();
                match git_result(cwd, &["log", "-n", &fetch, "--format=%H%x09%ct%x09%s"]) {
                    Ok(log) if !log.is_empty() => {
                        let since = (spec.created > 0).then_some(spec.created / 1000);
                        let rows: Vec<(&str, u64, String)> = log
                            .lines()
                            .filter_map(|l| {
                                let (sha, rest) = l.split_once('\t')?;
                                let (ct, subj) = rest.split_once('\t')?;
                                Some((
                                    sha,
                                    ct.parse::<u64>().ok()?,
                                    head(subj.trim(), GIT_SUBJECT_CHARS),
                                ))
                            })
                            .collect();
                        let ref_end = p.end.max(spec.created);
                        let mut kept = Vec::new();
                        let mut used = 0usize;
                        out += "- Last commits:\n";
                        for (i, &(sha, ct, ref subj)) in rows.iter().enumerate() {
                            if i >= GIT_COMMITS_MAX
                                || (i >= GIT_COMMITS && !since.is_some_and(|s| ct >= s))
                            {
                                break;
                            }
                            let when = clock(ct * 1000, ref_end);
                            let line = format!("  {sha} ({when}) {subj}\n");
                            if !kept.is_empty() && used + line.len() > GIT_COMMITS_CAP {
                                break;
                            }
                            used += line.len();
                            out += &line;
                            kept.push((sha, ct, subj.as_str()));
                        }
                        let cmd = "git log --format=\"%H %cs %s\"";
                        if rows.len() > kept.len() {
                            let more = if rows.len() > GIT_COMMITS_MAX {
                                "more older commits".into()
                            } else {
                                let n = rows.len() - kept.len();
                                format!("{n} older {}", if n == 1 { "commit" } else { "commits" })
                            };
                            out += &format!("  ({more}: `{cmd}`)\n");
                        }
                        j["commits"] = json!(
                            kept.iter()
                                .map(|(h, ct, s)| json!({"id": h, "ts": ct * 1000, "subject": s}))
                                .collect::<Vec<_>>()
                        );
                        j["commits_more"] = (rows.len() > kept.len()).into();
                        j["commits_cmd"] = cmd.into();
                    }
                    Ok(_) => {}
                    Err(e) => {
                        out += &format!("- Last commits: could not read ({})\n", head(&e, 100));
                        j["commits_error"] = e.into();
                    }
                }
            }
        }
    }

    let others = repos::others(spec, p, was);
    if !others.is_empty() {
        out += &others;
        j["other_repos"] = json!(others.lines().skip(1).collect::<Vec<_>>());
    }
    let extra = extra_changed_files(spec, p, was, &branch_name);
    if !extra.is_empty() {
        out += &extra;
    }
    (out, j)
}
