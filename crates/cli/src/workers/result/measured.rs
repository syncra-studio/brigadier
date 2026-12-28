//! What a result says Brigadier measured: the turn's time, computer calls and its last test or
//! build.

use brigadier_core::{self as core};
use brigadier_frames::log;
use serde_json::Value;
use std::collections::HashSet;
use std::time::UNIX_EPOCH;
use std::{fs, path::Path};

fn git(dir: &str, args: &[&str]) -> Option<String> {
    let out = brigadier_frames::spawn::git()
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).trim_end().to_string())
}

/// Its own commits' changes, summed, where others' work merged into it makes one diff hold theirs
/// too: their `--numstat` lines, and a `--shortstat` line of them.
pub(super) fn summed_stat(cwd: &str, commits: &[String]) -> (String, String) {
    let mut args = vec!["show", "--numstat", "--format="];
    args.extend(commits.iter().map(String::as_str));
    let num = git(cwd, &args).unwrap_or_default();
    let files: HashSet<&str> = num.lines().filter_map(|l| l.split('\t').nth(2)).collect();
    let n = |i: usize| -> u64 {
        (num.lines())
            .filter_map(|l| l.split('\t').nth(i)?.parse::<u64>().ok())
            .sum()
    };
    let stat = format!(
        "{} files changed, {} insertions(+), {} deletions(-) in its own commits",
        files.len(),
        n(0),
        n(1)
    );
    (num, stat)
}

/// Its time at work over its whole life (ms): its ended turns, and the one running now less its
/// waits on answers.
pub(crate) fn active(f: &core::fold::Fold) -> u64 {
    let now = f.turn.as_ref().map_or(0, |t| {
        let now = log::now_ms();
        let asking = if t.asks.is_empty() {
            0
        } else {
            now.saturating_sub(t.asked_at)
        };
        now.saturating_sub(t.ts).saturating_sub(t.waited + asking)
    });
    f.windows
        .iter()
        .map(|(a, b)| b.saturating_sub(*a))
        .sum::<u64>()
        + now
}

/// Where a worker stands now, as Brigadier measures it: "12 min active · context 84k of 1000k ·
/// 1 compaction · 0 rebirths · $1.23", its cost only where its CLI reports one [D74].
pub(crate) fn now(data: &Path, id: &str) -> Option<String> {
    Some(lived(
        &core::fold(&core::session_dir(data, id), true).ok()?.fold,
    ))
}

fn lived(f: &core::fold::Fold) -> String {
    let k = |key: &str| (f.context.as_ref()).and_then(|c| c[key].as_u64().map(|n| n / 1000));
    let ctx = match (k("used"), k("window")) {
        (Some(u), Some(w)) => format!(" · context {u}k of {w}k"),
        (Some(u), None) => format!(" · context {u}k"),
        _ => String::new(),
    };
    let n = |n: u64, one: &str| format!("{n} {one}{}", if n == 1 { "" } else { "s" });
    let cost = f.cost_usd.map_or(String::new(), |c| format!(" · ${c:.2}"));
    format!(
        "{} min active{ctx} · {} · {}{cost}",
        active(f) / 60_000,
        n(f.compactions, "compaction"),
        n(f.convs.len().saturating_sub(1) as u64, "rebirth")
    )
}

fn note_step(s: &Value, ran: &mut HashSet<String>, changed: &mut bool) {
    match s["kind"].as_str() {
        Some("fileChange") => *changed = true,
        Some("tool") => {
            let run = (s["step"] == "run")
                .then(|| s["input"].as_str())
                .flatten()
                .unwrap_or("");
            if ["brigadier browser ", "brigadier sim "]
                .iter()
                .any(|c| run.contains(c))
            {
                ran.insert(s["id"].to_string());
            }
            *changed |= s["step"] == "edit" || run.contains("git commit");
        }
        _ => {}
    }
}

