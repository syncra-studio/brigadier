//! A session's fold kept between reads: in this process, and for others in its checkpoint. Both are
//! only caches: losing them changes nothing but speed.

use crate::{Folded, fold_from, write_atomic};
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

const CHECKPOINT_EVERY: u64 = 2 << 20;
const IDLE_CHECKPOINT: u64 = 256 << 10;

/// A session's last clean fold, its log's inode, and how far its checkpoint had got. The fold is
/// the index's own where it made it, so a daemon holds each session's once [O111].
struct Kept {
    log: u64,
    saved: u64,
    fold: Arc<Folded>,
}

// shortcut: a deleted session's stays until the process ends, about 40 KB each; drop it on delete
// if a daemon's memory shows it.
static KEPT: Mutex<BTreeMap<PathBuf, Kept>> = Mutex::new(BTreeMap::new());

/// Evicts a deleted session's cached fold from RAM.
pub fn evict(dir: &Path) {
    KEPT.lock().unwrap_or_else(|e| e.into_inner()).remove(dir);
}

/// Keeps a clean fold made elsewhere (the index's), shared with it, unless one further is kept.
pub fn keep(dir: &Path, fold: &Arc<Folded>) {
    let Some((_, log)) = crate::os::file_id(&dir.join("log")) else {
        return;
    };
    let mut kept = KEPT.lock().unwrap();
    let was = kept.get(dir).filter(|k| k.log == log);
    if was.is_some_and(|k| k.fold.pos > fold.pos) {
        return;
    }
    let (saved, fold) = (was.map_or(0, |k| k.saved), Arc::clone(fold));
    kept.insert(dir.into(), Kept { log, saved, fold });
}

/// Folds the whole log, carrying on from this process's last fold of it, else from the checkpoint
/// when one is valid, and writes a new one when the log grew a lot.
pub fn fold(dir: &Path, use_checkpoint: bool) -> io::Result<Folded> {
    if !use_checkpoint {
        return fold_from(dir, Folded::default(), |_| {});
    }
    let ckpt = dir.join("fold.json");
    let len = fs::metadata(dir.join("log")).map_or(0, |m| m.len());
    let log = crate::os::file_id(&dir.join("log")).map_or(0, |i| i.1);
    let kept = (KEPT.lock().unwrap().get(dir))
        .filter(|k| k.log == log && k.fold.pos <= len)
        .map(|k| (k.saved, Arc::clone(&k.fold)));
    let (mut saved, f) = kept.as_ref().map_or_else(
        || {
            let f = (fs::read(&ckpt).ok())
                .and_then(|b| serde_json::from_slice::<Folded>(&b).ok())
                .filter(|f| f.v == crate::FOLDED && f.pos <= len)
                .unwrap_or_default();
            (f.pos, f)
        },
        |(saved, k)| (*saved, Folded::clone(k)),
    );
    let f = fold_from(dir, f, |_| {})?;
    // Only a fold that ended clean has its state and offset at the same frame.
    if f.norm.clean() {
        let gap = if f.fold.turn.is_none() && dir.join("archived").exists() {
            1
        } else if f.fold.turn.is_none() {
            IDLE_CHECKPOINT
        } else {
            CHECKPOINT_EVERY
        };
        if f.pos - saved >= gap {
            let _ = write_atomic(&ckpt, &serde_json::to_vec(&f)?);
            saved = f.pos;
        }
        // Nothing new: the kept one stays, still shared with the index's.
        if !kept.is_some_and(|(s, k)| (s, k.pos) == (saved, f.pos)) {
            let fold = Arc::new(f.clone());
            (KEPT.lock().unwrap()).insert(dir.into(), Kept { log, saved, fold });
        }
    }
    Ok(f)
}
