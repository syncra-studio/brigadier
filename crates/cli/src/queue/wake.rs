//! A queue change wakes the daemon's pass and its open threads, so the change and the message it
//! delivered go out together, at once, not at their next ticks [D30].

use super::Queue;
use brigadier_core as core;
use std::path::Path;
use std::sync::{Condvar, Mutex};
use std::time::Duration;
use std::{fs, io};

/// How many times a queue changed in this process.
static CHANGED: (Mutex<u64>, Condvar) = (Mutex::new(0), Condvar::new());

/// Writes the queue as a new file renamed into place, and wakes whoever waits on a change. Beside
/// it, `queue.waiting` is there while a step's end has something to hand over, so an agent's hook
/// starts Brigadier only then; without it a row goes at the turn's end instead, never lost.
pub(super) fn write(dir: &Path, q: &Queue) -> io::Result<()> {
    let mark = dir.join("queue.waiting");
    let waits = !q.ready("next").is_empty();
    if waits {
        let _ = fs::write(&mark, []);
    }
    core::write_atomic(&dir.join("queue.json"), &serde_json::to_vec(q)?)?;
    if !waits {
        let _ = fs::remove_file(&mark);
    }
    now();
    Ok(())
}

/// Wakes whoever waits on a change: a queue's, or a message held beside it.
pub fn now() {
    *CHANGED.0.lock().unwrap() += 1;
    CHANGED.1.notify_all();
}

/// Waits until a queue changed after count `seen`, at most `most`; answers the count now.
pub fn changed(seen: u64, most: Duration) -> u64 {
    let (count, wake) = &CHANGED;
    *wake
        .wait_timeout_while(count.lock().unwrap(), most, |n| *n == seen)
        .unwrap()
        .0
}

/// Whether a `!` shell command is currently running in this session.
pub fn running(dir: &Path) -> io::Result<bool> {
    Ok(!super::read(dir)?.running.is_empty())
}

/// Drops queued/editing worker messages whose target worker was cut off by a rewind (caller holds `queue.lock`).
pub fn drop_rewound(dir: &Path, cut: &[String]) -> io::Result<()> {
    if cut.is_empty() {
        return Ok(());
    }
    super::locked(dir, |q| {
        q.items
            .retain(|i| i.to.as_deref().is_none_or(|t| !cut.iter().any(|c| c == t)));
        if q.editing
            .as_ref()
            .and_then(|e| e.to.as_deref())
            .is_some_and(|t| cut.iter().any(|c| c == t))
        {
            q.editing = None;
        }
        Ok(())
    })
}
