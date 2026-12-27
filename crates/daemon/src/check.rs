//! A session's turn end, off the daemon's loop: a summary turn's end, however it ended, frees
//! the tools [rev 3 §2.2].

use brigadier_core as core;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::thread;

/// A session's turn just ended: judged off the daemon's loop.
pub fn turn_ended(data: &Path, row: &Value, was: Option<&(Value, bool, Option<u64>)>, looked: u64) {
    let id = row["id"].as_str().unwrap_or("");
    brigadier::rename::auto::maybe(data, row, was, looked);
    // No thread for each session at startup: few hold one.
    if !core::summary::flag(&core::session_dir(data, id)).exists() {
        return;
    }
    let (data, id): (PathBuf, String) = (data.into(), id.into());
    thread::spawn(move || check(&data, &id));
}

fn check(data: &Path, id: &str) -> Option<()> {
    let dir = core::session_dir(data, id);
    let f = core::fold(&dir, true).ok()?.fold;
    if f.turn.is_none() {
        let _ = std::fs::remove_file(core::summary::flag(&dir));
    }
    Some(())
}
