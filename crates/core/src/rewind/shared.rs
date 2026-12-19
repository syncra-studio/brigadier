//! A folder other sessions share: whether their turns keep a restore from putting files
//! back [D1078, D1089].

use super::snap::Store;
use crate::fold::{Boundary, Fold, Live};
use crate::{Spec, session};
use brigadier_frames::log::now_ms;
use std::collections::BTreeSet;
use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};

/// One or more per-folder checkout locks held in deterministic sorted order (deadlock-free).
pub struct CheckoutLocks(#[allow(dead_code)] Vec<File>);

/// Canonicalizes `folder` when it exists, or canonicalizes its deepest existing ancestor and
/// re-appends the remaining path tail so lock keys match before creation, while live, and after free.
fn canonical_key(folder: &Path) -> PathBuf {
    if let Ok(canon) = brigadier_frames::canonical(folder) {
        return canon;
    }
    let mut tail = vec![];
    let mut cur = folder;
    while let Some(name) = cur.file_name() {
        tail.push(name);
        let Some(parent) = cur.parent() else {
            break;
        };
        cur = parent;
        if let Ok(mut base) = brigadier_frames::canonical(cur) {
            for part in tail.into_iter().rev() {
                base.push(part);
            }
            return base;
        }
    }
    folder.to_path_buf()
}

/// Lock file path scoped to `folder`'s canonical share key so unrelated projects/worktrees never
/// contend on a single global `checkout.lock`.
pub(crate) fn checkout_lock_path(data: &Path, folder: &Path) -> io::Result<PathBuf> {
    let dir = data.join("locks");
    fs::create_dir_all(&dir)?;
    let key = canonical_key(folder).to_string_lossy().into_owned();
    #[cfg(any(windows, target_os = "macos"))]
    let key = key.to_lowercase();
    let mut h: u64 = 0xcbf29ce484222325;
    for b in key.as_bytes() {
        h = (h ^ *b as u64).wrapping_mul(0x100000001b3);
    }
    Ok(dir.join(format!("checkout-{h:016x}.lock")))
}

/// Locks `path` (shared or exclusive), retrying if a concurrent sweep unlinked the inode before
/// the lock was acquired, so idle lock files can be safely pruned.
fn lock_path(path: &Path, exclusive: bool) -> io::Result<File> {
    loop {
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(path)?;
        if exclusive {
            file.lock()?;
        } else {
            file.lock_shared()?;
        }
        if crate::os::file_id(path).is_some_and(|at| crate::os::open_id(&file) == Some(at)) {
            return Ok(file);
        }
    }
}

/// Acquires a shared or exclusive checkout lock for a single `folder`.
pub(crate) fn checkout_lock_for(data: &Path, folder: &Path, exclusive: bool) -> io::Result<File> {
    lock_path(&checkout_lock_path(data, folder)?, exclusive)
}

/// Acquires shared or exclusive checkout locks for `spec`'s folder and any claimed repo worktrees
/// in deterministic sorted path order so concurrent folder-chat restores cannot deadlock.
pub(crate) fn checkout_locks(
    data: &Path,
    spec: &Spec,
    exclusive: bool,
) -> io::Result<CheckoutLocks> {
    let mut paths = BTreeSet::new();
    paths.insert(checkout_lock_path(data, Path::new(&spec.cwd))?);
    for (_, rec) in crate::folder::claims(&spec.dir) {
        if let Some(folder) = crate::worktrees::folder(&rec) {
            paths.insert(checkout_lock_path(data, &folder)?);
        }
    }
    let mut held = Vec::with_capacity(paths.len());
    for p in paths {
        held.push(lock_path(&p, exclusive)?);
    }
    Ok(CheckoutLocks(held))
}

/// Reads a session's host and its background work [D172].
pub(super) type Lives<'a> = &'a dyn Fn(&Spec, &Fold) -> Live;

/// Why the folder can't go back because another session works in it, archived ones too [D1078,
/// D1089]: one with a turn or background work running now (`busy`), or one whose turn ran during any of `turns`
/// (`overlap`), with its id. Its turn runs from its first capture to its end's, else to its next
/// record's or now; a time missing, from before this rule, overlaps, and a turn with no record
/// runs between its neighbours'. Read under the checkout lock.
pub(super) fn sharer(
    data: &Path,
    spec: &Spec,
    store: &Store,
    turns: &[Boundary],
    live: Lives,
) -> Option<(&'static str, String)> {
    let now = now_ms();
    // A steer mid-turn with no record of its own: the turn before it spans it, as plan's does.
    let mut mine: Vec<Option<(u64, u64)>> = vec![];
    for t in turns {
        match store.load(&t.cid) {
            None if !t.whole && !mine.is_empty() => {}
            r => mine.push(r.and_then(|r| Some((r.before.at?, r.end.as_ref()?.at?)))),
        }
    }
    let meets = |window: Option<(u64, u64)>| {
        mine.iter().any(|m| match (m, window) {
            (Some((a0, a1)), Some((b0, b1))) => *a0 < b1 && b0 < *a1,
            _ => true,
        })
    };
    for other in crate::share::others(data, spec) {
        let f = crate::fold(&other.dir, true).ok();
        if f.as_ref()
            .is_some_and(|f| session::busy(&f.fold, &live(&other, &f.fold)))
        {
            return Some(("busy", other.id));
        }
        let store = Store::of(&other);
        let theirs = store.as_ref().map(|s| s.records()).unwrap_or_default();
        for (i, r) in theirs.iter().enumerate() {
            let end = match &r.end {
                Some(end) => end.at,
                None => theirs.get(i + 1).map_or(Some(now), |n| n.before.at),
            };
            if meets(r.before.at.zip(end)) {
                return Some(("overlap", other.id));
            }
        }
        let logged = f.iter().flat_map(|f| &f.fold.boundaries);
        let loaded: Vec<_> = (logged.filter(|b| b.origin != "fork"))
            .map(|b| store.as_ref().and_then(|s| s.load(&b.cid)))
            .collect();
        for (i, _) in loaded.iter().enumerate().filter(|(_, r)| r.is_none()) {
            let from = (loaded[..i].iter().rev().flatten())
                .find_map(|p| p.end.as_ref().and_then(|e| e.at).or(p.before.at));
            let to = loaded[i + 1..].iter().flatten().find_map(|n| n.before.at);
            if meets(Some((from.unwrap_or(0), to.unwrap_or(now)))) {
                return Some(("overlap", other.id));
            }
        }
    }
    None
}
