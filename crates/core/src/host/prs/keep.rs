//! Persistence, freshness guards, and in-memory polling caches for per-session `prs.json`.

use super::state::{
    CLOSED_RECHECK, CLOSED_RECHECK_MS, MAX_MEM_CACHE, is_older_row, key_for_repo, preserve_checks,
    row_body_eq, row_key_for_repo, row_ref, rows_body_eq, same_scope, scope_key,
};
use super::{Key, Read, kept, mark, sort};
use crate::git;
use crate::host::cache::auth_issue;
use crate::host::{Gh, Pr, Repo, gh_api};
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;
use std::time::Instant;

/// Start time of an in-flight `read_for` call so `keep` can reject late writes after a newer read.
static STARTED: Mutex<BTreeMap<PathBuf, u64>> = Mutex::new(BTreeMap::new());
/// Last `(row_at, checks_at)` fetch timestamps (ms) per `(session_dir, canonical_row_ref)`.
static ROW_FETCHED: Mutex<BTreeMap<(PathBuf, String), (u64, u64)>> = Mutex::new(BTreeMap::new());
/// Recently re-checked closed PRs and unresolved keys, avoiding repeated polls without rewriting disk.
static CLOSED_CHECKED: Mutex<BTreeMap<(PathBuf, String, Key), Instant>> =
    Mutex::new(BTreeMap::new());
static UNRESOLVED: Mutex<BTreeMap<(PathBuf, String, Key), Instant>> = Mutex::new(BTreeMap::new());

impl Pr {
    pub(super) fn is_published(&self) -> bool {
        if self.branch.is_empty() {
            return false;
        }
        let git =
            |args: &[&str]| git::read(&self.checkout.root, args, &AtomicBool::new(false)).is_ok();
        let upstream = format!("branch.{}.remote", self.branch);
        // Pushed without one: git's own note of it on the remote, which a merge's prune may take.
        let pushed = format!("refs/remotes/{}/{}", self.remote, self.branch);
        git(&["config", "--get", &upstream]) || git(&["rev-parse", "--verify", "--quiet", &pushed])
    }

    /// Whether this session has an open PR on `repo`'s host or an unfetched attached/touched PR
    /// that still needs watching even when the checked-out branch is unpublished.
    pub(super) fn has_watch_work(
        &self,
        was: &Value,
        repo: &Repo,
        found: &[Key],
        attached: &[Key],
    ) -> bool {
        let scope = scope_key(repo, false);
        let kept_rows: Vec<(Key, &Value)> = if !was.is_null() && same_scope(was, repo, false) {
            was["prs"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|p| row_key_for_repo(p, repo, false).map(|k| (k, p)))
                .collect()
        } else {
            Vec::new()
        };
        if kept_rows.iter().any(|(_, p)| p["state"] == "open") {
            return true;
        }
        attached.iter().chain(found).any(|k| {
            let Some(norm) = key_for_repo(k.clone(), repo, false) else {
                return false;
            };
            !kept_rows.iter().any(|(ok, _)| *ok == norm)
                && !UNRESOLVED
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .get(&(self.dir.clone(), scope.clone(), norm))
                    .is_some_and(|at| at.elapsed() < CLOSED_RECHECK)
        })
    }

    /// The kept rows when a full read would find them again: one open PR on this repo/branch/head,
    /// its checks passed a while ago, whose page on GitHub says it hasn't changed [D207].
    pub(super) fn unchanged(
        &self,
        gh: &Gh,
        repo: &Repo,
        was: &Value,
        found: &[Key],
        attached: &[Key],
    ) -> Option<Vec<Value>> {
        // Proposed: a PR changed this recently can still be waiting for its checks to start.
        const SETTLED_MS: u64 = 10 * 60 * 1000;
        if was.is_null() || !same_scope(was, repo, false) {
            return None;
        }
        let rows = was["prs"].as_array()?;
        let mut live = rows.iter().filter(|p| p["state"] != "merged");
        let pr = live.next().filter(|_| live.next().is_none())?;
        let pr_key = row_key_for_repo(pr, repo, false)?;
        if pr_key.0.is_some() {
            return None;
        }
        let known = |k: &Key| {
            let Some(norm) = key_for_repo(k.clone(), repo, false) else {
                return true;
            };
            rows.iter()
                .any(|p| row_key_for_repo(p, repo, false).as_ref() == Some(&norm))
        };
        let settled = was["error"].is_null()
            && was["branch"] == *self.branch
            && pr["state"] == "open"
            && pr["branch"] == *self.branch
            && pr["repo"].is_null()
            && pr["failed"] == 0
            && pr["running"] == 0
            && pr["cancelled"].as_u64().unwrap_or(0) == 0
            && pr["health"] != "unknown"
            && (pr["updatedAtMs"].as_u64()).is_some_and(|at| at + SETTLED_MS < now_ms())
            && found.iter().chain(attached).all(known)
            && self.local_head().as_deref() == was["head"].as_str();
        let path = format!("repos/{}/pulls/{}", repo.path, pr_key.1);
        (settled && gh_api::unchanged(gh, repo, &path)).then(|| rows.clone())
    }

