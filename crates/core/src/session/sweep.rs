//! The daemon's start: an archive, restore or delete cut short finishes or rolls back.

use super::{ARCHIVED, FAILED, Guard, INTENT, clear, delete, hand, intent, shared_claim, stopped};
use crate::{Spec, data_of, ids, session_dir, worktrees, write_atomic};
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::fs::File;
use std::path::Path;
use std::{fs, io};

/// Rolls back a restore cut short: its worktree is freed again, unless another session still
/// works there unarchived [D1080]; a claim another session works in stays, as archive left it.
fn undo_restore(spec: &Spec, one: File) -> io::Result<()> {
    let (_locks, others, holder_dir, _held) = hand::lock_with_holder(spec, one)?;
    if !intent(&spec.dir).is_some_and(|i| i["op"] == "restore") {
        return Ok(());
    }
    if !others.iter().any(|o| !o.dir.join(ARCHIVED).exists()) {
        // What a guard kept stays.
        let may = super::litter::guarded(spec, Guard::Lossless);
        let free = |rec: &Path| match may(rec) {
            true => worktrees::free(rec),
            false => Ok(()),
        };
        free(&holder_dir)?;
        let data = data_of(spec);
        crate::folder::claims(&spec.dir)
            .iter()
            .try_for_each(|(_, rec)| {
                let _one = worktrees::lock(rec)?;
                match shared_claim(&data, spec, rec) {
                    true => Ok(()),
                    false => free(rec),
                }
            })?;
    }
    clear(&spec.dir, INTENT)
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
    let one = worktrees::lock(&spec.dir)?;
    let due = |i: Value| i["op"] == "archive" && at.is_none_or(|at| i["at"].as_u64() == Some(at));
    match intent(&spec.dir).is_some_and(due) {
        true => stopped(spec, one, stop),
        false => Ok(()),
    }
}

/// At the daemon's start, after `worktrees::sweep`'s own: a delete cut short runs again with the
/// choice it was given, and any orphan folder in `sessions/` missing `session.json` is swept.
pub fn sweep(data: &Path) {
    for id in ids(data) {
        let dir = session_dir(data, &id);
        prune_tmp(&crate::background::tmp(&dir));
        let Some(cut) = intent(&dir) else { continue };
        // One whose host wasn't stopped yet goes on from the CLI's pass, which stops it first.
        if !matches!(cut["op"].as_str(), Some("archive" | "restore"))
            && cut["stopping"] != true
            && let (Ok(spec), Ok(f)) = (crate::load(data, &id), crate::fold(&dir, false))
        {
            delete(&spec, &f.fold, &super::Chosen::of(&cut["drop_branch"]));
        }
    }
    sweep_orphans(data);
}

/// A session's `tmp` keeps what `brigadier check` and Bun leave there on every run only while it may
/// still be read: a check's log a day, its newest 50 whatever their age; Bun's unpacked native
/// libraries (`.bun-*`), which it unpacks again when missing, a day. Nothing else there is ours to
/// judge: previews, test copies and the agent's own files stay.
fn prune_tmp(tmp: &Path) {
    const DAY: std::time::Duration = std::time::Duration::from_secs(24 * 3600);
    const LOGS: usize = 50;
    let now = std::time::SystemTime::now();
    let mut logs = vec![];
    for e in fs::read_dir(tmp).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let check = name.starts_with("check-") && name.ends_with(".log");
        let Some(m) = e.metadata().ok().filter(|m| m.is_file()) else {
            continue;
        };
        let at = m.modified().unwrap_or(now);
        let old = now.duration_since(at).is_ok_and(|age| age > DAY);
        if (check || name.starts_with(".bun-")) && old {
            let _ = fs::remove_file(e.path());
        } else if check {
            logs.push((at, e.path()));
        }
    }
    logs.sort_by_key(|a| std::cmp::Reverse(a.0));
    logs.iter()
        .skip(LOGS)
        .for_each(|(_, p)| drop(fs::remove_file(p)));
}

/// Removes leftover `sessions/<id>/` directories that have no `session.json` and no `retained`
/// marker (e.g. interrupted after `session.json` was unlinked or resurrected by a racing writer).
fn sweep_orphans(data: &Path) {
    let sessions = data.join("sessions");
    let cutoff = std::time::SystemTime::now() - std::time::Duration::from_secs(30);
    for entry in fs::read_dir(&sessions).into_iter().flatten().flatten() {
        let path = entry.path();
        if !entry.file_type().is_ok_and(|t| t.is_dir()) {
            continue;
        }
        if path.join("session.json").exists() || path.join(worktrees::RETAINED).exists() {
            continue;
        }
        // Only sweep if no live create/delete holds `worktree.lock`, and either it carries a
        // cut-short delete/archive marker or has sat without `session.json` past the grace window.
        let cut = [
            INTENT,
            ARCHIVED,
            crate::worktree_setup::COPY_STAGE,
            "copying",
        ]
        .iter()
        .any(|f| path.join(f).exists());
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .is_ok_and(|at| at < cutoff);
        if !cut && !old {
            continue;
        }
        let lock_path = path.join("worktree.lock");
        let lock = if lock_path.exists() {
            match brigadier_frames::take_lock(&lock_path) {
                Ok(Some(lock)) => Some(lock),
                _ => continue,
            }
        } else {
            None
        };
        // Clean orphaned worktree registrations, refs, and merged/failed branches if `worktree.json`
        // survived without `session.json` (unlanded branches stay preserved via `drop: false`).
        if path.join(worktrees::RECORD).exists() {
            let _ = worktrees::delete(&path, false);
        }
        for (_, rec) in crate::folder::claims(&path) {
            if rec.join(worktrees::RECORD).exists() {
                let _ = worktrees::delete(&rec, false);
            }
        }
        worktrees::prune::unregister_under(&path);
        let _ = crate::background::drop_temp(&path);
        drop(lock);
        let _ = crate::os::trash_aside(data, &path);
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
            && let Ok(one) = worktrees::lock(&dir)
            && let Ok(spec) = crate::load(data, &id)
        {
            // Read again: one at work now, which held the lock, has finished since.
            let done = match op().as_deref() {
                Some("archive") => {
                    stopped(&spec, one, || stop(&id)).inspect_err(|e| failed(&dir, e, since))
                }
                Some("restore") => undo_restore(&spec, one),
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
