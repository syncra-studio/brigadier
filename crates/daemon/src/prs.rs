//! The PR watch [D1009, D1017, D1047, D1192]: every published, unarchived session's PRs read on
//! the host's own CLI on a schedule, as VS Code's PR extension polls: every 30 s while
//! checks run, 2 min with a PR open or none yet, 5 min otherwise or with no window open (proposed, D1047).
//! Each read keeps `prs.json` in the session's folder, whose change the index publishes on the
//! session's row; a folder chat's, with each claimed repo's. It wakes the agent only
//! where the user asked for that (`wake`) [D1027]. A session made due (a turn, its card opened,
//! its branch pushed) is read at once, before the rest [D200].

mod folders;
pub(super) mod wake;

use super::{Shared, lock};
use brigadier_core::{host, ids, session_dir};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, LazyLock, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime};
use wake::{clear_watch, watch_enabled};

const TICK: Duration = Duration::from_secs(10);
const RUNNING: Duration = Duration::from_secs(30);
const OPEN: Duration = Duration::from_secs(2 * 60);
const QUIET: Duration = Duration::from_secs(5 * 60);
/// Coalescing window for passive wakes (`shown`, `turned`) after a read just started.
const COALESCE_PASSIVE: Duration = Duration::from_secs(2);
/// Coalescing window for duplicate mutation/manual refreshes right after a forced read started.
const COALESCE_FORCED: Duration = Duration::from_millis(500);
/// Proposed: how many sessions' hosts are read at once.
const AT_ONCE: usize = 4;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Wake {
    Passive,
    Changed,
    Pushed,
}

#[derive(Default)]
struct Queue {
    /// Sessions to read soon (turn end, card open, focus, push, mutation), by strongest wake kind.
    due: HashMap<String, Wake>,
    /// Subset of `due` prioritized ahead of background polls.
    shown: HashSet<String>,
    /// Folder-chat session IDs from `turned`, expanded to claimed repos on the watch loop.
    expand: HashSet<String>,
    /// True when the scheduler left at least one due session waiting on `AT_ONCE`.
    backlog: bool,
}

impl Queue {
    fn mark_due(&mut self, id: String, kind: Wake) {
        self.due
            .entry(id)
            .and_modify(|was| *was = (*was).max(kind))
            .or_insert(kind);
    }
}

/// Lock order across this module: `QUEUE` -> `busy` -> `next`. `POKED` is always standalone.
static QUEUE: LazyLock<Mutex<Queue>> = LazyLock::new(|| Mutex::new(Queue::default()));
/// Set when a session became due or a read ended with work waiting: run now, not at `TICK`.
static POKED: Mutex<bool> = Mutex::new(false);
static WAKE: Condvar = Condvar::new();
/// Shared daemon subscriber state, recorded once when `watch` starts so `git::auto_fetch` can
/// tell whether any desktop window or phone is subscribed without changing its startup API.
static STATE: OnceLock<Shared> = OnceLock::new();

/// Whether any desktop window or phone is currently subscribed to the daemon's lists.
pub(super) fn has_subscribers() -> bool {
    STATE
        .get()
        .is_some_and(|state| !lock(state).subs.is_empty())
}

/// Reads the live folders again soon, at once after a PR write: a PR no chat has is only in them.
pub(super) fn folders_changed() {
    folders::ask();
    poke();
}

fn poke() {
    *lock(&POKED) = true;
    WAKE.notify_one();
}

/// Evicts a deleted session from pending PR watch queues.
pub(super) fn evict(id: &str) {
    let prefix = format!("{id}@");
    let drop = |s: &String| s == id || s.starts_with(&prefix);
    let mut q = lock(&QUEUE);
    q.due.retain(|s, _| !drop(s));
    q.shown.retain(|s| !drop(s));
    q.expand.retain(|s| !drop(s));
}

/// These sessions' PRs are read now: a turn began or ended.
pub(super) fn turned(ids: &[&str]) {
    let mut added = false;
    {
        let mut q = lock(&QUEUE);
        for id in ids.iter().copied().filter(|id| !id.is_empty()) {
            let owned = id.to_string();
            if !id.contains('@') {
                q.expand.insert(owned.clone());
            }
            q.mark_due(owned, Wake::Passive);
            added = true;
        }
    }
    if added {
        poke();
    }
}