    /// Updates local `head`/`branch` without a host lookup when an unpublished branch moved past a
    /// kept merged PR, clearing the Merged chip and avoiding repeated `moved_on` wakeups.
    pub(super) fn sync_moved_head(&self, was: &Value, repo: &Repo) -> Option<Value> {
        if was.is_null() || !same_scope(was, repo, false) {
            return None;
        }
        let had_merged = was["head"].as_str().is_some_and(|head| {
            was["prs"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|p| p["state"] == "merged" && p["head"].as_str() == Some(head))
        });
        if !had_merged {
            return None;
        }
        let head = self.local_head();
        if head.as_deref() == was["head"].as_str() && was["branch"] == *self.branch {
            return None;
        }
        let mut next = was.clone();
        next["repo"] = scope_key(repo, false).into();
        next["branch"] = self.branch.clone().into();
        next["head"] = head.into();
        self.save(&next);
        Some(next)
    }

    pub(super) fn keep_row_value_inner(
        &self,
        raw_row: Value,
        head: Value,
        mine: bool,
        started_ms: u64,
        checks_started_ms: Option<u64>,
    ) {
        // A PR named whole has no repository to tell this folder's rows by.
        let Some(repo) = &self.repo else { return };
        let one = self.one();
        let _held = one.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = kept(&self.dir);
        let mut fresh = mark(raw_row, repo);
        let Some(fresh_ref) = row_ref(&fresh, Some(repo)) else {
            return;
        };
        let has_checks = !fresh["failed"].is_null();
        let checks_ms = checks_started_ms
            .filter(|_| has_checks)
            .map(|c| c.max(started_ms));
        let fresh_checks = has_checks.then(|| checks_ms.unwrap_or(started_ms));
        let can_add = mine
            && fresh["state"] == "open"
            && row_key_for_repo(&fresh, repo, self.chat()).is_some_and(|(r, _)| r.is_none());
        let init_new = |row: &mut Value| {
            preserve_checks(None, row);
            row["live"] = true.into();
            row["viewedAtMs"] = started_ms.into();
            note_row_fetched(&self.dir, &fresh_ref, Some(started_ms), fresh_checks);
        };
        if next.is_null() {
            if !can_add {
                return;
            }
            let local_head = (!self.chat())
                .then(|| self.local_head())
                .flatten()
                .map(Value::from)
                .unwrap_or(head);
            init_new(&mut fresh);
            // Single-PR view is not a whole read, so keep `okAt` null until a whole read answers.
            next = json!({
                "okAt": null, "error": null, "authIssue": null, "repo": scope_key(repo, self.chat()),
                "branch": self.branch, "head": local_head, "prs": [fresh]
            });
            self.save(&next);
            return;
        }
        let Some(rows) = same_scope(&next, repo, self.chat())
            .then(|| next["prs"].as_array_mut())
            .flatten()
        else {
            return;
        };
        match rows
            .iter_mut()
            .find(|p| row_ref(p, Some(repo)).as_deref() == Some(fresh_ref.as_str()))
        {
            Some(was) => {
                let (was_fetched, was_checks) = row_fetched_times(&self.dir, was, Some(repo));
                if is_older_row(was, &fresh, Some(started_ms), was_fetched) {
                    let Some(cs) = checks_ms.filter(|&cs| {
                        was["state"] == "open"
                            && same_head(was, &fresh)
                            && was_checks.is_none_or(|f| cs >= f)
                    }) else {
                        return;
                    };
                    let mut updated = was.clone();
                    updated["failed"] = Value::Null;
                    preserve_checks(Some(&fresh), &mut updated);
                    note_row_fetched(&self.dir, &fresh_ref, None, Some(cs));
                    if row_body_eq(was, &updated) {
                        return;
                    }
                    *was = updated;
                } else {
                    let fc = fresh_checks.unwrap_or(started_ms);
                    let kept_checks = protect_newer_checks(was, &mut fresh, was_checks, fc);
                    preserve_checks(Some(&*was), &mut fresh);
                    if fresh["state"] == "open" || was["live"] == true || was["state"] == "open" {
                        fresh["live"] = true.into();
                    }
                    let c_at = (!kept_checks).then_some(fresh_checks).flatten();
                    note_row_fetched(&self.dir, &fresh_ref, Some(started_ms), c_at);
                    if row_body_eq(was, &fresh) {
                        return;
                    }
                    fresh["viewedAtMs"] = started_ms.into();
                    *was = fresh;
                }
            }
            None if can_add => {
                init_new(&mut fresh);
                rows.push(fresh);
            }
            None => return,
        }
        sort(rows);
        if next["repo"].is_null() && !self.chat() {
            next["repo"] = scope_key(repo, false).into();
        }
        self.save(&next);
    }

