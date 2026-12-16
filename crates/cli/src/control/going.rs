//! What the daemon's passes do off its loop, one at a time each.

use super::answer_as;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::{Mutex, PoisonError};
use std::thread;

/// A key one thread works on, let go as this drops, so a panic never holds it.
pub(crate) struct Going<T: Ord + 'static>(&'static Mutex<BTreeSet<T>>, T);

/// Takes `key`, or none while another thread has it.
pub(crate) fn enter<T: Ord + Clone>(
    going: &'static Mutex<BTreeSet<T>>,
    key: T,
) -> Option<Going<T>> {
    let mut keys = going.lock().unwrap_or_else(PoisonError::into_inner);
    keys.insert(key.clone()).then(|| Going(going, key))
}

impl<T: Ord> Drop for Going<T> {
    fn drop(&mut self) {
        let mut keys = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        keys.remove(&self.1);
    }
}

/// Brigadier's own answer to an exact repeat of a command allowed for the session, which its
/// agent's CLI asks again [D389].
pub fn repeats(data: &Path, rows: &BTreeMap<String, Value>) {
    static ANSWERING: Mutex<BTreeSet<(String, String)>> = Mutex::new(BTreeSet::new());
    for (id, row) in rows {
        let Some(request) = row["reason"]["repeat"].as_str() else {
            continue;
        };
        let Some(going) = enter(&ANSWERING, (id.clone(), request.into())) else {
            continue;
        };
        let data = data.to_path_buf();
        thread::spawn(move || {
            let (id, request) = &going.1;
            let _ = answer_as(&data, id, request, "allow", None, "brigadier");
        });
    }
}

/// A session the user stopped or paused that its CLI woke on its own (a background task ended):
/// stopped again at once, as the user left it, by the same hand [D90, D95].
pub fn hush(data: &Path, rows: &BTreeMap<String, Value>) {
    static HUSHING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
    for (id, row) in rows {
        let Some(by) = row["woke"].as_str() else {
            continue;
        };
        let Some(going) = enter(&HUSHING, id.clone()) else {
            continue;
        };
        let (data, by) = (data.to_path_buf(), by.to_string());
        let from = row["woke_from"]
            .as_str()
            .filter(|_| by == "lead")
            .map(String::from);
        thread::spawn(move || {
            let id = &going.1;
            if let Err(e) = crate::queue::stop(&data, id, &by, from.as_deref()) {
                eprintln!("brigadierd: hush {id}: {e}");
            }
        });
    }
}
