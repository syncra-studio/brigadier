//! Delete of a session others share a worktree with: the worktree goes on to one of them,
//! plus canonical-order dual-session lock helpers so shared worktree operations never deadlock.

use super::{ARCHIVED, guarded, holder, record, sharers};
use crate::{Spec, data_of, share, worktrees, worktrees::lost::Guard};
use serde_json::Value;
use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};

/// Acquires `worktrees::lock` on `a` and `b` in deterministic canonical path order so concurrent
/// two-session operations never AB/BA deadlock. Returns `(lock_a, Some(lock_b))`, or `(lock_a, None)`
/// when both paths name the same directory.
pub(super) fn lock_pair(a: &Path, b: &Path) -> io::Result<(File, Option<File>)> {
    let (ka, kb) = (share::key(a), share::key(b));
    if crate::os::same_path(&ka, &kb) {
        return Ok((worktrees::lock(a)?, None));
    }
    if ka < kb {
        let la = worktrees::lock(a)?;
        let lb = worktrees::lock(b)?;
        Ok((la, Some(lb)))
    } else {
        let lb = worktrees::lock(b)?;
        let la = worktrees::lock(a)?;
        Ok((la, Some(lb)))
    }
}

pub(super) type HolderLocks = ((File, Option<File>), Vec<Spec>, PathBuf, Option<File>);

/// Holds `worktrees::lock` on both `spec.dir` and its worktree holder (in canonical order) BEFORE
/// taking the checkout lock (`sharers`), re-checking that the holder didn't change in between.
pub(super) fn lock_with_holder(spec: &Spec, mut one: File) -> io::Result<HolderLocks> {
    let data = data_of(spec);
    for _ in 0..4 {
        let others = share::others(&data, spec);
        let target = holder(spec, &others);
        let pair = if crate::os::same_path(&target, &spec.dir) {
            (one, None)
        } else {
            drop(one);
            lock_pair(&spec.dir, &target)?
        };
        let (others, held) = sharers(spec)?;
        let now = holder(spec, &others);
        if crate::os::same_path(&now, &target) {
            return Ok((pair, others, now, held));
        }
        drop(held);
        drop(pair);
        one = worktrees::lock(&spec.dir)?;
    }
    Err(io::Error::other(
        "Worktree holder changed while acquiring locks.",
    ))
}

fn pick_heir<'a>(others: &'a [Spec], chosen: Option<&str>) -> Option<&'a Spec> {
    // One whose host is still stopping (`begin_delete`) works in it yet, and may come back.
    let deleting = |o: &Spec| {
        super::intent(&o.dir).is_some_and(|i| i["op"] == "delete" && i["stopping"] != true)
    };
    others
        .iter()
        .find(|o| chosen == Some(o.id.as_str()))
        .or_else(|| others.iter().find(|o| !deleting(o)))
}

/// While others use the folder, its worktree's record goes to one of them; a folder chat's claims
/// each the same way [D1080]. Returns the held `worktrees::lock(&spec.dir)`.
pub(super) fn hand_on(spec: &Spec, intent: &mut Value, mut one: File) -> io::Result<File> {
    let data = data_of(spec);
    let may = guarded(spec, Guard::Named);
    if worktrees::made(&spec.dir) {
        let mut settled = false;
        for _ in 0..4 {
            let others = share::others(&data, spec);
            let Some(cand) = pick_heir(&others, intent["heir"].as_str()) else {
                settled = true;
                break;
            };
            drop(one);
            let (spec_lock, _heir_lock) = lock_pair(&spec.dir, &cand.dir)?;
            let (others, _held) = sharers(spec)?;
            if !worktrees::made(&spec.dir) {
                one = spec_lock;
                settled = true;
                break;
            }
            if let Some(heir) = pick_heir(&others, intent["heir"].as_str())
                && heir.id == cand.id
            {
                hand_locked(spec, &spec.dir, None, heir, &others, intent)?;
                one = spec_lock;
                settled = true;
                break;
            }
            one = spec_lock;
        }
        if !settled {
            return Err(io::Error::other(
                "Worktree heir changed while acquiring locks.",
            ));
        }
    } else {
        let ((spec_lock, _holder_lock), others, holder_dir, _held) = lock_with_holder(spec, one)?;
        // A user with no record leaving only archived ones: the holder's worktree is freed [D180].
        if !others.is_empty()
            && others.iter().all(|o| o.dir.join(ARCHIVED).exists())
            && may(&holder_dir)
        {
            worktrees::free_anyway(&holder_dir)?;
        }
        one = spec_lock;
    }
    for (name, rec) in crate::folder::claims(&spec.dir) {
        let Some(folder) = worktrees::folder(&rec) else {
            continue;
        };
        let mut settled = false;
        for _ in 0..4 {
            let others = share::in_folder(&data, &folder, Some(&spec.id));
            let Some(cand) = pick_heir(&others, intent["heirs"][&name].as_str()) else {
                settled = true;
                break;
            };
            drop(one);
            let (spec_lock, _heir_lock) = lock_pair(&spec.dir, &cand.dir)?;
            let _rec_lock = worktrees::lock(&rec)?;
            let _held = crate::rewind::checkout_lock_for(&data, &folder, true)?;
            let others = share::in_folder(&data, &folder, Some(&spec.id));
            if let Some(heir) = pick_heir(&others, intent["heirs"][&name].as_str())
                && heir.id == cand.id
            {
                hand_locked(spec, &rec, Some(&name), heir, &others, intent)?;
                one = spec_lock;
                settled = true;
                break;
            }
            one = spec_lock;
        }
        if !settled {
            return Err(io::Error::other(
                "Worktree heir changed while acquiring locks.",
            ));
        }
    }
    Ok(one)
}

/// Performs handover from `rec` to `heir` with both `spec.dir` and `heir.dir` locked (plus `rec`
/// and checkout lock). Only users left archived: the worktree is freed [D180].
fn hand_locked(
    spec: &Spec,
    rec: &Path,
    name: Option<&str>,
    heir: &Spec,
    others: &[Spec],
    intent: &mut Value,
) -> io::Result<()> {
    let slot = match name {
        None => &mut intent["heir"],
        Some(name) => &mut intent["heirs"][name],
    };
    *slot = heir.id.clone().into();
    record(&spec.dir, intent)?;
    worktrees::handover(rec, &heir.dir)?;
    let archived = others.iter().all(|o| o.dir.join(ARCHIVED).exists());
    if archived && guarded(spec, Guard::Named)(&heir.dir) {
        worktrees::free_anyway(&heir.dir)?;
    }
    Ok(())
}
