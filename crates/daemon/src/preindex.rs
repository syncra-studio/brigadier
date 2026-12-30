//! Background Regime 1 hand-off pre-indexing: once a session finishes a turn past ~70% of its
//! renewal line, runs incremental delta KEEP into `<session>/helper-kept.json` under an advisory
//! lockfile while the user reads or types, so the next renewal assembles in < 5 ms.

use super::lock;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

/// Sessions currently pre-indexing in this daemon, mapped to their cooperative cancellation flag.
static GOING: Mutex<BTreeMap<String, Arc<AtomicBool>>> = Mutex::new(BTreeMap::new());

/// Evicts a deleted session and cancels any in-flight pre-index immediately.
pub(super) fn evict(id: &str) {
    if let Some(cancel) = lock(&GOING).remove(id) {
        cancel.store(true, Ordering::SeqCst);
    }
}

/// Spawns silent Regime 1 pre-indexing after a live turn ends once context approaches the line.
pub(super) fn turn_ended(data: &Path, row: &Value, had_prev: bool) {
    if !had_prev || row["running"] == true {
        return;
    }
    if !matches!(row["archived"], Value::Null | Value::Bool(false)) {
        return;
    }
    let Some(id) = row["id"].as_str().filter(|s| !s.is_empty()) else {
        return;
    };
    // Cheap pre-filter before touching disk or spawning a thread (`preindex` checks exact 70% line).
    let used = row["context"]["used"].as_u64().unwrap_or(0);
    if used < 30_000 {
        return;
    }
    let cancel = {
        let mut g = lock(&GOING);
        if g.contains_key(id) {
            return;
        }
        let flag = Arc::new(AtomicBool::new(false));
        g.insert(id.to_string(), Arc::clone(&flag));
        flag
    };
    let (data, id) = (data.to_path_buf(), id.to_string());
    thread::spawn(move || {
        if !cancel.load(Ordering::SeqCst)
            && let Ok(spec) = brigadier_core::load(&data, &id)
            && let Ok(f) = brigadier_core::fold(&spec.dir, true)
        {
            let told = brigadier::routing::told(&data, &spec);
            brigadier_core::handoff::helper::preindex(&told, &f.fold, Arc::clone(&cancel));
        }
        let mut g = lock(&GOING);
        if g.get(&id).is_some_and(|cur| Arc::ptr_eq(cur, &cancel)) {
            g.remove(&id);
        }
    });
}
