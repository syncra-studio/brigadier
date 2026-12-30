//! A session's small files, as its row shows them.

use brigadier_core as core;
use brigadier_core::fold::{Fold, Live, Owner};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::Path;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use std::{fs, io};

type FileStamp = Option<(SystemTime, u64)>;

/// Files in the session folder whose change updates `Marks`, `row.touched`, or wakes a session at
/// rest. Writing `draft` or `focus.json` bumps the folder's mtime without changing any of these.
const MARK_FILES: [&str; 21] = [
    "title",
    "pinned",
    "placed",
    "labels",
    "seen",
    "snoozed",
    "archived",
    "lifecycle.json",
    core::session::FAILED,
    "queue.json",
    "worker.json",
    "prs.json",
    "pr-seen",
    "pr-watch.json",
    "overnight.json",
    "tabs.json",
    "session.json",
    "owner.json",
    "background",
    "marks",
    "refreshing",
];
/// Its folders whose files other sessions' rows show too.
const SHARED: [&str; 2] = ["workers", "board"];
const PRS_INDEX: usize = 11;
const PR_SEEN_INDEX: usize = 12;

/// Full-precision modification stamp for `Marks`: the session's mark files, `peers/out`, and every
/// claimed repository's `prs.json`. `dir` caches the folder's mtime to skip re-stating `MARK_FILES`
/// when the folder itself has not changed; equality ignores `dir` so `draft`/`focus.json` writes
/// never wake a session at rest or bump `row.touched`.
#[derive(Default, Clone, Eq)]
pub(super) struct Stamp {
    dir: Option<SystemTime>,
    files: [FileStamp; MARK_FILES.len()],
    /// It has a `peers` folder, whose changes don't show in its own time.
    peers: bool,
    /// Its workers' records and its Mockups board, which others' rows read (`SHARED`).
    shared: [Option<SystemTime>; SHARED.len()],
    peers_out: Option<SystemTime>,
    claims: Vec<(String, FileStamp)>,
}

impl PartialEq for Stamp {
    fn eq(&self, other: &Self) -> bool {
        self.files == other.files
            && self.peers_out == other.peers_out
            && self.claims == other.claims
    }
}

fn file_stamp(path: &Path) -> FileStamp {
    let meta = fs::metadata(path).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

fn time(path: &Path) -> Option<SystemTime> {
    fs::metadata(path).and_then(|m| m.modified()).ok()
}

impl Stamp {
    pub(super) fn of(dir: &Path, prev: Option<&super::Entry>) -> Stamp {
        let dir_at = time(dir);
        let files = match prev.and_then(|e| e.rest.as_ref()).map(|r| &r.1) {
            Some(p) if p.dir == dir_at => {
                let mut f = p.files;
                f[PRS_INDEX] = file_stamp(&dir.join(MARK_FILES[PRS_INDEX]));
                f[PR_SEEN_INDEX] = file_stamp(&dir.join(MARK_FILES[PR_SEEN_INDEX]));
                f
            }
            _ => std::array::from_fn(|i| file_stamp(&dir.join(MARK_FILES[i]))),
        };
        let peers = dir.join("peers").exists();
        let claims = match fs::metadata(dir.join("repos")).is_ok_and(|m| m.is_dir()) {
            true => core::folder::claims(dir)
                .into_iter()
                .map(|(name, rec)| (name, file_stamp(&rec.join("prs.json"))))
                .collect(),
            false => Vec::new(),
        };
        Stamp {
            dir: dir_at,
            files,
            peers_out: time(&dir.join("peers/out")),
            claims,
            peers,
            shared: SHARED.map(|p| time(&dir.join(p))),
        }
    }

    pub(super) fn touched(&self) -> u64 {
        self.files
            .iter()
            .flatten()
            .map(|(t, _)| *t)
            .chain(self.peers_out)
            .chain(self.claims.iter().filter_map(|(_, s)| s.map(|(t, _)| t)))
            .max()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis() as u64)
    }
}

/// Builds the rest key for `dir`, reusing `prev`'s file stamps when `dir`'s mtime is unchanged.
pub(super) fn key(len: u64, dir: &Path, prev: Option<&super::Entry>) -> super::Key {
    let at = |p: &str| time(&dir.join(p));
    (len, Stamp::of(dir, prev), at("peers/in"), at("results"))
}