    pub(super) fn keep_at(&self, read: Read, started_ms: u64, unchanged: bool) -> Value {
        const OK_AT_REFRESH_MS: u64 = 10 * 60 * 1000;
        let _ = take_started(&self.dir);
        let old = kept(&self.dir);
        // A folder chat combines all its hosts. Its selected repo only identifies a possible error.
        let repo = self.repo.as_ref().filter(|_| !self.chat());
        let scope = repo.map(|r| scope_key(r, false));
        let same_repo = repo.is_none_or(|r| same_scope(&old, r, false));
        let same_branch = self.chat() || old["branch"] == *self.branch;
        if !old.is_null()
            && same_repo
            && same_branch
            && old["okAt"].as_u64().is_some_and(|at| at > started_ms)
        {
            return old;
        }
        // The branch's local head, read even when the host can't be: new commits clear Merged.
        let head = (!self.chat()).then(|| self.local_head()).flatten();
        let in_scope = |row: &Value| repo.is_none_or(|r| row_key_for_repo(row, r, false).is_some());
        let old_rows: Vec<&Value> = if same_repo {
            old["prs"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|p| in_scope(p))
                .collect()
        } else {
            Vec::new()
        };
        let mut next = match read {
            Ok((rows, error)) => {
                let previous: BTreeMap<_, _> = old_rows
                    .into_iter()
                    .filter_map(|row| Some((row_ref(row, repo)?, row)))
                    .collect();
                let mut rows: Vec<Value> = rows
                    .into_iter()
                    .filter(in_scope)
                    .map(|mut row| {
                        let key = row_ref(&row, repo);
                        let was = key.as_ref().and_then(|k| previous.get(k)).copied();
                        let (was_fetched, was_checks) =
                            was.map_or((None, None), |w| row_fetched_times(&self.dir, w, repo));
                        if let Some(was) = was
                            && is_older_row(was, &row, Some(started_ms), was_fetched)
                        {
                            return was.clone();
                        }
                        let kept_checks = was.is_some_and(|w| {
                            protect_newer_checks(w, &mut row, was_checks, started_ms)
                        });
                        preserve_checks(was, &mut row);
                        if let Some(was) = was
                            && !was["viewedAtMs"].is_null()
                            && row["viewedAtMs"].is_null()
                        {
                            row["viewedAtMs"] = was["viewedAtMs"].clone();
                        }
                        if !unchanged && let Some(rref) = key {
                            let c_at =
                                (!kept_checks && !row["failed"].is_null()).then_some(started_ms);
                            note_row_fetched(&self.dir, &rref, Some(started_ms), c_at);
                        }
                        row
                    })
                    .collect();
                sort(&mut rows);
                let ok_at = if error.is_none() {
                    let prev = same_repo
                        .then(|| old["okAt"].as_u64())
                        .flatten()
                        .unwrap_or(0);
                    now_ms().max(prev).into()
                } else if same_repo {
                    old["okAt"].clone()
                } else {
                    Value::Null
                };
                json!({"okAt": ok_at, "error": error, "repo": scope, "branch": self.branch, "head": head, "prs": rows})
            }
            Err(error) if old.is_null() || !same_repo => {
                json!({"okAt": null, "error": error, "repo": scope, "branch": self.branch, "head": head, "prs": []})
            }
            Err(error) => {
                let mut next = old.clone();
                next["error"] = error.into();
                next["head"] = head.into();
                if !self.chat() {
                    next["branch"] = self.branch.clone().into();
                }
                if let Some(scope) = &scope {
                    next["repo"] = scope.clone().into();
                }
                next["prs"] = old_rows.into_iter().cloned().collect::<Vec<Value>>().into();
                next
            }
        };
        let host = self.repo.as_ref().map_or("", |r| &r.host);
        next["authIssue"] = auth_issue(host, &next["error"]);
        let changed = old.is_null()
            || !same_repo
            || next["authIssue"] != old["authIssue"]
            || next["error"] != old["error"]
            || next["branch"] != old["branch"]
            || next["head"] != old["head"]
            || !rows_body_eq(&old["prs"], &next["prs"]);
        let stale_ok = match (old["okAt"].as_u64(), next["okAt"].as_u64()) {
            (None, Some(_)) => true,
            (Some(was), Some(now)) => now.saturating_sub(was) >= OK_AT_REFRESH_MS,
            _ => false,
        };
        if changed || stale_ok {
            self.save(&next);
        }
        next
    }