/// One line of coaching where a worker on a job that isn't the one that drives apps drove them
/// (`calls` computer calls, its browser and simulator ones counted here) and changed nothing: that
/// job, as its routing names it now.
fn drove(dir: &Path, spans: &[(u64, u64)], turns: &HashSet<String>, calls: usize) -> String {
    let link: Option<Value> = crate::workers::read_json(&dir.join("worker.json"));
    let Some(data) = dir.parent().and_then(Path::parent) else {
        return String::new();
    };
    // Each tool can have a job of its own: a worker on any of them is where it belongs.
    let jobs: Vec<String> = [
        &["computer"][..],
        &["simulator", "emulator"],
        &["browser", "computer"],
    ]
    .iter()
    .filter_map(|words| crate::routing::job_for(data, words))
    .collect();
    let Some(job) = (jobs.first()).filter(|j| {
        !j.starts_with('<') && link.is_some_and(|l| !jobs.iter().any(|on| l["ran"]["job"] == *on))
    }) else {
        return String::new();
    };
    let (mut ran, mut changed, mut from_saved) = (HashSet::new(), false, false);
    if dir.join("thread/state.json").exists()
        && let Ok(thread) = crate::answers::read(dir)
    {
        let ranges: Vec<_> = (thread.starts.iter().enumerate())
            .filter(|(_, s)| turns.contains(&s.0))
            .map(|(at, s)| {
                let to = thread.starts[at + 1..]
                    .iter()
                    .find(|n| !n.3)
                    .map_or(thread.items.len(), |n| n.2);
                s.2..to
            })
            .collect();
        let covered = !ranges.is_empty()
            && turns
                .iter()
                .all(|t| thread.starts.iter().any(|s| s.0 == *t));
        if covered {
            for r in ranges {
                thread.items.warm(r.clone());
                for idx in r {
                    let i = &thread.items[idx];
                    for s in std::iter::once(i).chain(i["log"].as_array().into_iter().flatten()) {
                        note_step(s, &mut ran, &mut changed);
                        if changed {
                            break;
                        }
                    }
                    if changed {
                        break;
                    }
                }
                if changed {
                    break;
                }
            }
            from_saved = !thread.items.broken();
        }
    }
    if !from_saved {
        ran.clear();
        changed = false;
        let _ = core::rewind::read_active(dir, |i| {
            let at = i["ts"].as_u64().unwrap_or(0);
            if i["kind"] == "tool" && spans.iter().any(|s| (s.0..=s.1).contains(&at)) {
                note_step(i, &mut ran, &mut changed);
            }
        });
    }
    let n = calls + ran.len();
    match !changed && n >= 3 {
        true => {
            format!(" It changed no code yet drove apps {n} times: the {job} job is made for that.")
        }
        false => String::new(),
    }
}

/// Millisecond mtime of `path`, or `None` if unreadable.
fn mtime_ms(path: &Path) -> Option<u64> {
    fs::metadata(path)
        .ok()?
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as u64)
}

/// Counts files in a git worktree whose working-tree state changed after `at_ms` (catching
/// shell/formatter/checkout edits not emitted as structured edit tool calls). Uses
/// `core.quotepath=false` for non-ASCII filenames and checks `.git/HEAD` / `.git/index` mtimes
/// for clean checkouts or resets.
fn disk_edits_after(cwd: &str, at_ms: u64) -> Option<usize> {
    if cwd.is_empty()
        || git(cwd, &["rev-parse", "--is-inside-work-tree"]).as_deref() != Some("true")
    {
        return None;
    }
    let root = Path::new(cwd);
    let mut changed = HashSet::<String>::new();
    let index_newer = git(cwd, &["rev-parse", "--git-path", "index"])
        .and_then(|p| mtime_ms(&root.join(p)))
        .is_some_and(|m| m > at_ms);
    let head_newer = git(cwd, &["rev-parse", "--git-path", "HEAD"])
        .and_then(|p| mtime_ms(&root.join(p)))
        .is_some_and(|m| m > at_ms);
    if let Some(status) = git(
        cwd,
        &[
            "-c",
            "core.quotepath=false",
            "status",
            "--porcelain",
            "-uall",
        ],
    ) {
        for line in status.lines().filter(|l| l.len() > 3) {
            let code = &line[..2];
            let rel = line[3..].split(" -> ").last().unwrap_or(&line[3..]);
            let deleted = code.contains('D');
            if (deleted && index_newer) || mtime_ms(&root.join(rel)).is_some_and(|m| m > at_ms) {
                changed.insert(rel.to_string());
            }
        }
    }
    let since = format!("--since={}", at_ms / 1000);
    if let Some(log) = git(
        cwd,
        &[
            "-c",
            "core.quotepath=false",
            "log",
            &since,
            "--name-status",
            "--pretty=format:%ct",
        ],
    ) {
        let mut commit_after = false;
        for line in log.lines() {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            if let Ok(sec) = line.parse::<u64>() {
                commit_after = sec > at_ms / 1000;
                continue;
            }
            if let Some((kind, rest)) = line.split_once('\t') {
                let rel = rest.split('\t').next_back().unwrap_or(rest);
                if (kind.starts_with('D') && commit_after)
                    || mtime_ms(&root.join(rel)).is_some_and(|m| m > at_ms)
                {
                    changed.insert(rel.to_string());
                }
            }
        }
    }
    // A clean `git checkout` or `git reset --hard` to an older commit moves HEAD without leaving
    // dirty status entries or newer commits; flag HEAD movement as a tree change.
    if changed.is_empty() && head_newer {
        changed.insert("HEAD".into());
    }
    Some(changed.len())
}

