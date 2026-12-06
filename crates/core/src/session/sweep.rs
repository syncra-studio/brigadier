//! The daemon's start: an archive, restore or delete cut short finishes or rolls back.

use super::{
    ARCHIVED, FAILED, Guard, INTENT, clear, delete, holder, intent, shared_claim, sharers, stopped,
};
use crate::{Spec, data_of, ids, session_dir, worktrees, write_atomic};
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::path::Path;
use std::{fs, io};

/// Rolls back a restore cut short: its worktree is freed again, unless another session still
/// works there unarchived [D1080]; a claim another session works in stays, as archive left it.
fn undo_restore(spec: &Spec) -> io::Result<()> {
    let (others, _held) = sharers(spec)?;
    if others.iter().any(|o| !o.dir.join(ARCHIVED).exists()) {
        return Ok(());
    }
    // What a guard kept stays.
    let may = super::litter::guarded(spec, Guard::Lossless);
    let free = |rec: &Path| match may(rec) {
        true => worktrees::free(rec),
        false => Ok(()),
    };
    free(&holder(spec, &others))?;
    let data = data_of(spec);
    crate::folder::claims(&spec.dir)
        .iter()
        .try_for_each(|(_, rec)| {
            let _one = worktrees::lock(rec)?;
            match shared_claim(&data, spec, rec) {
                true => Ok(()),
                false => free(rec),
            }
        })
}

/// Whether an archive is begun and not yet finished, nor cancelled by a restore or a delete.
pub fn archiving(dir: &Path) -> bool {
    intent(dir).is_some_and(|i| i["op"] == "archive")
}

/// An archive's second half, under its lock: one begun and still recorded, the one begun `at` when
/// given, has its host stopped and finishes [D32]; a host that won't stop leaves the session as it was.
pub fn finish(
    spec: &Spec,
    at: Option<u64>,
    stop: impl FnOnce() -> io::Result<()>,
) -> io::Result<()> {
    let _one = worktrees::lock(&spec.dir)?;
    let due = |i: Value| i["op"] == "archive" && at.is_none_or(|at| i["at"].as_u64() == Some(at));
    match intent(&spec.dir).is_some_and(due) {
        true => stopped(spec, stop),
        false => Ok(()),
    }
}

/// At the daemon's start, after `worktrees::sweep`'s own: a delete cut short runs again with the choice it was given.
pub fn sweep(data: &Path) {
    for id in ids(data) {
        let dir = session_dir(data, &id);
        let Some(cut) = intent(&dir) else { continue };
        // One whose host wasn't stopped yet goes on from the CLI's pass, which stops it first.
        if !matches!(cut["op"].as_str(), Some("archive" | "restore"))
            && cut["stopping"] != true
            && let (Ok(spec), Ok(f)) = (crate::load(data, &id), crate::fold(&dir, false))
        {
            delete(&spec, &f.fold, &super::Chosen::of(&cut["drop_branch"]));
        }
    }
}

/// Each archive cut short finishes, its host stopped first, which may not have been, and each restore cut short rolls
/// back (the session stays archived): off the daemon's start, for a worktree may be big to remove. Whether one
/// couldn't, as while the git a daemon left is still at work there. An archive begun at `since` or later is
/// the running daemon's to finish [D32].
pub fn cut(data: &Path, since: u64, stop: impl Fn(&str) -> io::Result<()>) -> bool {
    let mut left = false;
    for id in ids(data) {
        let dir = session_dir(data, &id);
        let op = || intent(&dir).and_then(|i| i["op"].as_str().map(str::to_string));
        let theirs =
            || intent(&dir).is_some_and(|i| i["at"].as_u64().is_some_and(|at| at >= since));
        if matches!(op().as_deref(), Some("archive" | "restore"))
            && !(op().as_deref() == Some("archive") && theirs())
            && let Ok(_one) = worktrees::lock(&dir)
            && let Ok(spec) = crate::load(data, &id)
        {
            // Read again: one at work now, which held the lock, has finished since.
            let done = match op().as_deref() {
                Some("archive") => {
                    stopped(&spec, || stop(&id)).inspect_err(|e| failed(&dir, e, since))
                }
                Some("restore") => undo_restore(&spec).and_then(|()| clear(&dir, INTENT)),
                _ => continue,
            };
            if let Err(e) = done {
                eprintln!("brigadierd: what cut short {id}: {e}");
                left = true;
            }
        }
    }
    left
}

/// What an archive cut short couldn't do, written for its toast as the daemon's own pass does [D32];
/// the same error again in this start's tries (since `since`) keeps the first one's time, so it shows once.
fn failed(dir: &Path, e: &io::Error, since: u64) {
    let error = e.to_string();
    let had = fs::read(dir.join(FAILED)).ok();
    if had
        .and_then(|t| serde_json::from_slice::<Value>(&t).ok())
        .is_some_and(|h| h["error"] == error && h["at"].as_u64().is_some_and(|at| at >= since))
    {
        return;
    }
    let told = json!({"error": error, "at": now_ms()}).to_string();
    if let Err(e) = write_atomic(&dir.join(FAILED), told.as_bytes()) {
        eprintln!("brigadierd: archive of {}: {e}", dir.display());
    }
}
