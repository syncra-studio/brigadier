//! Each session's saved thread has one owner [D503]: loading, folding on, saving and folding again
//! from the log happen under its lock, and a delete holds it too, so nothing lands in a session
//! being deleted [D35]. Watches and peeks get a copy to follow, which never saves; the threads
//! last viewed stay in memory, so going back folds only what's new.

use super::lock;
use brigadier_core::thread::Saved;
use brigadier_core::{session, session_dir};
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::io;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, TryLockError};

/// How many threads stay in memory, by when they were last viewed.
const RECENT: usize = 24;
/// Recent rows kept warm in memory per cached thread for instant session switches.
const WARM_TAIL: usize = 2000;

type Entry = Arc<Mutex<Option<Saved>>>;

/// One a panic left half folded goes from memory: it loads again from disk.
fn emptied<'a>(
    entry: &Entry,
    mut held: MutexGuard<'a, Option<Saved>>,
) -> MutexGuard<'a, Option<Saved>> {
    entry.clear_poison();
    *held = None;
    held
}

fn held(entry: &Entry) -> MutexGuard<'_, Option<Saved>> {
    (entry.lock()).unwrap_or_else(|e| emptied(entry, e.into_inner()))
}

#[derive(Default)]
pub(super) struct Store {
    entries: Mutex<HashMap<String, Entry>>,
    recent: Mutex<VecDeque<String>>,
}

impl Store {
    fn entry(&self, id: &str) -> Entry {
        let mut entries = lock(&self.entries);
        entries.entry(id.into()).or_default().clone()
    }

    /// The session's thread, folded to the log's end as a copy to follow without blocking on fsync.
    pub(super) fn copy(&self, data: &Path, id: &str) -> io::Result<Saved> {
        let entry = self.entry(id);
        let mut held = held(&entry);
        let copy = advance(&mut held, &session_dir(data, id), false)?.clone();
        drop(held);
        self.viewed(id);
        Ok(copy)
    }

    /// Folds on and saves a session whose turn ended, or one never saved; out of memory after,
    /// unless it was viewed lately. An archived one's saved copy goes instead (one left by an
    /// archive cut short or run without the daemon too).
    pub(super) fn catch_up(&self, data: &Path, id: &str) {
        let entry = self.entry(id);
        let mut held = held(&entry);
        let dir = session_dir(data, id);
        if archived(&dir) {
            *held = None;
            Saved::fresh(&dir);
            return;
        }
        if let Err(e) = advance(&mut held, &dir, true) {
            eprintln!("brigadierd: thread {id}: {e}");
        }
        if !lock(&self.recent).iter().any(|r| r == id) {
            *held = None;
        }
    }

    /// A saved row couldn't be read: what was saved goes, and the next open folds from the log.
    pub(super) fn invalidate(&self, data: &Path, id: &str) {
        let entry = self.entry(id);
        let mut held = held(&entry);
        *held = None;
        Saved::fresh(&session_dir(data, id));
    }

    /// Runs `delete` while holding & dropping cached `thread/rows` handles for ALL `ids`
    /// (e.g. a parent session plus its worker family, or a multi-ID batch).
    /// Releases open `thread/rows` handles BEFORE `delete` runs (required on Windows so
    /// `remove_tree` never hits `ERROR_DIR_NOT_EMPTY`), then evicts all entries from RAM.
    pub(super) fn deleting_many<T>(&self, ids: &[String], delete: impl FnOnce() -> T) -> T {
        // Lock in sorted order to avoid lock-ordering deadlocks across concurrent deletes.
        let mut sorted: Vec<String> = ids.iter().filter(|s| !s.is_empty()).cloned().collect();
        sorted.sort();
        sorted.dedup();
        let entries: Vec<(String, Entry)> = sorted
            .iter()
            .map(|id| (id.clone(), self.entry(id)))
            .collect();
        let mut guards: Vec<_> = entries.iter().map(|(_, e)| held(e)).collect();
        for held in &mut guards {
            **held = None;
        }
        let out = delete();
        drop(guards);
        for id in &sorted {
            self.evict(id);
        }
        out
    }

    /// Removes `id` from both `entries` and `recent` once deleted (zero RAM leak).
    pub(super) fn evict(&self, id: &str) {
        lock(&self.recent).retain(|r| r != id);
        let mut entries = lock(&self.entries);
        // Only remove from the map if no other thread holds a strong reference to the mutex.
        if entries.get(id).is_some_and(|e| Arc::strong_count(e) == 1) {
            entries.remove(id);
        }
    }

    /// Runs `archive` holding the session's thread: releases open `thread/rows` handles first,
    /// and deletes `thread/` once archived [D513].
    pub(super) fn archiving(
        &self,
        data: &Path,
        ids: &[String],
        archive: impl FnOnce() -> Value,
    ) -> Value {
        self.deleting_many(ids, || {
            let out = archive();
            if out["ok"] == true {
                for id in ids {
                    let dir = session_dir(data, id);
                    if archived(&dir) {
                        Saved::fresh(&dir);
                    }
                }
            }
            out
        })
    }

    fn viewed(&self, id: &str) {
        let mut recent = lock(&self.recent);
        recent.retain(|r| r != id);
        recent.push_front(id.into());
        while recent.len() > RECENT {
            let old = recent.pop_back().unwrap();
            // One in use is let go by its next catch-up instead.
            if let Some(entry) = lock(&self.entries).get(&old) {
                match entry.try_lock() {
                    Ok(mut held) => *held = None,
                    Err(TryLockError::Poisoned(e)) => drop(emptied(entry, e.into_inner())),
                    Err(TryLockError::WouldBlock) => {}
                }
            }
        }
    }
}

/// Loads the saved thread if it isn't in memory, folds on and saves; a rewind, a replaced log or a
/// row that can't be read folds it again from the log.
/// An archived session is folded to view but never saved [D513].
fn advance<'a>(
    held: &'a mut Option<Saved>,
    dir: &Path,
    persist: bool,
) -> io::Result<&'a mut Saved> {
    let save = persist && !archived(dir);
    let saved = held.get_or_insert_with(|| Saved::load(dir));
    saved.advance(dir, save)?;
    if saved.rewound || saved.thread.items.broken() {
        *saved = Saved::fresh(dir);
        saved.advance(dir, save)?;
    }
    saved.thread.settle();
    let keep_from = saved.thread.items.len().saturating_sub(WARM_TAIL);
    saved.thread.items.unload_before(keep_from);
    Ok(saved)
}

fn archived(dir: &Path) -> bool {
    session::lifecycle(dir).0.is_some() || session::archiving(dir)
}
