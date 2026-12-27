//! Deleting a session deletes its whole worker family, after one confirm [D3017]. The confirm
//! lists each worker's branch with work that never landed, and one choice keeps them all
//! (uncommitted work committed first, as every delete does) or deletes them too. The delete is
//! recorded under the family's lock first, so no start or result goes into the family after it,
//! and a delete cut short by a crash goes on from its record.

use super::{CLOSING, below, family_lock, make, place, read_json, write_json};
use crate::sessions;
use brigadier_core::{self as core, session::Chosen};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

/// Runs read-only git in `dir` with sanitized env, no hooks/fsmonitor, and a 30s timeout.
pub(crate) fn git(dir: &str, args: &[&str]) -> Option<String> {
    let mut cmd = brigadier_frames::spawn::git();
    for k in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_COMMON_DIR",
        "GIT_INDEX_FILE",
    ] {
        cmd.env_remove(k);
    }
    // No lock on an index its worker's own git may be using.
    cmd.env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.fsmonitor=false",
        ])
        .arg("-C")
        .arg(dir)
        .args(args);
    let out = core::adapters::setup::run(&mut cmd, 30).ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).trim_end().to_string())
}

/// Every worker id below `id` in its family tree.
pub fn below_ids(data: &Path, id: &str) -> Vec<String> {
    below(data, id).into_iter().map(|r| r.wid).collect()
}

/// Waits, 30 s at most, for the workers being made under `ids` to be in or refused.
pub(crate) fn settle_starts(data: &Path, ids: &[String]) {
    let since = Instant::now();
    let starts = || -> Vec<String> { (ids.iter()).flat_map(|id| below_ids(data, id)).collect() };
    while make::making(&starts()) && since.elapsed() < Duration::from_secs(30) {
        thread::sleep(Duration::from_millis(100));
    }
}

/// What a worker reads and searches: its own session tree, the session the user started and every
/// worker under it. None for that session itself, which reaches every session [D65 Q6].
pub fn tree(data: &Path, me: &str) -> Option<Vec<String>> {
    let (root, depth) = place(data, me);
    // Itself and its own workers too, should its root be deleted first.
    let under = |id: &str| below(data, id).into_iter().map(|r| r.wid);
    let all = || {
        [root.clone(), me.to_string()]
            .into_iter()
            .chain(under(&root))
            .chain(under(me))
    };
    (depth > 0).then(|| all().collect())
}

/// The refusal when `id` lies outside `me`'s session tree.
pub fn outside(data: &Path, me: &str, id: &str) -> Option<Value> {
    let no = format!(
        "{id} isn't in your session tree. A worker reads only its lead, the lead's workers and itself."
    );
    tree(data, me)
        .filter(|t| !t.iter().any(|w| w == id))
        .map(|_| json!({"ok": false, "error": no}))
}

/// The families being deleted now, by their root.
static RUNNING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
static ENDED: Condvar = Condvar::new();

/// One family's delete, till it's dropped.
struct Running(String);

impl Running {
    /// None while another delete of the family runs, unless it's to `wait` for that one.
    fn claim(data: &Path, id: &str, wait: bool) -> Option<Running> {
        let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            // Looked up again after a wait: the root may have gone meanwhile.
            let root = root(data, id);
            if running.insert(root.clone()) {
                return Some(Running(root));
            }
            if !wait {
                return None;
            }
            running = ENDED.wait(running).unwrap_or_else(|e| e.into_inner());
        }
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
        running.remove(&self.0);
        ENDED.notify_all();
    }
}

/// The root of `id`'s family. A worker whose family's root went first is a family of its own.
fn root(data: &Path, id: &str) -> String {
    Some(place(data, id).0)
        .filter(|r| core::session_dir(data, r).exists())
        .unwrap_or_else(|| id.to_string())
}

/// `delete <id> [--branch keep|delete] [--delete-in <repo>]…`: its workers, deepest first, then itself. With none,
/// the plain delete. One already under way ends first: what it left, if anything, is done here.
pub fn delete(data: &Path, id: &str, drop: &Chosen) -> io::Result<Value> {
    let _running = Running::claim(data, id, true);
    delete_claimed(data, id, drop)
}

