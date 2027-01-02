//! Rolls up each worker family's live state onto its root session row so a root session shows
//! working while workers run, needs-you when a worker waits on the user, and background when a
//! worker left background processes or watches running.

use super::Entry;
use crate::owner;
use brigadier_core::board::{self, Board};
use brigadier_core::fold::{self, Fold, Live, Owner};
use brigadier_core::thread::Thread;
use brigadier_core::{self as core, projects};
use brigadier_frames::procs;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// Caches `projects.json` by its `(len, modified)` stat so idle ticks avoid re-parsing disk.
#[derive(Default)]
pub(super) struct ProjectsCache {
    pub(super) list: Vec<projects::Project>,
    stat: Option<(u64, Option<SystemTime>)>,
}

impl ProjectsCache {
    pub(super) fn refresh(&mut self, data: &Path) -> bool {
        let stat = fs::metadata(data.join("projects.json"))
            .ok()
            .map(|m| (m.len(), m.modified().ok()));
        if self.stat.is_some() && stat == self.stat {
            return false;
        }
        let next = projects::list(data).unwrap_or_default();
        self.stat = stat;
        let diff = next != self.list;
        self.list = next;
        diff
    }
}

/// Whether a board's feature waits on the user to pick a direction. Nothing waits after a build.
fn board_waits(b: &Board) -> bool {
    let dirs = || b.frames.iter().filter(|f| f.kind == "direction");
    b.picked.is_none()
        && !dirs().any(|f| f.state == "drawing")
        && dirs().any(|f| f.state == "ready")
}

/// If a feature on `root`'s Mockups board waits on the user, returns its board file's last write time
/// (ms). Not while another is at work: each line that one writes would mark the chat again.
fn board_waiting(data: &Path, root: &str) -> Option<u64> {
    let dir = brigadier_core::session_dir(data, root);
    let at = fs::metadata(board::path(&dir))
        .and_then(|m| m.modified())
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map_or(0, |d| d.as_millis() as u64);
    let b = board::read(&dir)?;
    let works = |f: &Board| f.agents.iter().any(|a| a.state == "working");
    let waits = |f: &Board| board_waits(f) && !b.all().any(|o| o.id != f.id && works(o));
    b.all().any(waits).then_some(at.max(b.started_at))
}

/// Combines a session's fold mark with error, unseen mockup news, and backgrounded `!` commands.
pub(super) fn own_mark(
    mark: Option<&'static str>,
    has_error: bool,
    news: u64,
    has_shell_bg: bool,
) -> Option<&'static str> {
    match mark {
        _ if has_error => Some("amber"),
        None | Some("background") if news > 0 => Some("unread"),
        None if has_shell_bg => Some("background"),
        m => m,
    }
}

/// Whether the turn its log still has open lost its host or agent, so nothing of it runs [D60]:
/// cut off, or its message never proven taken. One a live host still starts isn't.
pub fn cut_off(f: &Fold, live: &Live, state: &str) -> bool {
    let orphaned = f.turn.as_ref().is_some_and(|t| t.orphaned);
    match state {
        "interrupted" => true,
        "uncertain" | "undelivered" => orphaned || live.owner == Owner::Dead,
        _ => false,
    }
}

/// Minimal `Live` for `end_lost`: only `owner`, `child`, and `now` affect `cut_off` and `unwoken`,
/// avoiding a full process-table scan on every thread open and watch tick.
fn child_live(f: &Fold, owner: Owner) -> Live {
    let child = f
        .child
        .as_ref()
        .filter(|c| !c.exited)
        .and_then(|c| procs::same(c.pid, c.start_us));
    Live {
        owner,
        child,
        running_below: 0,
        jobs: 0,
        left: vec![],
        mine: vec![],
        watches: vec![],
        orphans: 0,
        disk_full: false,
        now: brigadier_frames::log::now_ms(),
    }
}

/// Ends in `thread`, a copy of session `id`'s, what its log may never say ended: a turn cut off
/// [D60], and a block held for a wake or a carry-on that isn't coming. `stuck`: its rebirth failed.
/// A worker's ask's turn that runs long shows here too, as its log may say nothing meanwhile.
pub fn end_lost(data: &Path, id: &str, thread: &mut Thread, stuck: bool) {
    if !thread.running() {
        return;
    }
    let f = thread.status_fold();
    let live = child_live(f, owner::state(data, id));
    let state = &fold::status(f, &live)["state"];
    if cut_off(f, &live, state.as_str().unwrap_or("")) {
        return thread.interrupt(live.now);
    }
    if f.turn.is_some() {
        return thread.lasting(live.now);
    }
    let due = core::load(data, id).map(|s| core::rebirth::due(&s, f));
    let cuts = stuck || !matches!(due, Ok(Some("cut" | "switch" | "back")));
    thread.unwoken(live.child.is_some(), cuts, live.now);
}

