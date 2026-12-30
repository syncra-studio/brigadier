//! Fork's whole surface on rewind [D1068, D1089]: the files an answer's turn ended with, written
//! into a fork's new worktree, and the crash record of a fork made from this session, finished or
//! rolled back by rewind's settle, by the phase it reached [D35, D54].

use super::snap::{Shot, Store};
use crate::{CallIn, Spec, data_of, session_dir, worktrees, write_atomic};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;
use std::path::Path;
use std::{fs, io};

pub(super) const OP: &str = "fork.json";

/// The folder as turn `cid` ended, for a fork [D1068]. `head` is None once that commit is gone.
pub fn end_of(spec: &Spec, cid: &str) -> Option<Shot> {
    let store = Store::of(spec)?;
    let mut end = store.load(cid)?.end?;
    end.head = end.head.filter(|h| store.has(h));
    Some(end)
}

/// The folder now, tracked changes and untracked files, for a fork from a turn with no snapshot [D1068].
pub fn now_of(spec: &Spec) -> io::Result<Shot> {
    Store::of(spec)
        .ok_or_else(|| io::Error::other("no snapshots here"))?
        .capture()
}

/// Writes `shot`'s differing paths into `into`, a fork's worktree; returns those left as they were.
pub fn write_shot(spec: &Spec, shot: &Shot, into: &Path) -> io::Result<Vec<String>> {
    let store = Store::of(spec).ok_or_else(|| io::Error::other("no snapshots here"))?;
    write_into(&store, shot, into)
}

/// The same from any store: a folder chat's claimed repo's [D3105].
pub fn write_into(store: &Store, shot: &Shot, into: &Path) -> io::Result<Vec<String>> {
    let store = store.over(into)?;
    // Use an ephemeral index + exclude file so capturing the fork worktree never mutates the
    // source session's `rewind.git/index` or `rewind.git/info/exclude`.
    let now = store.capture_ephemeral()?;
    let modes = store.modes_differ(&now, shot)?;
    let wanted: BTreeSet<String> = (store.diff(&now, shot)?.into_iter().chain(modes))
        .filter(|p| !shot.out.contains_key(p))
        .collect();
    let (paths, blocked) = store.open(&wanted);
    store.write_back(shot, &paths)?;
    Ok(shot.out.keys().cloned().chain(blocked).collect())
}

/// A fork under way, rewritten before each step: `prepared`; `files`, before the fork's folder and
/// worktree are made; `made`, with `record`, all the fork's own record says [D1089].
#[derive(Serialize, Deserialize, Default)]
pub struct Op {
    pub phase: String,
    pub fork: String,
    pub backend: String,
    pub account: String,
    pub record: Value,
}

pub fn write(spec: &Spec, op: &mut Op, phase: &str) -> io::Result<()> {
    op.phase = phase.into();
    write_atomic(&spec.dir.join(OP), &serde_json::to_vec(op)?)?;
    if std::env::var("BRIGADIER_CRASH_AT").is_ok_and(|at| at == format!("fork:{phase}")) {
        std::process::abort();
    }
    Ok(())
}

/// Done: only the record goes, never through rewind's settle, which would wait on the fence [D1089].
pub fn clear(spec: &Spec) -> io::Result<()> {
    match fs::remove_file(spec.dir.join(OP)) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// A half-made fork goes whole: its worktree, registration and branch discarded directly without
/// running `checkpoint::keep`, then its folder [D35].
pub fn remove(data: &Path, id: &str) -> io::Result<()> {
    let dir = session_dir(data, id);
    if !dir.exists() {
        return Ok(());
    }
    {
        let _one = worktrees::lock(&dir)?;
        worktrees::discard(&dir)?;
        for (_, rec) in crate::folder::claims(&dir) {
            let _claim = worktrees::lock(&rec)?;
            worktrees::discard(&rec)?;
        }
    }
    crate::os::remove_tree(&dir)
}

/// Finishes or rolls back a fork cut short. The caller holds the source's worktree lock.
pub(super) fn settle(spec: &Spec, call_in: CallIn) -> io::Result<()> {
    let Ok(bytes) = fs::read(spec.dir.join(OP)) else {
        return Ok(());
    };
    let op: Op = serde_json::from_slice(&bytes)?;
    let data = data_of(spec);
    match op.phase.as_str() {
        "prepared" => {}
        // An older version's `conversation`, begun before its record, goes the same way.
        "files" | "conversation" => remove(&data, &op.fork)?,
        // Discarded before its record was written.
        _ if !session_dir(&data, &op.fork).exists() => {}
        _ => crate::fork::made(&data, &op.record, call_in)?,
    }
    clear(spec)
}