/// Whether `e.rest` matches `key`, syncing its cached folder mtime when only ignored files changed.
pub(super) fn same_rest(e: &mut super::Entry, key: &super::Key) -> bool {
    let Some(rest) = e.rest.as_mut().filter(|r| **r == *key) else {
        return false;
    };
    (rest.1.dir, rest.1.peers, rest.1.shared) = (key.1.dir, key.1.peers, key.1.shared);
    true
}

/// Whether session `e`, at rest, hasn't moved since its row was worked out, by a few reads in place
/// of them all. What it had no file for then comes with its folder's own time; a claimed
/// repository's PRs don't, so one with claims is looked at whole.
pub(super) fn still(e: &super::Entry, dir: &Path, full: bool) -> bool {
    let Some((len, stamp, peers_in, results)) = &e.rest else {
        return false;
    };
    let at = |p: &str| time(&dir.join(p));
    let same = |p: &str, was: Option<SystemTime>| was.is_none() || at(p) == was;
    // A host binds its socket in the folder before it serves; a Windows pipe leaves no file.
    let quiet = cfg!(unix) && e.asleep && !full;
    stamp.claims.is_empty()
        && time(dir) == stamp.dir
        // Written over in place, these leave their folder's time as it was.
        && (!full
            || [PRS_INDEX, PR_SEEN_INDEX].iter().all(|&i| {
                stamp.files[i].is_none() || file_stamp(&dir.join(MARK_FILES[i])) == stamp.files[i]
            }))
        && (quiet || fs::metadata(dir.join("log")).map_or(0, |m| m.len()) == *len)
        && (!stamp.peers || at("peers/in") == *peers_in && at("peers/out") == stamp.peers_out)
        && same("results", *results)
        && (SHARED.iter().zip(stamp.shared)).all(|(p, was)| same(p, was))
}

/// Whether a session at rest is asleep: nothing its row shows moves with the clock or with git, and
/// no host lives to write to its log.
pub(super) fn asleep(m: &Marks, f: &Fold, live: &Live, worker: &Value) -> bool {
    let over = matches!(
        worker["kind"].as_str(),
        None | Some("done" | "merged" | "stopped" | "failed")
    );
    live.owner == Owner::Dead
        && f.limit.is_none()
        && m.snoozed.is_none()
        && over
        && worker["reviewing"] != true
}

/// Files under `<data>` that an asleep session's row reads, stamped by time and length so writes
/// elsewhere in `<data>` (such as `process-marks`) do not force a whole pass over every asleep row.
/// `projects.json` is tracked separately by `ProjectsCache::refresh`.
const QUIET_FILES: [&str; 6] = [
    "accounts.json",
    "usage.json",
    "schedules.json",
    "routing.json",
    "benchmarks.json",
    "mods/mockups/state.json",
];
/// Folders under `<data>` whose entries an asleep session's row reads (`accounts/<id>`,
/// `agents/<backend>.json`). All writes there create, rename, or remove entries.
const QUIET_DIRS: [&str; 2] = ["accounts", "agents"];
type QuietStamp = (
    [FileStamp; QUIET_FILES.len()],
    [Option<SystemTime>; QUIET_DIRS.len()],
);

/// shortcut: safety net for what no stamped file under `<data>` tells (such as a linked account's
/// external folder unplugged or the idle-rebirth clock); every asleep row is re-checked this often.
const WHOLE: Duration = Duration::from_secs(60);

/// What the passes saw last, so the next does no more than what changed asks for.
#[derive(Default)]
pub(super) struct Seen {
    /// The session folders' names, listed again when one comes or goes.
    at: Option<SystemTime>,
    names: Vec<String>,
    /// Something outside one session's own files moved since the last whole pass began.
    pub(super) moved: bool,
    /// When that pass was, and the stamps of `QUIET_FILES` and `QUIET_DIRS` then.
    whole: Option<(Instant, QuietStamp)>,
}

