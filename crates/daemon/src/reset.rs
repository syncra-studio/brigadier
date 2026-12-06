//! The daemon's pass for a chat's carry-on at its usage limit's reset [C34, C54].

use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

/// Carries a chat on once its usage limit's reset has passed [C34, C54]: its row's `reset.due`
/// against the clock each pass, as a held worker's Wait is [D2028], so a Mac asleep at the reset
/// carries on at its first pass awake, a restart loses nothing and a newer reset replaces an older
/// one. Off the loop, once at a time per chat; the command checks it all again under its fence.
/// A limit given no reset time is asked every few minutes while it has none: the command reads its
/// account's usage for one, and a read that failed or found none is tried again.
pub fn at_reset(data: &Path, rows: &BTreeMap<String, Value>) {
    static GOING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
    // Each chat's limit given no time, by its row's `finished`, and when it was last asked.
    static ASKED: Mutex<BTreeMap<String, (Value, u64)>> = Mutex::new(BTreeMap::new());
    const AGAIN_MS: u64 = 5 * 60 * 1000;
    let now = brigadier_frames::log::now_ms();
    let mut asked = ASKED.lock().unwrap();
    asked.retain(|id, _| rows.contains_key(id));
    let mut due = |id: &String, r: &Value| {
        // A worker's limit may hold behind its routing card, waiting on the user: its reset still
        // carries on a message waiting for it [D2028].
        let held = !r["worker"].is_null() && r["state"] == "waiting_answer";
        let limited = r["state"] == "limited" || held;
        if limited && r["reset"]["held"] == "unknown" {
            let fresh = (asked.get(id))
                .is_none_or(|(at, when)| *at != r["finished"] || now >= when + AGAIN_MS);
            if fresh {
                asked.insert(id.clone(), (r["finished"].clone(), now));
            }
            return fresh;
        }
        limited && r["reset"]["due"].as_u64().is_some_and(|at| at <= now)
    };
    let due: Vec<&String> = rows
        .iter()
        .filter(|(id, r)| due(id, r))
        .map(|(id, _)| id)
        .collect();
    drop(asked);
    for id in due {
        if !GOING.lock().unwrap().insert(id.clone()) {
            continue;
        }
        let (data, id) = (data.to_path_buf(), id.clone());
        thread::spawn(move || {
            let failed = match brigadier::run(&data, &["reset".into(), id.clone()]) {
                Ok(r) if r["ok"] == true || r["error"] == "not_due" => false,
                Ok(r) => {
                    eprintln!("brigadierd: reset {id}: {}", r["error"]);
                    true
                }
                Err(e) => {
                    eprintln!("brigadierd: reset {id}: {e}");
                    true
                }
            };
            // A refused try (trust, a level) waits a minute before the next, not every pass.
            if failed {
                thread::sleep(Duration::from_secs(60));
            }
            GOING.lock().unwrap().remove(&id);
        });
    }
}