/// A session's PR or branch changed (mutation or manual refresh): its PRs and any folder-chat
/// claims are read in one coalesced pass [D494].
pub(super) fn changed(data: &Path, id: &str) {
    if id.is_empty() {
        return;
    }
    let mut targets = vec![id.to_string()];
    if let Some((owner, _)) = id.split_once('@') {
        if !owner.is_empty() {
            targets.push(owner.to_string());
        }
    } else {
        for (name, _) in brigadier_core::folder::claims(&session_dir(data, id)) {
            targets.push(format!("{id}@{name}"));
        }
    }
    {
        let mut q = lock(&QUEUE);
        for target in targets {
            q.shown.insert(target.clone());
            q.mark_due(target, Wake::Changed);
        }
    }
    poke();
}

fn enqueue_shown(ids: &[&str], kind: Wake) {
    let mut added = false;
    {
        let mut q = lock(&QUEUE);
        for id in ids.iter().copied().filter(|id| !id.is_empty()) {
            let owned = id.to_string();
            q.shown.insert(owned.clone());
            q.mark_due(owned, kind);
            // A folder chat's card lists its own beside the claimed repo's picked on it [D494].
            if let Some((owner, _)) = id.split_once('@')
                && !owner.is_empty()
            {
                q.mark_due(owner.to_string(), kind);
            }
            added = true;
        }
    }
    if added {
        poke();
    }
}

/// These sessions' branch or remote state changed (push or branch switch): keep a refresh pending
/// if a read already started, and never drop it in the passive coalescing window [D200].
pub(super) fn pushed(ids: &[&str]) {
    enqueue_shown(ids, Wake::Pushed);
}

/// These sessions' PRs are read now, first: their card opened or the window took focus [D200].
pub(super) fn shown(ids: &[&str]) {
    enqueue_shown(ids, Wake::Passive);
}