    pub(super) fn note_unresolved(
        &self,
        repo: &Repo,
        found: &[Key],
        attached: &[Key],
        rows: &[Value],
    ) {
        let scope = scope_key(repo, false);
        let got: BTreeSet<Key> = rows
            .iter()
            .filter_map(|r| row_key_for_repo(r, repo, false))
            .collect();
        let mut map = UNRESOLVED.lock().unwrap_or_else(|e| e.into_inner());
        if map.len() >= MAX_MEM_CACHE {
            map.retain(|_, at| at.elapsed() < CLOSED_RECHECK);
        }
        for k in &got {
            map.remove(&(self.dir.clone(), scope.clone(), k.clone()));
        }
        let now = Instant::now();
        for k in found
            .iter()
            .chain(attached)
            .filter_map(|k| key_for_repo(k.clone(), repo, false))
        {
            if !got.contains(&k) && map.len() < MAX_MEM_CACHE {
                map.insert((self.dir.clone(), scope.clone(), k), now);
            }
        }
    }
}

pub(super) fn record_started(dir: &Path, started: u64) {
    let mut map = STARTED.lock().unwrap_or_else(|e| e.into_inner());
    if map.len() >= MAX_MEM_CACHE && !map.contains_key(dir) {
        map.clear();
    }
    map.insert(dir.to_path_buf(), started);
}

pub(super) fn take_started(dir: &Path) -> Option<u64> {
    STARTED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(dir)
}

fn row_fetched_times(dir: &Path, row: &Value, repo: Option<&Repo>) -> (Option<u64>, Option<u64>) {
    let (mr, mc) = row_ref(row, repo)
        .and_then(|r| {
            ROW_FETCHED
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(&(dir.to_path_buf(), r))
                .copied()
        })
        .unwrap_or((0, 0));
    let row_at = (mr > 0).then_some(mr).max(row["viewedAtMs"].as_u64());
    (row_at, (mc > 0).then_some(mc).max(row_at))
}

fn same_head(a: &Value, b: &Value) -> bool {
    matches!(a["head"].as_str(), Some(h) if !h.is_empty() && b["head"].as_str() == Some(h))
}

fn protect_newer_checks(was: &Value, fresh: &mut Value, was_c: Option<u64>, fresh_c: u64) -> bool {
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

fn note_row_fetched(dir: &Path, rref: &str, row_at: Option<u64>, checks_at: Option<u64>) {
    let Some(at) = row_at.max(checks_at) else {
        return;
    };
    let mut map = ROW_FETCHED.lock().unwrap_or_else(|e| e.into_inner());
    let entry = (dir.to_path_buf(), rref.to_string());
    if map.len() >= MAX_MEM_CACHE && !map.contains_key(&entry) {
        let cutoff = at.saturating_sub(CLOSED_RECHECK_MS);
        map.retain(|_, (r, c)| (*r).max(*c) >= cutoff);
        if map.len() >= MAX_MEM_CACHE {
            map.clear();
        }
    }
    let slot = map.entry(entry).or_insert((0, 0));
    slot.0 = slot.0.max(row_at.unwrap_or(0));
    slot.1 = slot.1.max(checks_at.unwrap_or(0));
}

pub(super) fn is_recent_closed(dir: &Path, scope: &str, key: &Key, kept: &Value, now: u64) -> bool {
    let map = CLOSED_CHECKED.lock().unwrap_or_else(|e| e.into_inner());
    match map.get(&(dir.to_path_buf(), scope.to_string(), key.clone())) {
        Some(at) => at.elapsed() < CLOSED_RECHECK,
        None => kept["okAt"]
            .as_u64()
            .is_some_and(|at| now.saturating_sub(at) < CLOSED_RECHECK_MS),
    }
}

pub(super) fn note_closed_state(dir: &Path, scope: &str, key: &Key, closed: bool) {
    let mut map = CLOSED_CHECKED.lock().unwrap_or_else(|e| e.into_inner());
    let entry = (dir.to_path_buf(), scope.to_string(), key.clone());
    if closed {
        if map.len() >= MAX_MEM_CACHE {
            map.retain(|_, at| at.elapsed() < CLOSED_RECHECK);
        }
        if map.len() < MAX_MEM_CACHE || map.contains_key(&entry) {
            map.insert(entry, Instant::now());
        }
    } else {
        map.remove(&entry);
    }
}

pub(super) fn clear_dir_caches(dir: &Path) {
    for cache in [&CLOSED_CHECKED, &UNRESOLVED] {
        cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|(d, _, _), _| d != dir);
    }
}
