//! In-memory read timing for `keep`: when each row and its checks were last fetched, when a poll
//! began reading checks, and when each session's last whole read began.

use super::super::state::{CLOSED_RECHECK_MS, MAX_MEM_CACHE, row_ref};
use crate::host::{Pr, Repo};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

type RowTimes = BTreeMap<(PathBuf, String), (u64, u64, u64)>;

/// Per `(session_dir, canonical_row_ref)`: last kept `(row_at, checks_at)` fetch times (ms), and
/// when a poll not yet kept began reading the row's checks.
static ROW_FETCHED: Mutex<RowTimes> = Mutex::new(BTreeMap::new());
/// Per session: the scope, branch and start time (ms) of its last successful whole read.
static FULL_READ: Mutex<BTreeMap<PathBuf, (String, String, u64)>> = Mutex::new(BTreeMap::new());

impl Pr {
    /// Notes when a poll began reading `row`'s checks, so `keep_at` orders them by that.
    pub(in crate::host) fn note_checks_read(&self, row: &Value, at: u64) {
        let repo = self.repo.as_ref().filter(|_| !self.chat());
        if let Some(rref) = row_ref(row, repo) {
            row_times(&self.dir, &rref, at, |slot| slot.2 = slot.2.max(at));
        }
    }
}

/// Notes a successful whole read of `scope`/`branch` that began at `started`.
pub(super) fn note_full_read(dir: &Path, scope: &str, branch: &str, started: u64) {
    let mut map = FULL_READ.lock().unwrap_or_else(|e| e.into_inner());
    if map.len() >= MAX_MEM_CACHE && !map.contains_key(dir) {
        map.clear();
    }
    let slot = map.entry(dir.to_path_buf()).or_default();
    if slot.0 != scope || slot.1 != branch || slot.2 < started {
        *slot = (scope.to_string(), branch.to_string(), started);
    }
}

/// Whether a successful whole read of `scope`/`branch` began after `at`.
pub(super) fn full_read_after(dir: &Path, scope: &str, branch: &str, at: u64) -> bool {
    let map = FULL_READ.lock().unwrap_or_else(|e| e.into_inner());
    map.get(dir)
        .is_some_and(|(s, b, started)| s == scope && b == branch && *started > at)
}

pub(super) fn row_fetched_times(
    dir: &Path,
    row: &Value,
    repo: Option<&Repo>,
) -> (Option<u64>, Option<u64>) {
    let (mr, mc) = row_ref(row, repo)
        .and_then(|r| {
            ROW_FETCHED
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(&(dir.to_path_buf(), r))
                .map(|&(a, c, _)| (a, c))
        })
        .unwrap_or((0, 0));
    let row_at = (mr > 0).then_some(mr).max(row["viewedAtMs"].as_u64());
    (row_at, (mc > 0).then_some(mc).max(row_at))
}

pub(super) fn same_head(a: &Value, b: &Value) -> bool {
    matches!(a["head"].as_str(), Some(h) if !h.is_empty() && b["head"].as_str() == Some(h))
}

pub(super) fn protect_newer_checks(
    was: &Value,
    fresh: &mut Value,
    was_c: Option<u64>,
    fresh_c: u64,
) -> bool {
    let keep = fresh["state"] == "open"
        && was["state"] == "open"
        && same_head(was, fresh)
        && !was["failed"].is_null()
        && was_c.is_some_and(|f| f > fresh_c);
    if keep {
        fresh["failed"] = Value::Null;
    }
    keep
}

pub(super) fn note_row_fetched(
    dir: &Path,
    rref: &str,
    row_at: Option<u64>,
    checks_at: Option<u64>,
) {
    if let Some(at) = row_at.max(checks_at) {
        row_times(dir, rref, at, |slot| {
            slot.0 = slot.0.max(row_at.unwrap_or(0));
            slot.1 = slot.1.max(checks_at.unwrap_or(0));
        });
    }
}

fn row_times(dir: &Path, rref: &str, at: u64, set: impl FnOnce(&mut (u64, u64, u64))) {
    let mut map = ROW_FETCHED.lock().unwrap_or_else(|e| e.into_inner());
    let entry = (dir.to_path_buf(), rref.to_string());
    if map.len() >= MAX_MEM_CACHE && !map.contains_key(&entry) {
        let cutoff = at.saturating_sub(CLOSED_RECHECK_MS);
        map.retain(|_, (r, c, p)| (*r).max(*c).max(*p) >= cutoff);
        if map.len() >= MAX_MEM_CACHE {
            map.clear();
        }
    }
    set(map.entry(entry).or_insert((0, 0, 0)));
}

/// When the poll being kept began reading `rref`'s checks, as its adapter noted; 0 when unnoted.
pub(super) fn take_checks_read(dir: &Path, rref: &str) -> u64 {
    let mut map = ROW_FETCHED.lock().unwrap_or_else(|e| e.into_inner());
    let slot = map.get_mut(&(dir.to_path_buf(), rref.to_string()));
    slot.map_or(0, |s| std::mem::take(&mut s.2))
}
