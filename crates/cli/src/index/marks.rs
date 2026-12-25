//! A session's small files, as its row shows them.

use brigadier_core as core;
use serde_json::{Value, json};
use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

type FileStamp = Option<(SystemTime, u64)>;

/// Full-precision modification stamp for `Marks`: the session folder, its PR files, and every
/// claimed repository's `prs.json`.
#[derive(Default, Clone, PartialEq, Eq)]
pub(super) struct Stamp {
    pub(super) dir: Option<SystemTime>,
    prs: FileStamp,
    pr_seen: FileStamp,
    claims: Vec<(String, FileStamp)>,
}

fn file_stamp(path: &Path) -> FileStamp {
    let meta = fs::metadata(path).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

impl Stamp {
    pub(super) fn of(dir: &Path) -> Stamp {
        let claims = match fs::metadata(dir.join("repos")).is_ok_and(|m| m.is_dir()) {
            true => core::folder::claims(dir)
                .into_iter()
                .map(|(name, rec)| (name, file_stamp(&rec.join("prs.json"))))
                .collect(),
            false => Vec::new(),
        };
        Stamp {
            dir: fs::metadata(dir).and_then(|m| m.modified()).ok(),
            prs: file_stamp(&dir.join("prs.json")),
            pr_seen: file_stamp(&dir.join("pr-seen")),
            claims,
        }
    }

    pub(super) fn fast_same(&self, dir: &Path, rest_len: u64) -> bool {
        let dir_mtime = fs::metadata(dir).and_then(|m| m.modified()).ok();
        let log_len = fs::metadata(dir.join("log")).map(|m| m.len()).unwrap_or(0);
        dir_mtime == self.dir && log_len == rest_len
    }

    pub(super) fn touched(&self) -> u64 {
        self.dir
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis() as u64)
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

/// When a folder last changed (ms), or 0.
pub fn touched(dir: &Path) -> u64 {
    fs::metadata(dir)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64)
}
