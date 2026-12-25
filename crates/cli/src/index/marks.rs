//! A session's small files, as its row shows them.

use brigadier_core as core;
use serde_json::{Value, json};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};
use std::{fs, io};

type FileStamp = Option<(SystemTime, u64)>;

/// Files in the session folder whose change updates `Marks`, `row.touched`, or wakes a session at
/// rest. Writing `draft` or `focus.json` bumps the folder's mtime without changing any of these.
const MARK_FILES: [&str; 20] = [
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
];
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

impl Stamp {
    pub(super) fn of(dir: &Path, prev: Option<&super::Entry>) -> Stamp {
        let dir_at = fs::metadata(dir).and_then(|m| m.modified()).ok();
        let files = match prev.and_then(|e| e.rest.as_ref()).map(|r| &r.1) {
            Some(p) if p.dir == dir_at => {
                let mut f = p.files;
                f[PRS_INDEX] = file_stamp(&dir.join(MARK_FILES[PRS_INDEX]));
                f[PR_SEEN_INDEX] = file_stamp(&dir.join(MARK_FILES[PR_SEEN_INDEX]));
                f
            }
            _ => std::array::from_fn(|i| file_stamp(&dir.join(MARK_FILES[i]))),
        };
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
            peers_out: fs::metadata(dir.join("peers/out"))
                .and_then(|m| m.modified())
                .ok(),
            claims,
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
    let at = |p: &str| fs::metadata(dir.join(p)).and_then(|m| m.modified()).ok();
    (len, Stamp::of(dir, prev), at("peers/in"), at("results"))
}

/// Whether `e.rest` matches `key`, syncing its cached folder mtime when only ignored files changed.
pub(super) fn same_rest(e: &mut super::Entry, key: &super::Key) -> bool {
    let Some(rest) = e.rest.as_mut().filter(|r| **r == *key) else {
        return false;
    };
    rest.1.dir = key.1.dir;
    true
}

/// Whether archived session `e`, at rest, hasn't moved since its row was worked out, by four reads
/// in place of them all: asked between full passes, which alone see a claimed repository's PRs.
pub(super) fn still(e: &super::Entry, dir: &Path) -> bool {
    let time = |p: &str| fs::metadata(dir.join(p)).and_then(|m| m.modified()).ok();
    let Some((len, stamp, peers, results)) = e.rest.as_ref().filter(|_| e.archived_settled) else {
        return false;
    };
    time("") == stamp.dir
        && fs::metadata(dir.join("log")).map_or(0, |m| m.len()) == *len
        && time("peers/in") == *peers
        && time("results") == *results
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
