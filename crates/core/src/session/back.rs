//! Restore: an archived session back, its worktree and claims on their branches, its work
//! uncommitted again, or why it stays a commit [D180].

use super::{ARCHIVED, FAILED, INTENT, SETUP, clear, holder, intent, record, sharers};
use crate::{Spec, projects, worktrees, write_atomic};
use brigadier_frames::log::now_ms;
use serde_json::json;
use std::io;
use std::path::{Path, PathBuf};

/// Puts each claim of a folder chat back on its branch, as `worktrees::restore` does a session's;
/// one that fails frees those it brought back, so the chat stays archived whole [D3105]. Why any
/// work stays a commit.
fn restore_claims(dir: &Path, picks: &[String]) -> io::Result<Vec<String>> {
    let (mut back, mut notes): (Vec<PathBuf>, Vec<String>) = (vec![], vec![]);
    for (_, rec) in crate::folder::claims(dir) {
        let _one = worktrees::lock(&rec)?;
        let was = worktrees::present(&rec);
        match worktrees::restore(&rec, picks) {
            Ok(note) => notes.extend(note),
            Err(e) => {
                for rec in back {
                    let _one = worktrees::lock(&rec)?;
                    worktrees::free(&rec)?;
                }
                return Err(e);
            }
        }
        if !was {
            back.push(rec);
        }
    }
    Ok(notes)
}

/// Brings an archived session back: its worktree again on its branch, with its files to copy.
pub fn restore(data: &Path, spec: &Spec) -> io::Result<()> {
    let _one = worktrees::lock(&spec.dir)?;
    // One still archiving is called off, marked archived as it began: one that fails stays archived [D32].
    let called_off = !spec.dir.join(ARCHIVED).exists();
    if called_off {
        let Some(begun) = intent(&spec.dir).filter(|i| i["op"] == "archive") else {
            return Ok(());
        };
        let at = begun["at"].as_u64().unwrap_or_else(now_ms);
        write_atomic(&spec.dir.join(ARCHIVED), at.to_string().as_bytes())?;
    }
    record(&spec.dir, &json!({"op": "restore"}))?;
    // A shared worktree comes back for any of its users, from its holder's record [D1080].
    let (others, _held) = sharers(spec)?;
    let holder = holder(spec, &others);
    let was = worktrees::present(&holder);
    // An archive cut short may have left a killed git's lock in the folder [D32]; one still held stays.
    let _ = worktrees::checkpoint::index_settled(&holder);
    let project = spec
        .project
        .as_deref()
        .and_then(|id| projects::get(data, id).ok());
    let picks = project
        .as_ref()
        .map(|p| p.include.clone())
        .unwrap_or_default();
    let restored = worktrees::restore(&holder, &picks)
        .and_then(|note| Ok(note.into_iter().chain(restore_claims(&spec.dir, &picks)?)));
    let notes: Vec<String> = match restored {
        Ok(notes) => notes.collect(),
        // Rolled back: it stays archived and can be restored again.
        Err(e) => {
            if !worktrees::present(&holder) {
                clear(&spec.dir, INTENT)?;
            }
            return Err(e);
        }
    };
    // Work that stays a commit is said once, in the toast an archive's outcome takes [D180].
    if !notes.is_empty() {
        let said = format!(
            "“{}” is back. {}",
            crate::share::title(spec),
            notes.join(" ")
        );
        let told = json!({"warning": said, "at": now_ms()});
        write_atomic(&spec.dir.join(FAILED), told.to_string().as_bytes())?;
    }
    // Restore always re-runs setup in trusted projects before the next turn [D263]; a shared
    // worktree's, only when this brought it back: another user may be running it now. An archive
    // called off before it freed anything (Undo) left the folder as it was.
    let kept = was && called_off;
    if project.is_some_and(|p| p.trusted == Some(true)) && !kept && (others.is_empty() || !was) {
        for name in SETUP {
            clear(&holder, name)?;
        }
    }
    clear(&spec.dir, ARCHIVED)?;
    clear(&spec.dir, INTENT)
}