fn delete_claimed(data: &Path, id: &str, drop: &Chosen) -> io::Result<Value> {
    let dir = core::session_dir(data, id);
    // Gone already, by the delete before this one.
    if !dir.join("session.json").exists() {
        return Ok(core::session::gone(&dir));
    }
    let record = dir.join(CLOSING);
    let drop = read_json::<Value>(&record).map_or(drop.clone(), |r| Chosen::of(&r["drop"]));
    // An archived chat's branches go with it, its workers' too: none is kept [D181].
    let archived = dir.join("archived").exists();
    let drop = &if archived { Chosen::All(true) } else { drop };
    {
        let _family = family_lock(data, &root(data, id))?;
        crate::agent::new::settle(data, id)?;
        // Under the lock, so a first start can't slip in between the look and the delete.
        if below(data, id).is_empty() && !record.exists() {
            return sessions::delete(data, id, drop, "delete");
        }
        if !record.exists() || archived {
            write_json(&record, &json!({"drop": drop}))?;
        }
    }
    let (mut kept, mut left) = (vec![], vec![]);
    // A start already being made finishes or fails before its family is counted.
    let started = Instant::now();
    loop {
        let mut family = below(data, id);
        let ids: Vec<String> = family.iter().map(|r| r.wid.clone()).collect();
        if make::making(&ids) && started.elapsed() < Duration::from_secs(30) {
            thread::sleep(Duration::from_millis(100));
            continue;
        }
        family.retain(|r| {
            let dir = core::session_dir(data, &r.wid);
            dir.join("session.json").exists()
                || (!dir.join(core::worktrees::RETAINED).exists()
                    && core::session::lifecycle(&dir) != (None, Value::Null))
        });
        if family.is_empty() {
            break;
        }
        family.sort_by_key(|r| std::cmp::Reverse(r.depth));
        // Deepest first; those at one depth side by side, a few at a time.
        let mut done = vec![];
        for level in family.chunk_by(|a, b| a.depth == b.depth) {
            for batch in level.chunks(8) {
                done.extend(thread::scope(|t| {
                    let each: Vec<_> = (batch.iter())
                        .map(|r| t.spawn(|| sessions::unswept(data, &r.wid, drop, "delete")))
                        .collect();
                    let joined = each.into_iter().map(|h| h.join());
                    joined
                        .map(|d| d.unwrap_or_else(|_| Err(io::Error::other("delete panicked"))))
                        .collect::<Vec<_>>()
                }));
            }
        }
        let mut failed_delete = vec![];
        for (r, done) in family.iter().zip(done) {
            match done {
                Ok(reply) => {
                    kept.extend(
                        reply["kept_branches"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .cloned(),
                    );
                    // Named, as the toast shows it under the chat's title.
                    let named = reply["left"].as_array().into_iter().flatten();
                    let named = named.map(|l| format!("{}: {}", r.title, l.as_str().unwrap_or("")));
                    left.extend(named.map(Value::from));
                }
                Err(e) => {
                    let msg = format!("{}: {e}", r.title);
                    failed_delete.push(msg.clone());
                    left.push(msg.into());
                }
            }
        }
        // Keep `family-delete.json` if a worker couldn't be deleted at all, so `resume` retries it
        // instead of deleting the lead and permanently orphaning the surviving worker.
        if !failed_delete.is_empty() {
            return Err(io::Error::other(failed_delete.join("; ")));
        }
        // One that left something never keeps the rest: each is tried once, then the chat goes.
        if !left.is_empty() {
            break;
        }
    }
    let mut reply = sessions::delete(data, id, drop, "delete")?;
    if let Some(all) = reply["kept_branches"].as_array_mut() {
        all.extend(kept);
    }
    if let Some(all) = reply["left"].as_array_mut() {
        all.extend(left);
    }
    Ok(reply)
}

/// Retries family deletes on the daemon's passes with exponential backoff; archive recovery runs once at startup.
pub(super) fn resume(data: &Path, looked: &BTreeSet<String>) {
    static DONE: AtomicBool = AtomicBool::new(false);
    static BACKOFF: Mutex<Option<std::collections::HashMap<String, (u32, Instant)>>> =
        Mutex::new(None);
    if !DONE.swap(true, Ordering::SeqCst) {
        let all = data.to_path_buf();
        thread::spawn(move || sessions::freed::sweep(&all));
    }
    let now = Instant::now();
    for id in looked {
        if !core::session_dir(data, id).join(CLOSING).exists() {
            if let Some(b) = BACKOFF.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
                b.remove(id);
            }
            continue;
        }
        let ready = BACKOFF
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .and_then(|b| b.get(id))
            .is_none_or(|(_, next)| now >= *next);
        if ready && let Some(running) = Running::claim(data, id, false) {
            let data = data.to_path_buf();
            let id = id.clone();
            thread::spawn(move || {
                let _running = running;
                let failed = match delete_claimed(&data, &id, &Chosen::All(false)) {
                    Ok(reply) => reply["ok"] != true,
                    Err(e) => {
                        eprintln!("brigadierd: family delete {id}: {e}");
                        true
                    }
                };
                if failed {
                    let mut b = BACKOFF.lock().unwrap_or_else(|e| e.into_inner());
                    let entry = b
                        .get_or_insert_with(std::collections::HashMap::new)
                        .entry(id.clone())
                        .or_insert((0, Instant::now()));
                    entry.0 = entry.0.saturating_add(1);
                    let secs = match entry.0 {
                        1 => 5,
                        2 => 15,
                        3 => 45,
                        4 => 120,
                        _ => 300,
                    };
                    entry.1 = Instant::now() + Duration::from_secs(secs);
                } else if let Some(b) = BACKOFF.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
                    b.remove(&id);
                }
            });
        }
    }
}
