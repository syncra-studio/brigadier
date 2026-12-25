//! A session's background history: what its turns left running, as it started, ended or was stopped.

use super::Job;
use brigadier_frames::{log, procs};
use std::path::Path;

/// The session's background history (`background`, JSON lines) [D200]: each job's start as it's
/// first seen (when it began by the wall clock in `started` [D193]), its end once it's gone, and
/// the user's Stop. A start seen again (another reader, a restart) or a second end changes nothing
/// when read.
pub const HISTORY: &str = "background";

/// Each session's jobs at the last look, by its folder: `(pid, start_us)`, the name noted for it
/// and whether that was its CLI's own.
type Noted = Vec<(i32, u64, String, bool)>;
static NOTED: std::sync::Mutex<std::collections::BTreeMap<std::path::PathBuf, Noted>> =
    std::sync::Mutex::new(std::collections::BTreeMap::new());

/// Evicts a deleted session from the background job history cache.
pub fn evict(dir: &Path) {
    NOTED.lock().unwrap_or_else(|e| e.into_inner()).remove(dir);
}

/// Keeps what changed since the last look at a session's jobs: those new started, those gone
/// ended, and a better name: one for a job that had none, or its CLI's words once they come. Its
/// label otherwise follows whatever its tree runs now (a watcher's `sleep 15`, then `git rev-parse
/// HEAD`, then nothing): none of that is news.
/// Says whether anything has run in its background, so its card keeps the history's button.
pub(super) fn note_jobs(dir: &Path, now: &[Job]) -> bool {
    let mut noted = NOTED.lock().unwrap_or_else(|e| e.into_inner());
    let was = noted.entry(dir.to_path_buf()).or_default();
    let at = log::now_ms();
    let mut lines = String::new();
    let mut next: Noted = Vec::with_capacity(now.len());
    for j in now {
        // As its row's name (`jobName` in app/shared/rows.ts).
        let label = if j.copy.is_none() {
            j.label.as_str()
        } else {
            "Brigadier test copy"
        };
        let seen = was.iter().find(|w| (w.0, w.1) == (j.pid, j.start_us));
        let line = match seen {
            None => {
                let started = procs::wall_us(j.start_us) / 1000;
                Some(
                    serde_json::json!({"pid": j.pid, "start_us": j.start_us, "label": label, "started": started}),
                )
            }
            Some(w)
                if !label.is_empty() && (w.2.is_empty() || (j.named && !w.3 && w.2 != label)) =>
            {
                Some(serde_json::json!({"pid": j.pid, "start_us": j.start_us, "label": label}))
            }
            _ => None,
        };
        lines.extend(line.map(|l| format!("{l}\n")));
        let kept = seen.filter(|w| !w.2.is_empty() && (w.3 || !j.named));
        let (name, named) = kept.map_or((label, j.named), |w| (w.2.as_str(), w.3));
        next.push((j.pid, j.start_us, name.into(), named));
    }
    for w in was
        .iter()
        .filter(|w| !next.iter().any(|n| (n.0, n.1) == (w.0, w.1)))
    {
        let line = serde_json::json!({"pid": w.0, "start_us": w.1, "end": at});
        lines += &format!("{line}\n");
    }
    note(dir, &lines);
    *was = next;
    !now.is_empty() || dir.join(HISTORY).exists()
}

/// The user stopped this job from the card.
pub fn note_stop(dir: &Path, pid: i32, start_us: u64) {
    let line = serde_json::json!({"pid": pid, "start_us": start_us, "stopped": "user"});
    note(dir, &format!("{line}\n"));
}

fn note(dir: &Path, lines: &str) {
    use std::io::Write;
    if lines.is_empty() {
        return;
    }
    let file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join(HISTORY));
    if let Err(e) = file.and_then(|mut f| f.write_all(lines.as_bytes())) {
        eprintln!("brigadier: keeping background history: {e}");
    }
}

/// Everything that ran in the background, newest first, each `{label, startedAt, endedAt,
/// status}`: running (in `left`), stopped (by the user), ended, or unknown (gone unseen).
pub fn history(dir: &Path, left: &[Job]) -> Vec<serde_json::Value> {
    let text = std::fs::read_to_string(dir.join(HISTORY)).unwrap_or_default();
    let mut runs: Vec<serde_json::Value> = Vec::new();
    for line in text.lines() {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let at = runs
            .iter()
            .position(|r| r["pid"] == v["pid"] && r["start_us"] == v["start_us"]);
        match (at, v.get("label")) {
            (None, Some(_)) => runs.push(v),
            // Its CLI's words for it can come after the process: the latest named one names it.
            (Some(i), Some(label)) if label.as_str().is_some_and(|l| !l.is_empty()) => {
                runs[i]["label"] = label.clone()
            }
            (Some(_), Some(_)) => {}
            (Some(i), _) if v["stopped"] == "user" => runs[i]["stopped"] = true.into(),
            (Some(i), _) if runs[i]["end"].is_null() && !v["end"].is_null() => {
                runs[i]["end"] = v["end"].clone()
            }
            _ => {}
        }
    }
    let running = |r: &serde_json::Value| {
        left.iter()
            .any(|j| r["pid"] == j.pid && r["start_us"] == j.start_us)
    };
    let mut out: Vec<serde_json::Value> = (runs.iter())
        .map(|r| {
            let status = match () {
                _ if running(r) => "running",
                _ if r["stopped"] == true => "stopped",
                _ if !r["end"].is_null() => "ended",
                _ => "unknown",
            };
            let ended = (status != "running").then(|| r["end"].clone());
            // Lines from before `started` had a start by the wall clock on every system.
            let started = (r["started"].as_u64()).or(r["start_us"].as_u64().map(|us| us / 1000));
            serde_json::json!({"label": r["label"], "startedAt": started,
                "endedAt": ended, "status": status})
        })
        .collect();
    out.reverse();
    out
}

/// A history's runs with each owner's repeats of a command that ended alike as one, its first here
/// (the newest), with how often it ran in `times`: a script that starts the same thing hundreds of
/// times is one line. Those gone before they had a name say nothing, so they go.
pub fn repeats(runs: Vec<serde_json::Value>) -> Vec<serde_json::Value> {
    let mut at = std::collections::HashMap::new();
    let mut out: Vec<serde_json::Value> = vec![];
    for mut run in runs {
        if run["label"] == "" && run["status"] != "running" {
            continue;
        }
        let key = ["owner", "label", "status"].map(|k| run[k].to_string());
        // Each one running is its own.
        if run["status"] != "running"
            && let Some(&i) = at.get(&key)
        {
            let first: &mut serde_json::Value = &mut out[i];
            first["times"] = (first["times"].as_u64().unwrap_or(1) + 1).into();
            continue;
        }
        at.insert(key, out.len());
        run["times"] = 1.into();
        out.push(run);
    }
    out
}
