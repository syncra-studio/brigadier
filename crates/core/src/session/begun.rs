//! A delete's first mark, recorded before its host stops [D35].

use super::{Chosen, INTENT, clear, intent, record};
use crate::worktrees;
use serde_json::json;
use std::io;
use std::path::Path;

/// A delete's first mark, before its host stops [D35]: its row goes at once and it takes no new
/// work; one cut short (`stopping`) goes on at the daemon's next start, its host stopped first.
/// One already recorded (a delete again, an archive or restore under way) stays.
pub fn begin_delete(dir: &Path, chosen: &Chosen) -> io::Result<()> {
    let _one = worktrees::lock(dir)?;
    if intent(dir).is_some() || !dir.join("session.json").exists() {
        return Ok(());
    }
    let at = brigadier_frames::log::now_ms();
    let begun = json!({"op": "delete", "drop_branch": chosen, "stopping": true, "at": at});
    record(dir, &begun)
}

/// A delete begun, here or before a crash, whose host wouldn't stop or whose log couldn't be read:
/// nothing went, so the session is as it was and its row comes back.
pub fn unbegin_delete(dir: &Path) -> io::Result<()> {
    let _one = worktrees::lock(dir)?;
    match intent(dir).is_some_and(|i| i["stopping"] == true) {
        true => clear(dir, INTENT),
        false => Ok(()),
    }
}

/// A delete begun before `before` (ms) whose host never stopped, a crash between: the caller's to
/// go on with. One begun since is still at work in this process, never claimed twice.
pub fn stopping(dir: &Path, before: u64) -> Option<Chosen> {
    let cut = intent(dir).filter(|i| i["op"] == "delete" && i["stopping"] == true)?;
    if cut["at"].as_u64().is_some_and(|at| at >= before) {
        return None;
    }
    Some(Chosen::of(&cut["drop_branch"]))
}