/// The turn's time and computer calls as Brigadier measured them, not as the worker tells them,
/// with each turn it carried on: a rebirth's `rb-<turn>`, a switch's or reconnect's [D51, D339].
/// shortcut: an earlier turn's wait on an answer counts as work, as `End` keeps no wait; add one
/// if it matters. The calls log is the worker's own folder's, so a worker could write lines in it:
/// log in the daemon if one does.
#[allow(dead_code)]
pub(super) fn measured(
    dir: &Path,
    f: &core::fold::Fold,
    turn: &str,
    ended: Option<&Value>,
) -> (String, String) {
    measured_in(dir, "", f, turn, None, ended, |_, _| None)
}

/// `held`: the job turn a review held, when `turn` is its fix turn: its work counts too.
pub(super) fn measured_in(
    dir: &Path,
    cwd: &str,
    f: &core::fold::Fold,
    turn: &str,
    held: Option<&str>,
    ended: Option<&Value>,
    kept_for: impl FnOnce(&Path, &[String]) -> Option<i64>,
) -> (String, String) {
    let Some(e) = ended else {
        return Default::default();
    };
    let (from, to) = (
        e["began_at"].as_u64().unwrap_or(0),
        e["ts"].as_u64().unwrap_or(0),
    );
    if from == 0 || to < from {
        return Default::default();
    }
    let mut spans = vec![(from, to)];
    let mut seen = HashSet::from([turn.to_string()]);
    // The recorded link first: a reborn turn's reconnect is `rb-<turn>.n1` [D339].
    let of = |t: &str| {
        (f.carried.iter())
            .find_map(|(of, to)| (to == t).then(|| of.clone()))
            .or_else(|| t.strip_prefix("rb-").map(String::from))
    };
    let own = |id: &str| {
        (f.ends.get(id).into_iter().flatten())
            .filter(|e| e.id == id && e.began > 0 && e.at >= e.began)
            .map(|e| (e.began, e.at))
            .collect::<Vec<_>>()
    };
    // Its own turn's, then the held job turn's, each with the turns it carried on.
    let held = held.filter(|h| seen.insert(h.to_string()));
    if let Some(h) = held {
        spans.extend(own(h));
    }
    for start in [Some(turn), held].into_iter().flatten() {
        let mut t = start.to_string();
        while let Some(was) = of(&t).filter(|was| seen.insert(was.clone())) {
            spans.extend(own(&was));
            t = was;
        }
    }
    let calls = fs::read_to_string(dir.join("computer").join("calls")).unwrap_or_default();
    let verbs: Vec<&str> = (calls.lines())
        .filter_map(|l| l.split_once(' '))
        .filter(|(at, _)| {
            at.parse::<u64>()
                .is_ok_and(|at| spans.iter().any(|s| (s.0..=s.1).contains(&at)))
        })
        // "<verb>", with "<driver calls> <ms>" after it in an older line; a "spent …" line is no call.
        .map(|(_, rest)| rest.split(' ').next().unwrap_or(rest))
        .filter(|v| crate::computer::VERBS.contains(v))
        .collect();
    // Its time working: what it waited on an answer is left out.
    let waited = e["waited"].as_u64().unwrap_or(0).min(to - from);
    let work: u64 = spans.iter().map(|(a, b)| b - a).sum::<u64>() - waited;
    let mins = work as f64 / 60_000.0;
    let mut said =
        format!("Measured by Brigadier: {mins:.1} min of work from its input to its end");
    if waited >= 6_000 {
        said += &format!(
            ", and {:.1} min more waiting on an answer",
            waited as f64 / 60_000.0
        );
    }
    if !verbs.is_empty() {
        let looks = (verbs.iter())
            .filter(|v| ["apps", "read", "screenshot"].contains(v))
            .count();
        said += &format!(
            ", {} computer calls ({} actions, {looks} reads or screenshots)",
            verbs.len(),
            verbs.len() - looks
        );
    }
    said += &format!(
        ". Its whole life so far: {}.{}",
        lived(f),
        drove(dir, &spans, &seen, verbs.len())
    );
    // Its last test or build, as the fold saw it [B-3], in this turn or one it carried on: none from
    // a later turn, when a `wait` writes this one while the next runs, nor an earlier one's.
    let began = spans.iter().map(|s| s.0).min().unwrap_or(from);
    let checks = match f
        .runs
        .last
        .as_ref()
        .filter(|r| (began..=to).contains(&r.at))
    {
        Some(r) => {
            // A piped or chained `brigadier check`: its own exit, as kept for HEAD [D45].
            let cmds = || core::adapters::checks(&r.command);
            // Its own run's exit, as its `brigadier check` recorded it while it ran, else as kept for HEAD.
            let from = r.began.max(began);
            let own = || {
                crate::check::recorded(dir, &cmds(), from, r.at.saturating_add(5_000), r.began > 0)
            };
            let kept = (r.exit.is_none() && r.only_checks())
                .then(|| {
                    own()
                        .or_else(|| (!cwd.is_empty()).then(|| kept_for(Path::new(cwd), &cmds()))?)
                })
                .flatten();
            let disk = if r.exit.or(kept) == Some(0) && r.after.is_empty() {
                disk_edits_after(cwd, r.at)
            } else {
                None
            };
            // An exit nobody knows says nothing of the work: its own checks of its final code do.
            let now = match r.exit.or(kept) {
                None if !cwd.is_empty() => crate::check::recorded_now(dir, Path::new(cwd), to),
                _ => vec![],
            };
            match now.is_empty() {
                true => format!("{}.\n", r.said_with(to, disk, kept)),
                false => said_now(&now, &r.command),
            }
        }
        None => "Checks: NONE — no test or build command recorded in this turn.\n".into(),
    };
    (said + "\n", checks)
}