impl Seen {
    /// Whether this full pass may keep the rows of the sessions asleep: nothing global moved since
    /// the last whole one, none of `QUIET_FILES` or `QUIET_DIRS` changed, and `WHOLE` isn't over.
    /// If not, it's a whole one.
    pub(super) fn quiet(&mut self, data: &Path) -> bool {
        let now = (
            QUIET_FILES.map(|p| file_stamp(&data.join(p))),
            QUIET_DIRS.map(|p| time(&data.join(p))),
        );
        let quiet =
            !self.moved && (self.whole).is_some_and(|(at, was)| at.elapsed() < WHOLE && was == now);
        if !quiet {
            (self.moved, self.whole) = (false, Some((Instant::now(), now)));
        }
        quiet
    }

    /// `core::sessions`, those with an entry taken as they were: their own look sees them go.
    pub(super) fn ids(
        &mut self,
        data: &Path,
        full: bool,
        entries: &BTreeMap<String, super::Entry>,
    ) -> Vec<String> {
        let dir = data.join("sessions");
        // Read before the names, so one made meanwhile shows in the next pass.
        let at = time(&dir);
        if full || at.is_none() || at != self.at {
            let found = fs::read_dir(&dir).into_iter().flatten().flatten();
            self.names = (found.filter_map(|e| e.file_name().into_string().ok())).collect();
            self.names.sort();
            self.at = at;
        }
        (self.names.iter())
            .filter(|id| entries.contains_key(*id) || listed(&dir.join(id)))
            .cloned()
            .collect()
    }
}

/// Whether a folder is a listed session's, as `core::sessions` says.
pub(super) fn listed(dir: &Path) -> bool {
    let warm = [core::WARM, core::CLAIMED, core::SWEPT];
    dir.join("session.json").exists() && !warm.iter().any(|f| dir.join(f).exists())
}

/// Ends a dead host's groups the watchdog didn't stop, checked by start time [D60].
pub(super) fn sweep(since: &mut Option<u64>, f: &Fold, live: &Live, dir: &Path) {
    if live.owner != Owner::Dead || live.orphans == 0 {
        *since = None;
        return;
    }
    let now = brigadier_frames::log::now_ms();
    // Holding the session's lock keeps a host from starting and adopting them mid-sweep.
    if now - *since.get_or_insert(now) >= super::SWEEP_AFTER_MS
        && let Ok(Some(_lock)) = brigadier_frames::take_lock(&dir.join("owner.lock"))
    {
        core::sweep(f, dir);
        *since = None;
    }
}

/// Marks published by creating or renaming entries in the session folder.
#[derive(Default)]
pub(super) struct Marks {
    /// The folder's modification time (ms) these were read at.
    pub(super) at: u64,
    /// Full-precision stamp (folder, PR files, and claims) these were read at.
    pub(super) stamp: Stamp,
    pub(super) title: Option<String>,
    pub(super) pinned: Option<u64>,
    /// Where a drag put it, and when (ms): its list's key until a later send.
    pub(super) placed: Option<(u64, u64)>,
    /// Its labels' names (`labels`), in the order given [D3101, D3103].
    pub(super) labels: Value,
    pub(super) seen: u64,
    /// Till when the user put it out of the Inbox's way (ms) [snooze].
    pub(super) snoozed: Option<u64>,
    /// When it was archived, and an archive, restore or delete under way or left unfinished [D180].
    pub(super) archived: Option<u64>,
    pub(super) lifecycle: Value,
    /// Why its archive's second half failed or left workers, for its toast [D32].
    pub(super) archive_failed: Value,
    /// The follow-up queue (`queue.json`), null when empty.
    pub(super) queue: Value,
    /// Its PRs as the last reads kept them (`prs.json`, its claims' too), and the sidebar chip they make [D1018].
    pub(super) prs: Value,
    pub(super) pr: Value,
    /// Whether and for what it's woken by them (`pr-watch.json`), null till asked for [D1027].
    pub(super) pr_watch: Value,
    pub(super) overnight: core::overnight::Overnight,
}