/// Whether a session is completely idle and can be skipped until its log, folder, or inbox changes.
pub(super) fn at_rest(
    f: &Fold,
    live: &Live,
    shell_bg_empty: bool,
    mark: Option<&'static str>,
    worker: &Value,
) -> bool {
    f.turn.is_none()
        && f.workers.is_empty()
        && f.agents.is_empty()
        && (live.jobs, live.orphans) == (0, 0)
        && live.left.is_empty()
        && live.watches.is_empty()
        && shell_bg_empty
        && mark != Some("working")
        && worker["kind"] != "working"
}

/// A lead's workers by where they stand, for its row's `workerCounts`; a reviewer isn't one.
#[derive(Default)]
struct Counts {
    of: BTreeMap<&'static str, u64>,
    files: BTreeSet<String>,
}

impl Counts {
    fn add(&mut self, w: &Value) {
        if !w["reviews"].is_null() {
            return;
        }
        let merge = w["merge"].as_str();
        let at = match w["kind"].as_str() {
            Some("working") => "active",
            Some("needsYou" | "limit") => "needs",
            Some("failed") => "failed",
            Some("paused") => "paused",
            Some("doneNotMerged") => "unmerged",
            _ if matches!(merge, Some("conflict" | "waiting_lead")) => "unmerged",
            _ => return,
        };
        *self.of.entry(at).or_default() += 1;
        for o in w["overlaps"].as_array().into_iter().flatten() {
            self.files.extend(o["file"].as_str().map(String::from));
        }
    }

    /// None when every count is zero.
    fn json(self) -> Option<Value> {
        if self.of.is_empty() && self.files.is_empty() {
            return None;
        }
        let n = |k: &str| self.of.get(k).copied().unwrap_or(0);
        Some(
            serde_json::json!({"active": n("active"), "needs": n("needs"), "failed": n("failed"),
            "paused": n("paused"), "unmerged": n("unmerged"), "overlaps": self.files.len()}),
        )
    }
}

#[derive(Default)]
pub(super) struct Rollup {
    /// Every known worker session id mapped to its top-level root session id.
    worker_roots: BTreeMap<String, String>,
}

impl Rollup {
    pub(super) fn clear(&mut self) {
        self.worker_roots.clear();
    }

