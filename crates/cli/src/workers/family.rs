//! Deleting a session deletes its whole worker family, after one confirm [D3017]. The confirm
//! lists each worker's branch with work that never landed, and one choice keeps them all
//! (uncommitted work committed first, as every delete does) or deletes them too. The delete is
//! recorded under the family's lock first, so no start or result goes into the family after it,
//! and a delete cut short by a crash goes on from its record.

use super::{CLOSING, below, family_lock, make, place, read_json, write_json};
use crate::sessions;
use brigadier_core::{self as core, session::Chosen};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashSet};
use std::io;
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

/// `delete <id> [--branch keep|delete] [--delete-in <repo>]…`: its workers, deepest first, then itself. With none,
/// the plain delete.
pub fn delete(data: &Path, id: &str, drop: &Chosen) -> io::Result<Value> {
    let record = core::session_dir(data, id).join(CLOSING);
    let drop = &read_json::<Value>(&record).map_or(drop.clone(), |r| Chosen::of(&r["drop"]));
    {
        let (root, _) = place(data, id);
        // A worker whose family's root went first is a family of its own.
        let root = Some(root)
            .filter(|r| core::session_dir(data, r).exists())
            .unwrap_or_else(|| id.to_string());
        let _family = family_lock(data, &root)?;
        crate::agent::new::settle(data, id)?;
        // Under the lock, so a first start can't slip in between the look and the delete.
        if below(data, id).is_empty() && !record.exists() {
            return sessions::delete(data, id, drop, "delete");
        }
        if !record.exists() {
            // Each first: one in another's way keeps the whole family as it was.
            let workers = below(data, id)
                .into_iter()
                .map(|r| (r.wid, format!("{}: ", r.title)));
            for (wid, named) in workers.chain([(id.to_string(), String::new())]) {
                let hosts = crate::tabs::terminal::hosts(data, &wid);
                let blocked =
                    core::load(data, &wid).map(|s| core::session::delete_blocked(&s, &hosts));
                if let Ok(Err(e)) = blocked {
                    return Ok(
                        json!({"ok": false, "kept_branches": [], "left": [format!("{named}{e}")]}),
                    );
                }
            }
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
        for r in &family {
            match sessions::delete(data, &r.wid, drop, "delete") {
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
                Err(e) => left.push(format!("{}: {e}", r.title).into()),
            }
        }
        if !left.is_empty() {
            return Ok(json!({"ok": false, "kept_branches": kept, "left": left}));
        }
    }
    let mut reply = sessions::delete(data, id, drop, "delete")?;
    if let Some(all) = reply["kept_branches"].as_array_mut() {
        all.extend(kept);
    }
    Ok(reply)
}

/// Retries family deletes on the daemon's passes; archive recovery runs once at startup.
pub(super) fn resume(data: &Path, looked: &BTreeSet<String>) {
    static DONE: AtomicBool = AtomicBool::new(false);
    static RUNNING: Mutex<Option<HashSet<String>>> = Mutex::new(None);
    if !DONE.swap(true, Ordering::SeqCst) {
        let all = data.to_path_buf();
        thread::spawn(move || sessions::freed::sweep(&all));
    }
    for id in looked {
        if core::session_dir(data, id).join(CLOSING).exists()
            && RUNNING
                .lock()
                .unwrap()
                .get_or_insert_with(HashSet::new)
                .insert(id.clone())
        {
            let data = data.to_path_buf();
            let id = id.clone();
            thread::spawn(move || {
                if let Err(e) = delete(&data, &id, &Chosen::All(false)) {
                    eprintln!("brigadierd: family delete {id}: {e}");
                }
                RUNNING.lock().unwrap().as_mut().map(|r| r.remove(&id));
            });
        }
    }
}