/// The Checks line of `now`, the checks a worker ran on its final code with their exits, where its
/// last test's own exit, `last`'s, isn't known.
fn said_now(now: &[(String, i64)], last: &str) -> String {
    /// The most checks it names.
    const NAMED: usize = 6;
    let cut = |c: &str| c.chars().take(200).collect::<String>();
    let list = |all: Vec<String>| {
        let more = all.len().saturating_sub(NAMED);
        let named = all.into_iter().take(NAMED).collect::<Vec<_>>().join(", ");
        match more {
            0 => named,
            n => format!("{named} and {n} more"),
        }
    };
    let passed: Vec<String> = (now.iter().filter(|(_, e)| *e == 0))
        .map(|(c, _)| format!("`{}`", cut(c)))
        .collect();
    let failed: Vec<String> = (now.iter().filter(|(_, e)| *e != 0))
        .map(|(c, e)| format!("`{}` (exit {e})", cut(c)))
        .collect();
    let (status, ran) = match (passed.is_empty(), failed.is_empty()) {
        (_, true) => ("PASSED", format!("passed {}", list(passed))),
        (true, _) => ("FAILED", format!("failed {}", list(failed))),
        _ => (
            "FAILED IN PART",
            format!("failed {}; it passed {}", list(failed), list(passed)),
        ),
    };
    format!(
        "Checks: {status} — `brigadier check` on its final code {ran}. Its last test command gave no exit of its own, so it isn't counted: `{}`.\n",
        cut(last.trim())
    )
}