impl Marks {
    pub(super) fn read(dir: &Path, stamp: Stamp) -> Marks {
        let text = |name: &str| fs::read_to_string(dir.join(name)).ok();
        let ms = |name: &str| text(name).and_then(|s| s.trim().parse().ok());
        let (archived, lifecycle) = core::session::lifecycle(dir);
        // An archive begun shows from its start, while the daemon finishes it [D32].
        let begun = (lifecycle["op"] == "archive").then(|| lifecycle["at"].as_u64());
        let archived = archived.or(begun.flatten());
        let prs = core::host::listed(dir);
        Marks {
            at: stamp.touched(),
            stamp,
            title: text("title").filter(|t| !t.is_empty()),
            pinned: ms("pinned"),
            placed: text("placed").and_then(|t| {
                let (key, at) = t.trim().split_once(' ')?;
                Some((key.parse().ok()?, at.parse().ok()?))
            }),
            labels: text("labels")
                .and_then(|t| serde_json::from_str(&t).ok())
                .unwrap_or_else(|| json!([])),
            seen: ms("seen").unwrap_or(0),
            snoozed: ms("snoozed"),
            archived,
            lifecycle,
            archive_failed: text(core::session::FAILED)
                .and_then(|t| serde_json::from_str(&t).ok())
                .unwrap_or_default(),
            queue: crate::workers::held(dir, crate::queue::row(dir)),
            pr: core::host::chip(dir, &prs),
            prs,
            pr_watch: text("pr-watch.json")
                .and_then(|t| serde_json::from_str(&t).ok())
                .unwrap_or_default(),
            overnight: core::overnight::load(dir),
        }
    }
}

/// When a session's mark files last changed (ms), or 0. Uses the same mark-only stamp as
/// `row.touched`, ignoring `draft` and other non-mark files in the folder.
pub fn touched(dir: &Path) -> u64 {
    Stamp::of(dir, None).touched()
}

/// When a single path last changed (ms), or 0.
pub fn mtime(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64)
}

/// Bumps the session's mark timestamp after removing a mark file so `touched` still advances.
pub fn touch_marks(dir: &Path) -> io::Result<()> {
    core::write_atomic(&dir.join("marks"), &[])
}

/// Removes a mark file from `dir`, bumping `marks` only when the file was actually present.
pub fn clear_mark(dir: &Path, name: &str) -> io::Result<()> {
    match fs::remove_file(dir.join(name)) {
        Ok(()) => touch_marks(dir),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

/// Whether `<session>/refreshing` belongs to a live process (removing any stale file left by a crash).
pub(super) fn refreshing_alive(dir: &Path, all: &[brigadier_frames::procs::Proc]) -> bool {
    let path = dir.join("refreshing");
    let Ok(meta) = fs::metadata(&path) else {
        return false;
    };
    let age = meta
        .modified()
        .ok()
        .and_then(|t| t.elapsed().ok())
        .unwrap_or_default();
    if age > Duration::from_secs(120) {
        let _ = fs::remove_file(&path);
        return false;
    }
    let body = fs::read_to_string(&path).unwrap_or_default();
    let mut parts = body.split_whitespace();
    let pid = parts.next().and_then(|s| s.parse::<i32>().ok());
    let start_us = parts
        .next()
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    let alive = match (pid, start_us) {
        (Some(p), s) if p > 0 && s > 0 => brigadier_frames::procs::same_in(all, p, s).is_some(),
        (Some(p), 0) if p > 0 => all.iter().any(|pr| pr.pid == p && !pr.zombie),
        _ => age < Duration::from_secs(2),
    };
    if !alive {
        let _ = fs::remove_file(&path);
    }
    alive
}

/// Whether the row is currently optimizing/refreshing its context, and whether a live helper
/// `<session>/refreshing` marker is active (used to keep the row awake until it clears).
pub(super) fn optimizing(
    f: &Fold,
    dir: &Path,
    all: &[brigadier_frames::procs::Proc],
    compacting: bool,
) -> (bool, bool) {
    let cut = f.cut.as_deref().filter(|_| !f.switched);
    let last = f.last.as_ref().filter(|_| f.turn.is_none());
    let going = last.is_some_and(|l| f.go_on.as_deref() == l["id"].as_str());
    let refreshing = refreshing_alive(dir, all);
    let opt = going
        || refreshing
        || compacting
        || f.turn.as_ref().is_some_and(|t| {
            cut == Some(&t.id)
                || (!t.began
                    && t.switch["silent"] != true
                    && matches!(t.switch["why"].as_str(), Some("rebirth" | "cut")))
        });
    (opt, refreshing)
}