pub(super) fn watch(data: PathBuf, state: Shared) {
    let _ = STATE.set(state.clone());
    thread::spawn(move || {
        // When each session is read next, with its `prs.json` as that read left it, and those
        // being read now: one slow host never holds up the others, no session is read twice at
        // once, and PRs another read kept (`host list`, `host view`) update its pace without a
        // redundant host fetch.
        let next: Arc<Mutex<HashMap<String, Next>>> = Arc::default();
        let busy: Arc<Mutex<HashMap<String, (Instant, Wake)>>> = Arc::default();
        loop {
            folders::poll(&data, &state);
            // A window or phone is open while any client is subscribed.
            let window = !lock(&state).subs.is_empty();
            // Skip archived sessions before expanding claims so neither starts a git process.
            let mut ids: Vec<String> = (ids(&data).into_iter())
                .filter(|id| !session_dir(&data, id).join("archived").exists())
                .flat_map(|id| {
                    let claims = brigadier_core::folder::claims(&session_dir(&data, &id));
                    let repos: Vec<_> = claims
                        .into_iter()
                        .map(|(name, _)| format!("{id}@{name}"))
                        .collect();
                    std::iter::once(id).chain(repos)
                })
                .collect();
            let active: HashSet<String> = ids.iter().cloned().collect();
            lock(&next).retain(|id, _| active.contains(id));
            let (first, shown_now) = {
                let mut q = lock(&QUEUE);
                q.due.retain(|id, _| active.contains(id));
                q.shown.retain(|id| active.contains(id));
                q.expand.retain(|id| active.contains(id));
                if !q.expand.is_empty() {
                    let expanded: Vec<String> = ids
                        .iter()
                        .filter(|id| {
                            id.split_once('@')
                                .is_some_and(|(owner, _)| q.expand.contains(owner))
                        })
                        .cloned()
                        .collect();
                    for id in expanded {
                        q.mark_due(id, Wake::Passive);
                    }
                    q.expand.clear();
                }
                let reading = lock(&busy);
                let mut next_map = lock(&next);
                let mut first = HashMap::new();
                let due_ids: Vec<(String, Wake)> = q.due.drain().collect();
                for (id, kind) in due_ids {
                    if let Some(&(started, busy_kind)) = reading.get(&id) {
                        let coalesce = match kind {
                            Wake::Passive => started.elapsed() < COALESCE_PASSIVE,
                            Wake::Changed | Wake::Pushed => {
                                busy_kind == Wake::Changed && started.elapsed() < COALESCE_FORCED
                            }
                        };
                        if !coalesce {
                            // Started before this change: stay due for right after it finishes.
                            q.mark_due(id, kind);
                        }
                        continue;
                    }
                    if kind == Wake::Passive
                        && next_map
                            .get(&id)
                            .is_some_and(|n| n.started.elapsed() < COALESCE_PASSIVE)
                    {
                        q.shown.remove(&id);
                        continue;
                    }
                    next_map.remove(&id);
                    first.insert(id, kind);
                }
                let shown_now = q.shown.clone();
                q.backlog = false;
                (first, shown_now)
            };
            // Those shown go first, then those made due: one just opened never waits behind the rest.
            ids.sort_by_key(|id| (!shown_now.contains(id), !first.contains_key(id)));
            // Made due but every slot is taken: it stays first for when one frees.
            let mut waiting: Vec<(String, Wake)> = Vec::new();
            let mut has_backlog = false;
            let now = Instant::now();
            for id in ids {
                let owner_id = id.split_once('@').map_or(id.as_str(), |(s, _)| s);
                let first_kind = first.get(&id).copied();
                let kind = first_kind.unwrap_or(Wake::Passive);
                let is_forced = kind != Wake::Passive;
                let watching = !window && !is_forced && watch_enabled(&data, owner_id);
                // Clear disabled watch baselines even while disconnected, with no host read.
                if !id.contains('@') && !watching {
                    clear_watch(&data, &state, owner_id);
                }
                // Avoid idle/disconnected polling unless explicit mutation or PR-wake is on.
                if !window && !is_forced && !watching {
                    continue;
                }
                let now_at = kept_at(&data, &id);
                let (mut due, mut triggered_by_moved, prev_errors, check_moved) = {
                    let mut next_map = lock(&next);
                    match next_map.get_mut(&id) {
                        None => (true, false, 0, false),
                        Some(entry) => {
                            if entry.left != now_at {
                                reconcile(entry, &data, &id, now_at, now, window);
                            }
                            if entry.at <= now {
                                (true, false, entry.errors, false)
                            } else {
                                let check = window
                                    && entry.merged
                                    && !entry.moved_noop
                                    && !id.contains('@');
                                (false, false, entry.errors, check)
                            }
                        }
                    }
                };
                if check_moved && host::moved_on(&data, &id) {
                    due = true;
                    triggered_by_moved = true;
                }
                if !due {
                    continue;
                }
                let started = Instant::now();
                {
                    let mut reading = lock(&busy);
                    if reading.contains_key(&id) {
                        continue;
                    }
                    if reading.len() >= AT_ONCE {
                        has_backlog = true;
                        if let Some(kind) = first_kind {
                            waiting.push((id, kind));
                        }
                        continue;
                    }
                    reading.insert(id.clone(), (started, kind));
                }
                lock(&QUEUE).shown.remove(&id);
                let (data, state, next, busy) =
                    (data.clone(), state.clone(), next.clone(), busy.clone());
                thread::spawn(move || {
                    let before_at = kept_at(&data, &id);
                    let before = host::kept(&kept_dir(&data, &id));
                    let window = !lock(&state).subs.is_empty();
                    let owner_id = id.split_once('@').map_or(id.as_str(), |(s, _)| s);
                    let dir = session_dir(&data, owner_id);
                    let kept = match dir.join("archived").exists() {
                        true => None,
                        false => match host::pr(&data, &id) {
                            Ok(pr) => pr.watch(),
                            // A folder chat has no checkout of its own.
                            Err(_) => host::chat(&data, &id),
                        },
                    };
                    if let Some(read) = &kept {
                        wake::check(&data, &state, owner_id, read);
                    }
                    let after_at = kept_at(&data, &id);
                    if after_at != before_at {
                        brigadier::queue::wake::now();
                        if host::kept(&kept_dir(&data, &id))["prs"] != before["prs"] {
                            folders::ask();
                        }
                    }
                    let ok_at = match &kept {
                        Some(k) => k["okAt"].as_u64(),
                        None => after_at
                            .and_then(|_| host::kept(&kept_dir(&data, &id))["okAt"].as_u64()),
                    };
                    let (pace, errors) = pace_of(kept.as_ref(), window, prev_errors);
                    // A turn at work may raise its published branch's PR any moment.
                    let works =
                        |id| (lock(&state).rows.get(id)).is_some_and(|row| row["running"] == true);
                    let soon = pace == OPEN && has_none(kept.as_ref()) && works(owner_id);
                    let at = Instant::now() + if soon { RUNNING } else { pace };
                    let moved_noop = triggered_by_moved && kept.is_none() && after_at == before_at;
                    // Under `QUEUE`'s lock, as the scheduler reads it: a change noted meanwhile is never lost.
                    let should_poke = {
                        let q = lock(&QUEUE);
                        lock(&busy).remove(&id);
                        lock(&next).insert(
                            id.clone(),
                            Next {
                                at,
                                started,
                                left: after_at,
                                ok_at,
                                merged: has_merged(kept.as_ref()),
                                moved_noop,
                                errors,
                            },
                        );
                        !q.due.is_empty() || q.backlog
                    };
                    if should_poke {
                        poke();
                    }
                });
            }
            let retry_now = {
                let mut q = lock(&QUEUE);
                for (id, kind) in waiting {
                    q.mark_due(id, kind);
                }
                if has_backlog {
                    q.backlog = true;
                }
                has_backlog && lock(&busy).len() < AT_ONCE
            };
            if retry_now {
                continue;
            }
            let poked = lock(&POKED);
            let (mut poked, _) = WAKE
                .wait_timeout_while(poked, TICK, |poked| !*poked)
                .unwrap_or_else(|e| e.into_inner());
            *poked = false;
        }
    });
}

