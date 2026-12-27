//! The PR watch [D1009, D1017, D1047, D1192]: every published, unarchived session's PRs read on
//! the host's own CLI on a schedule, as VS Code's PR extension polls: every 30 s while
//! checks run, 2 min with a PR open or none yet, 5 min otherwise, on battery, or with no window open or
//! none visible (proposed, D1047).
//! Each read keeps `prs.json` in the session's folder, whose change the index publishes on the
//! session's row; a folder chat's, with each claimed repo's. It wakes the agent only
//! where the user asked for that (`wake`) [D1027]. A session made due (a turn, its card opened,
//! its branch pushed) is read at once, before the rest [D200].

mod every;
mod folders;
pub(super) mod wake;

use super::pace::Pace;
use super::{Shared, lock};
use brigadier_core::{host, ids, session_dir};
use every::{
    Next, OPEN, RUNNING, has_merged, has_none, kept_at, kept_dir, no_checkout, pace_of, quicken,
    reconcile,
};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, LazyLock, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use wake::{clear_watch, watch_enabled};

const TICK: Duration = Duration::from_secs(10);
/// The most between two looks at every session with nothing due and no window visible.
const RESTS: Duration = Duration::from_secs(60);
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

pub(super) fn poke() {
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
        let mut last = Pace::Closed;
        loop {
            folders::poll(&data, &state);
            // A window or phone is open while any client is subscribed.
            let pace = lock(&state).pace();
            let window = pace != Pace::Closed;
            if pace > last {
                quicken(&mut lock(&next), &data, pace);
            }
            last = pace;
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
            let mut rests = now
                + if pace <= Pace::Hidden {
                    RESTS
                } else {
                    Duration::ZERO
                };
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
                let pace = every::of(&data, pace, owner_id);
                if pace > Pace::Hidden {
                    rests = now;
                }
                let now_at = kept_at(&data, &id);
                let (mut due, mut triggered_by_moved, prev_errors, check_moved) = {
                    let mut next_map = lock(&next);
                    match next_map.get_mut(&id) {
                        None => (true, false, 0, false),
                        Some(entry) => {
                            if entry.left != now_at {
                                reconcile(entry, &data, &id, now_at, now, pace);
                            }
                            rests = rests.min(entry.at.max(now));
                            if entry.at <= now {
                                (true, false, entry.errors, false)
                            } else {
                                let check = pace > Pace::Hidden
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
                if no_checkout(&data, &id) {
                    let ok_at =
                        now_at.and_then(|_| host::kept(&kept_dir(&data, &id))["okAt"].as_u64());
                    let (wait, errors) = pace_of(None, pace, prev_errors);
                    let at = now + wait;
                    let mut q = lock(&QUEUE);
                    if lock(&busy).contains_key(&id) {
                        continue;
                    }
                    q.shown.remove(&id);
                    rests = rests.min(at);
                    lock(&next).insert(
                        id,
                        Next {
                            at,
                            started: now,
                            left: now_at,
                            ok_at,
                            merged: false,
                            moved_noop: triggered_by_moved,
                            errors,
                        },
                    );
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
                    let owner_id = id.split_once('@').map_or(id.as_str(), |(s, _)| s);
                    let pace = lock(&state).pace();
                    let pace = every::of(&data, pace, owner_id);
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
                    let (wait, errors) = pace_of(kept.as_ref(), pace, prev_errors);
                    // A turn at work may raise its published branch's PR any moment.
                    let works =
                        |id| (lock(&state).rows.get(id)).is_some_and(|row| row["running"] == true);
                    let soon = wait == OPEN && has_none(kept.as_ref()) && works(owner_id);
                    let at = Instant::now() + if soon { RUNNING } else { wait };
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
            loop {
                let poked = lock(&POKED);
                let (mut poked, _) = WAKE
                    .wait_timeout_while(poked, TICK, |poked| !*poked)
                    .unwrap_or_else(|e| e.into_inner());
                let was = std::mem::take(&mut *poked);
                drop(poked);
                if was || Instant::now() >= rests || lock(&state).pace() != last {
                    break;
                }
                folders::poll(&data, &state);
            }
        }
    });
}
