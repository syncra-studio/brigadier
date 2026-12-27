//! What a message's lead says once in a conversation (a side chat's note, Overnight's line): told
//! again only once it changed, or a compaction or a fresh conversation forgot it.

use super::{epoch, fresh, hash};
use crate::{Spec, fold::Fold, write_atomic};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, PoisonError};

/// What a message tells, by session folder: each marker file and its hash, until the message went
/// through (`told`).
type Pending = HashMap<PathBuf, Vec<(&'static str, String)>>;
static PENDING: LazyLock<Mutex<Pending>> = LazyLock::new(Default::default);

/// Whether `spec`'s agent doesn't know `text` yet, by what its marker `file` says it was told last.
/// If so the message says it, and `told` keeps it once that went through.
pub(crate) fn due(spec: &Spec, f: &Fold, file: &'static str, text: &str) -> bool {
    let was: Value = (fs::read(spec.dir.join(file)).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    // Sent isn't read: only its agent's own reply says so, as a Resume may send it again.
    let cid = was["cid"].as_str().unwrap_or("");
    let read = (f.replies.get(cid)).is_some_and(|r| r["error"].is_null());
    let knows = read && !fresh(spec, f) && was["epoch"] == epoch(f).as_str();
    let h = hash(text);
    if knows && was["hash"] == h.as_str() {
        return false;
    }
    let mut pending = PENDING.lock().unwrap_or_else(PoisonError::into_inner);
    pending.entry(spec.dir.clone()).or_default().push((file, h));
    true
}

/// The message went through: what it told is what the agent knows now. A refused or failed one
/// leaves it for the next message.
pub fn told(dir: &Path, reply: &Value) {
    let now = (PENDING.lock().unwrap_or_else(PoisonError::into_inner)).remove(dir);
    let Some(now) = now.filter(|_| reply["ok"] == true) else {
        return;
    };
    // The conversation it went to, a fresh one's once it started.
    if let Ok(f) = crate::fold(dir, true) {
        let epoch = epoch(&f.fold);
        for (file, hash) in now {
            let mark = json!({"hash": hash, "epoch": epoch, "cid": reply["cid"]}).to_string();
            let _ = write_atomic(&dir.join(file), mark.as_bytes());
        }
    }
}