    /// Commits `pending` rows into `rows`, rolls active worker states onto affected root sessions,
    /// and pushes every actually changed row into `changed`.
    pub(super) fn apply(
        &mut self,
        data: &Path,
        entries: &BTreeMap<String, Entry>,
        rows: &mut BTreeMap<String, Value>,
        pending: BTreeMap<String, Value>,
        gone: &[String],
        changed: &mut Vec<Value>,
    ) {
        let mut affected = BTreeSet::new();
        let mut worker_changed = BTreeSet::new();
        for id in gone {
            if let Some(root) = self.worker_roots.remove(id) {
                worker_changed.insert(root.clone());
                affected.insert(root);
            }
        }
        let mut pending_roots = BTreeMap::new();
        for (id, row) in pending {
            if let Some(root) = row["worker"]["root"].as_str() {
                if let Some(prev) = self.worker_roots.insert(id.clone(), root.into())
                    && prev != root
                {
                    worker_changed.insert(prev.clone());
                    affected.insert(prev);
                }
                worker_changed.insert(root.to_string());
                affected.insert(root.to_string());
                if rows.get(&id) != Some(&row) {
                    rows.insert(id, row.clone());
                    changed.push(row);
                }
            } else {
                if let Some(prev) = self.worker_roots.remove(&id) {
                    worker_changed.insert(prev.clone());
                    affected.insert(prev);
                }
                affected.insert(id.clone());
                pending_roots.insert(id, row);
            }
        }
        if affected.is_empty() {
            return;
        }
        // Aggregate worker state per affected root in a single O(workers) scan.
        let mut flags: BTreeMap<&str, (bool, bool, bool)> = BTreeMap::new();
        let mut counts: BTreeMap<&str, Counts> = BTreeMap::new();
        for (wid, root) in &self.worker_roots {
            if !affected.contains(root) {
                continue;
            }
            let Some(w) = rows.get(wid) else { continue };
            let archived = !matches!(w["archived"], Value::Null | Value::Bool(false));
            if archived || w["lifecycle"]["op"] == "delete" {
                continue;
            }
            // A night's own ask, or one its schedule denies, is answered by itself: still working.
            let night = entries
                .get(root)
                .is_some_and(|e| e.marks.overnight.night() && e.marks.archived.is_none());
            let carded = entries
                .get(wid)
                .is_none_or(|e| e.ahead.as_ref().unwrap_or(&e.done).fold.left_to_user());
            let answers = night && w["state"] == "waiting_answer" && !carded;
            let (kind, mark) = (&w["worker"]["kind"], &w["mark"]);
            let entry = flags.entry(root.as_str()).or_default();
            entry.0 |= (matches!(w["state"].as_str(), Some("waiting_answer" | "sign_in"))
                || kind == "needsYou")
                && (mark != "working" || w["state"] == "sign_in")
                && !answers;
            // Waking for its own workers' results, switching, or with what's next on its way.
            entry.1 |= kind == "working"
                || w["switching"] == true
                || (mark == "working" && kind != "paused")
                || answers;
            entry.2 |= w["background"].as_array().is_some_and(|a| !a.is_empty())
                || w["watches"].as_array().is_some_and(|a| !a.is_empty());
            counts.entry(root.as_str()).or_default().add(&w["worker"]);
        }
        let mockups = crate::mods::mockups_on(data);
        for root in affected {
            let from_pending = pending_roots.remove(&root);
            let was_pending = from_pending.is_some();
            let Some(mut row) = from_pending.or_else(|| rows.get(&root).cloned()) else {
                continue;
            };
            let (needs, mut busy, bg) = flags.get(root.as_str()).copied().unwrap_or_default();
            let entry = entries.get(&root);
            if !busy && let Some(e) = entry {
                let f = e.ahead.as_ref().unwrap_or(&e.done);
                busy = f.fold.workers.iter().any(|wid| {
                    !rows.contains_key(wid)
                        && crate::workers::record(data, &root, wid)
                            .is_some_and(|r| r.state == "starting")
                });
            }
            let own = entry.and_then(|e| e.own_mark);
            // A worker's result written as this pass read it: its delivery wakes it next.
            if let Some(e) = entry.filter(|e| e.marks.archived.is_none())
                && !busy
                && !matches!(own, Some("working" | "needs"))
                && (!was_pending || worker_changed.contains(&root))
            {
                let f = &e.ahead.as_ref().unwrap_or(&e.done).fold;
                let state = row["state"].as_str().unwrap_or("");
                let between = matches!(state, "idle" | "idle_jobs" | "stopped" | "failed");
                if between
                    && !fold::resumable(f, state)
                    && core::session_dir(data, &root).join("results").is_dir()
                {
                    busy = crate::workers::will_deliver(data, &root, state, f);
                }
            }
            let board_at =
                (mockups && !busy && !needs && entry.is_none_or(|e| e.marks.archived.is_none()))
                    .then(|| board_waiting(data, &root))
                    .flatten();
            if let Some(at) = board_at
                && at > row["finished"].as_u64().unwrap_or(0)
            {
                row["finished"] = at.into();
            }
            let board_unread = board_at.is_some_and(|at| at > entry.map_or(0, |e| e.marks.seen));
            let effective = match own {
                Some("needs") => Some("needs"),
                _ if needs => Some("needs"),
                Some("working") => Some("working"),
                Some("amber") => Some("amber"),
                _ if busy => Some("working"),
                Some("unread") => Some("unread"),
                _ if board_unread => Some("unread"),
                Some("background") => Some("background"),
                None if bg => Some("background"),
                other => other,
            };
            row["mark"] = effective.into();
            // Snoozed till a time to come, a full pass bringing it back once that passes; or at
            // once when it starts needing the user.
            let now = brigadier_frames::log::now_ms();
            let mut snoozed = entry
                .and_then(|e| e.marks.snoozed)
                .filter(|&until| until > now);
            let raised = |m: Option<&str>| matches!(m, Some("needs" | "amber"));
            let was = rows.get(&root).map(|r| r["mark"].as_str());
            if raised(effective) && was.is_some_and(|m| !raised(m)) && snoozed.is_some() {
                let _ = fs::remove_file(brigadier_core::session_dir(data, &root).join("snoozed"));
                snoozed = None;
            }
            row["snoozed"] = snoozed.into();
            row["workersBusy"] = busy.into();
            row["workerNeeds"] = needs.into();
            row["workerBg"] = bg.into();
            row["workerCounts"] = counts.remove(root.as_str()).and_then(Counts::json).into();
            if rows.get(&root) != Some(&row) {
                rows.insert(root, row.clone());
                changed.push(row);
            }
        }
    }
}
