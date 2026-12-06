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
    let begun = json!({"op": "delete", "drop_branch": chosen, "stopping": true});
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

/// A delete begun whose host never stopped, a crash between: the caller's to go on with.
pub fn stopping(dir: &Path) -> Option<Chosen> {
    let cut = intent(dir).filter(|i| i["op"] == "delete" && i["stopping"] == true)?;
    Some(Chosen::of(&cut["drop_branch"]))
}
