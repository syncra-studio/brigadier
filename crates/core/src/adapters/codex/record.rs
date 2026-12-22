//! Codex's own session record (its rollout files): where they are and the diffs they keep.

use super::super::setup::{first_field, newest};
use super::super::{Adapter, cli_home, drop_lines, home_path, s};
use super::Codex;
use crate::Spec;
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

/// The folder each rollout ran in, from its first line, linked profiles' too.
pub(super) fn projects(name: &str) -> Vec<PathBuf> {
    (crate::account::cli_homes(name, ".codex").iter())
        .flat_map(|home| newest(&home.join("sessions"), ".jsonl", 3, 300))
        .filter_map(|p| first_field(&p, &["payload", "cwd"]).map(PathBuf::from))
        .collect()
}

/// Whether thread `resume` has no rollout: never took a turn, or its record was removed.
pub(super) fn lost(spec: &Spec, resume: &str) -> bool {
    rollouts(&cli_home(spec, ".codex", ""), &[format!("-{resume}.jsonl")]).is_empty()
}

/// Thread `old`'s newest compaction item, its summary sealed (`encrypted_content`), for a rebirth's
/// fresh thread to be given unread [archived-bench D55]; None when there's no old thread or no compaction,
/// or under skeleton renewal, whose hand-off already holds that history.
pub(super) fn compaction(spec: &Spec, old: Option<&String>) -> Option<Value> {
    let old = old.filter(|_| !crate::handoff::skeleton::on())?;
    let path = rollouts(&cli_home(spec, ".codex", ""), &[format!("-{old}.jsonl")]).pop()?;
    let text = std::fs::read_to_string(path).ok()?;
    let lines = text
        .lines()
        .filter(|l| l.contains(r#""type":"compaction""#));
    let mut items = lines
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .flat_map(|l| {
            let mut list = l["payload"]["replacement_history"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            list.push(l["payload"].clone());
            list
        });
    items.rfind(|i| i["type"] == "compaction")
}

/// Rollouts whose names end with one of `names`: they live under sessions/YYYY/MM/DD/.
/// Per thread in Codex's home: its shell snapshots and generated images [D35].
pub(super) fn thread_files(spec: &crate::Spec, ids: &[String]) -> Vec<PathBuf> {
    let mut paths = vec![];
    let snapshots = super::cli_home(spec, ".codex", "shell_snapshots");
    for id in ids {
        paths.push(super::cli_home(spec, ".codex", "generated_images").join(id));
        paths.extend(
            std::fs::read_dir(&snapshots)
                .into_iter()
                .flatten()
                .flatten()
                .filter(|e| {
                    e.file_name()
                        .to_string_lossy()
                        .starts_with(&format!("{id}."))
                })
                .map(|e| e.path()),
        );
    }
    paths
}

pub(super) fn rollouts(home: &Path, names: &[String]) -> Vec<PathBuf> {
    let mut found = vec![];
    // Rollouts Codex archived too; older ones are compressed to `.jsonl.zst` [D35].
    let mut dirs = vec![home.join("sessions"), home.join("archived_sessions")];
    while let Some(dir) = dirs.pop() {
        for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                dirs.push(path);
            } else if path.file_name().is_some_and(|n| {
                let n = n.to_string_lossy();
                names.iter().any(|id| {
                    n.ends_with(id.as_str())
                        || n.strip_suffix(".zst")
                            .is_some_and(|n| n.ends_with(id.as_str()))
                })
            }) {
                found.push(path);
            }
        }
    }
    found
}

/// The ids of Codex's own helper threads (its Auto reviewer) working for `parents`. Unlike a spawned
/// agent they're no edge in its database: only the parent id in their first line links them [D35].
/// shortcut: a compressed rollout isn't read, so a reviewer Codex archived itself stays; unzip it
/// here if that ever shows up.
pub(super) fn helpers(home: &Path, parents: &[String]) -> Vec<String> {
    use std::io::BufRead;
    type Seen = HashMap<PathBuf, (Option<SystemTime>, Option<(String, String)>)>;
    // Each rollout's first line read once while unchanged: a bulk delete asks for every thread.
    static SEEN: Mutex<Option<Seen>> = Mutex::new(None);
    let first = |path: &PathBuf| -> Option<(String, String)> {
        let mut line = String::new();
        std::io::BufReader::new(std::fs::File::open(path).ok()?)
            .read_line(&mut line)
            .ok()?;
        if !line.contains("parent_thread_id") {
            return None;
        }
        let v: Value = serde_json::from_str(&line).ok()?;
        (!s(&v, &["payload", "source", "subagent", "other"]).is_empty()).then(|| {
            let id = s(&v, &["payload", "id"]).to_string();
            (s(&v, &["payload", "parent_thread_id"]).to_string(), id)
        })
    };
    let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    let seen = seen.get_or_insert_default();
    let all = rollouts(home, &[".jsonl".to_string()]);
    // Those gone since are forgotten, this home's only.
    let here: std::collections::HashSet<&PathBuf> = all.iter().collect();
    seen.retain(|p, _| !p.starts_with(home) || here.contains(p));
    all.into_iter()
        .filter_map(|path| {
            let at = std::fs::metadata(&path).and_then(|m| m.modified()).ok();
            match seen.get(&path) {
                Some((was, found)) if *was == at && at.is_some() => found.clone(),
                _ => {
                    let found = first(&path);
                    seen.insert(path, (at, found.clone()));
                    found
                }
            }
        })
        .filter(|(parent, _)| parents.iter().any(|p| p == parent))
        .map(|(_, id)| id)
        .filter(|id| crate::check_id(id).is_ok())
        .collect()
}

/// A rollout's change to one file as a unified diff: an update's own, or a whole added or deleted file.
pub(super) fn diff(c: &Value) -> String {
    let lines = |sign: char| {
        let all: Vec<String> = s(c, &["content"])
            .lines()
            .map(|l| format!("{sign}{l}"))
            .collect();
        (all.len(), all.join("\n"))
    };
    match s(c, &["type"]) {
        "add" => {
            let (n, body) = lines('+');
            format!("@@ -0,0 +1,{n} @@\n{body}")
        }
        "delete" => {
            let (n, body) = lines('-');
            format!("@@ -1,{n} +0,0 @@\n{body}")
        }
        _ => s(c, &["unified_diff"]).to_string(),
    }
}

/// The turns thread `id` holds, kept from the one it was forked from: Norm counts on from them, so
/// diffs() reads the right one.
pub(super) fn held(spec: &crate::Spec, id: &str) -> u64 {
    rollouts(
        &super::cli_home(spec, ".codex", ""),
        &[format!("-{id}.jsonl")],
    )
    .pop()
    .and_then(|path| std::fs::read_to_string(path).ok())
    .map_or(0, |text| {
        (text.lines())
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter(|v| s(&v["payload"], &["type"]) == "task_started")
            .count() as u64
    })
}

/// What Codex's own delete leaves naming the thread. Its import record's path goes, not the row:
/// without the row Codex would import every rollout again [D371, D382]. Its log rows go too: ones
/// from before the thread had started carry its id only in their text, which Codex's delete, by
/// the id column, misses. A busy or changed database keeps them, and delete still finishes.
pub(super) fn clear_records(spec: &Spec, id: &str) {
    let run = |file: &str, sql: &str, like: String| {
        let flags = OpenFlags::SQLITE_OPEN_READ_WRITE;
        if let Ok(db) = Connection::open_with_flags(super::cli_home(spec, ".codex", file), flags) {
            let _ = db.busy_timeout(Duration::from_secs(2));
            let _ = db.execute(sql, [like]);
        }
    };
    run(
        "state_5.sqlite",
        "UPDATE backfill_state SET last_watermark = NULL WHERE id = 1 AND instr(last_watermark, ?1) > 0",
        format!("-{id}.jsonl"),
    );
    run(
        "logs_2.sqlite",
        "DELETE FROM logs WHERE instr(feedback_log_body, ?1) > 0",
        id.to_string(),
    );
}

/// Its own delete: the thread's rows in its databases, its subagents' threads and its rollout. With
/// no Codex to ask, only a home that's gone proves nothing is left [D35, D244].
fn delete_thread(codex: &Codex, spec: &Spec, resume: &str) -> Result<(), String> {
    match codex.exe() {
        Some(exe) => super::models::delete(spec, &exe, &home_path(""), resume),
        None if cli_home(spec, ".codex", "").exists() => {
            Err("Codex isn't installed, so its record of this thread can't be removed.".into())
        }
        None => Ok(()),
    }
}

/// One thread: Codex's delete, then its prompt history and name by thread id, and a writer lock a
/// killed process left; one a live writer holds stays, by Codex's own rule [D35].
pub(super) fn forget_thread(codex: &Codex, spec: &Spec, id: &str) -> Result<(), String> {
    {
        // Serialize per CODEX_HOME so parallel deletes don't contend on Codex's SQLite database.
        let lock = super::super::files::file_lock(&cli_home(spec, ".codex", ""));
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        delete_thread(codex, spec, id)?;
        clear_records(spec, id);
    }
    for (file, key) in [
        ("history.jsonl", "session_id"),
        ("session_index.jsonl", "id"),
    ] {
        drop_lines(&cli_home(spec, ".codex", file), key, id).map_err(|e| e.to_string())?;
    }
    let lock = cli_home(spec, ".codex", "thread-writer-locks").join(format!("{id}.lock"));
    // Drop the open handle before removing the file, or Windows fails with sharing violation.
    if std::fs::File::open(&lock).is_ok_and(|f| f.try_lock().is_ok()) {
        let _ = std::fs::remove_file(&lock);
    }
    Ok(())
}

pub(super) fn transcript(codex: &Codex, spec: &Spec, resume: &str) -> Option<(u64, u64)> {
    let (mut texts, mut tools) = (0, 0);
    for path in codex.external(spec, resume) {
        if !path
            .file_name()?
            .to_string_lossy()
            .ends_with(&format!("-{resume}.jsonl"))
        {
            continue;
        }
        for v in std::fs::read_to_string(path)
            .ok()?
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        {
            if v["type"] != "response_item" {
                continue;
            }
            match s(&v, &["payload", "type"]) {
                "message" if s(&v, &["payload", "role"]) == "assistant" => texts += 1,
                t if t.ends_with("_call") => tools += 1,
                _ => {}
            }
        }
    }
    Some((texts, tools))
}

pub(super) fn diffs(resume: &str, turn: u64) -> Option<Vec<Vec<(String, String)>>> {
    crate::check_id(resume).ok()?;
    // Its home now, else the default one a session from before CODEX_HOME was passed keeps [D186].
    let homes = [super::super::own_home(".codex"), home_path(".codex")];
    let path = (homes.iter()).find_map(|h| rollouts(h, &[format!("-{resume}.jsonl")]).pop())?;
    let (mut turns, mut edits) = (0, vec![]);
    for v in std::fs::read_to_string(path)
        .ok()?
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
    {
        let p = &v["payload"];
        match s(p, &["type"]) {
            "task_started" => turns += 1,
            "item_completed" if turns == turn + 1 && p["item"]["type"] == "FileChange" => {
                let files = p["item"]["changes"].as_object()?;
                edits.push(files.iter().map(|(f, c)| (f.clone(), diff(c))).collect());
            }
            _ => {}
        }
    }
    (turns > turn).then_some(edits)
}

/// The thread and the agents it spawned, by the ids its log holds.
pub(super) fn spawned(codex: &Codex, spec: &Spec, resume: &str) -> Vec<String> {
    let mut ids = BTreeSet::from([resume.to_string()]);
    let mut backend = String::new();
    let _ = crate::read(&spec.dir, |item| {
        if let Some(b) = item["backend"].as_str() {
            backend = b.into();
        }
        if backend == codex.name() && item["kind"] == "tool" && item["name"] == "spawn_agent" {
            ids.insert(s(item, &["id"]).into());
        }
    });
    ids.into_iter()
        .filter(|id| crate::check_id(id).is_ok())
        .collect()
}