/// Schedule and reconciliation metadata for one session or folder-chat claim.
struct Next {
    at: Instant,
    started: Instant,
    left: Option<SystemTime>,
    ok_at: Option<u64>,
    merged: bool,
    moved_noop: bool,
    errors: u32,
}

/// Reconciles an external `prs.json` write: advances the full-session deadline only when a
/// full-session read (`host list`) succeeded (or first failed); preserves it for one-row writes
/// (`host view`) and `detach`, only pulling it forward when pace tightens.
fn reconcile(
    entry: &mut Next,
    data: &Path,
    id: &str,
    now_at: Option<SystemTime>,
    now: Instant,
    window: bool,
) {
    let kept_val = host::kept(&kept_dir(data, id));
    let kept_opt = (!kept_val.is_null()).then_some(kept_val);
    let ok_at = kept_opt.as_ref().and_then(|k| k["okAt"].as_u64());
    let has_error = kept_opt.as_ref().is_some_and(|k| !k["error"].is_null());
    let row_created = entry.ok_at.is_none()
        && kept_opt
            .as_ref()
            .and_then(|k| k["prs"].as_array())
            .is_some_and(|prs| prs.iter().any(|p| p["viewedAtMs"].is_u64()));
    let full_ok = ok_at.is_some() && ok_at != entry.ok_at && !has_error && !row_created;
    if full_ok || (has_error && entry.errors == 0) {
        let age = now_at
            .and_then(|t| t.elapsed().ok())
            .unwrap_or(Duration::ZERO);
        let (pace, errors) = pace_of(kept_opt.as_ref(), window, 0);
        entry.at = now + pace.saturating_sub(age);
        entry.errors = errors;
    } else if !has_error {
        let (pace, _) = pace_of(kept_opt.as_ref(), window, 0);
        entry.at = entry.at.min(now + pace);
    }
    entry.left = now_at;
    entry.ok_at = ok_at;
    entry.merged = has_merged(kept_opt.as_ref());
    entry.moved_noop = false;
}

fn kept_dir(data: &Path, id: &str) -> PathBuf {
    // A claimed repo's are beside its claim; a session's own, read without the projects list.
    match id.contains('@') {
        true => host::dir(data, id),
        false => session_dir(data, id),
    }
}

fn kept_at(data: &Path, id: &str) -> Option<SystemTime> {
    std::fs::metadata(kept_dir(data, id).join("prs.json"))
        .and_then(|m| m.modified())
        .ok()
}

fn has_merged(kept: Option<&Value>) -> bool {
    kept.and_then(|k| k["prs"].as_array())
        .is_some_and(|prs| prs.iter().any(|p| p["state"] == "merged"))
}

fn has_none(kept: Option<&Value>) -> bool {
    kept.and_then(|k| k["prs"].as_array())
        .is_some_and(Vec::is_empty)
}

fn pace_of(kept: Option<&Value>, window: bool, prev_errors: u32) -> (Duration, u32) {
    if kept.is_some_and(|k| !k["error"].is_null()) {
        let errors = prev_errors.saturating_add(1);
        // Back off errored sessions (5m, 10m, 15m) so offline/auth failures never hammer at 30s/2m.
        return (QUIET * errors.min(3), errors);
    }
    (every(kept, window), 0)
}

fn every(kept: Option<&Value>, window: bool) -> Duration {
    let prs: Vec<&Value> = (kept.and_then(|k| k["prs"].as_array()).into_iter().flatten()).collect();
    let open: Vec<&&Value> = prs.iter().filter(|p| p["state"] == "open").collect();
    match () {
        _ if !window => QUIET,
        // Published with no PR yet: one made outside the app (gh, the host's page) shows soon.
        _ if has_none(kept) => OPEN,
        _ if open.is_empty() => QUIET,
        _ if open
            .iter()
            .any(|p| p["running"].as_u64().is_some_and(|n| n > 0)) =>
        {
            RUNNING
        }
        _ => OPEN,
    }
}
