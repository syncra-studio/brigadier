//! Each turn's and each night's record of the folder at its edges, kept in the session's store
//! (`rewind.git/turns`, `rewind.git/nights`) [D35].

use super::GRACE_MS;
use super::snap::{Record, STRIP_GIT_ENV, Shot, Store};
use crate::fold::Fold;
use crate::{Spec, check_id, write_atomic};
use std::fs::{self, OpenOptions};
use std::io;
use std::path::PathBuf;
use std::process::Stdio;

/// Past this many packs a capture has the store's rolled together: each lookup goes through every
/// one, and 40 made a 30k-file capture 31 s, not 8, on Windows (proposed).
const PACKS: usize = 4;

/// The start of `cid`, the turn a switch carries on with, as a send's `before` takes one: a rewind
/// across a turn with no record can't put its files back. Under the switch's fence, with the log
/// as `f` read it, no turn of `cid` has begun, so one a refused try left is taken anew.
pub fn switched(spec: &Spec, f: &Fold, cid: &str) {
    if !f.turn.is_none() {
        return;
    }
    for store in super::edges(spec) {
        if let Ok(before) = store.capture() {
            let _ = store.save(
                cid,
                &Record {
                    before,
                    ..Record::default()
                },
            );
        }
    }
}

/// Each store's packs rolled together once there are many, in the background: for the daemon's
/// pass after a turn ends, the one process that outlives the repack it starts.
pub fn tidy(spec: &Spec) {
    for store in Store::of(spec)
        .into_iter()
        .chain(super::repos::stores(spec))
    {
        store.tidy();
    }
}

impl Store {
    fn record(&self, cid: &str) -> io::Result<PathBuf> {
        check_id(cid)?;
        Ok(self.git.join("turns").join(format!("{cid}.json")))
    }

    pub fn load(&self, cid: &str) -> Option<Record> {
        serde_json::from_slice(&fs::read(self.record(cid).ok()?).ok()?).ok()
    }

    pub fn save(&self, cid: &str, record: &Record) -> io::Result<()> {
        let path = self.record(cid)?;
        fs::create_dir_all(self.git.join("turns"))?;
        write_atomic(&path, &serde_json::to_vec(record)?)
    }

    /// Takes the folder as the last turn ended, if `at` is in time, returning the captured shot so
    /// an immediately following turn start can reuse it without capturing twice.
    pub(super) fn ended(&self, f: &Fold, at: u64) -> Option<Shot> {
        let last = f.last.as_ref().filter(|_| f.turn.is_none())?;
        let (Some(id), Some(ts)) = (last["id"].as_str(), last["ts"].as_u64()) else {
            return None;
        };
        let (owner, mut record) = match self.load(id) {
            Some(r) => (id, r),
            None => self.carried(f, id)?,
        };
        if record.end.is_none()
            && at.saturating_sub(ts) <= GRACE_MS
            && let Ok(end) = self.capture()
        {
            record.end = Some(end.clone());
            let _ = self.save(owner, &record);
            return Some(end);
        }
        None
    }

    /// The record a steer mid-turn carried on: the turn it interrupted holds the snapshot, and
    /// its end is this one's. Never past a fork, another generation or a whole turn with none.
    fn carried<'a>(&self, f: &'a Fold, id: &str) -> Option<(&'a str, Record)> {
        let tail = f.boundaries.last().filter(|b| b.cid == id && !b.whole)?;
        for b in f.boundaries.iter().rev().skip(1) {
            if b.generation != tail.generation || b.origin == "fork" {
                break;
            }
            if let Some(r) = self.load(&b.cid) {
                return Some((b.cid.as_str(), r));
            }
            if b.whole {
                break;
            }
        }
        None
    }

    /// Every turn's record, oldest first by its first capture; those with no time first.
    pub fn records(&self) -> Vec<Record> {
        let turns = fs::read_dir(self.git.join("turns"))
            .into_iter()
            .flatten()
            .flatten();
        let mut all: Vec<Record> = turns
            .filter_map(|e| serde_json::from_slice(&fs::read(e.path()).ok()?).ok())
            .collect();
        all.sort_by_key(|r| r.before.at);
        all
    }

    /// The records of the turns that began between these two moments (ms), oldest first.
    pub(super) fn turns_in(&self, since: u64, at: u64) -> Vec<Record> {
        let mut all = self.records();
        all.retain(|r| r.before.at.is_some_and(|b| since <= b && b <= at));
        all
    }

    fn night_at(&self, since: u64) -> PathBuf {
        self.git.join("nights").join(format!("{since}.json"))
    }

    /// The folder at the two edges of the night that began at `since` (ms).
    pub fn night(&self, since: u64) -> Option<Record> {
        serde_json::from_slice(&fs::read(self.night_at(since)).ok()?).ok()
    }

    pub(super) fn save_night(&self, since: u64, record: &Record) -> io::Result<()> {
        fs::create_dir_all(self.git.join("nights"))?;
        write_atomic(&self.night_at(since), &serde_json::to_vec(record)?)
    }

    /// Rolls the packs and loose objects into a few, each at least twice the next, in the
    /// background: no capture waits on it. Only runs in daemon mode, taking exclusive `rewind.lock`
    /// so `repack -d` never unlinks packs while readers hold a shared lock.
    pub(super) fn tidy(&self) {
        if !crate::os::is_daemon_mode() {
            return;
        }
        let packs = fs::read_dir(self.git.join("objects/pack"))
            .into_iter()
            .flatten();
        let pack = |e: &fs::DirEntry| e.path().extension().is_some_and(|x| x == "pack");
        if packs.flatten().filter(pack).count() <= PACKS {
            return;
        }
        let open = |name| {
            OpenOptions::new()
                .create(true)
                .truncate(false)
                .write(true)
                .open(self.dir.join(name))
        };
        let Some(one) = open("repack.lock").ok().filter(|f| f.try_lock().is_ok()) else {
            return;
        };
        let (git_dir, dir) = (self.git.clone(), self.dir.clone());
        std::thread::spawn(move || {
            let _one = one;
            let Ok(rw) = OpenOptions::new()
                .create(true)
                .truncate(false)
                .write(true)
                .open(dir.join("rewind.lock"))
            else {
                return;
            };
            if rw.try_lock().is_err() {
                return;
            }
            let args = [
                "-c",
                "core.bigFileThreshold=1",
                "repack",
                "--geometric=2",
                "-d",
                "-q",
            ];
            let mut cmd = brigadier_frames::spawn::git();
            for key in ["GIT_WORK_TREE", "GIT_INDEX_FILE"]
                .into_iter()
                .chain(STRIP_GIT_ENV)
            {
                cmd.env_remove(key);
            }
            cmd.args(args)
                .env("GIT_DIR", &git_dir)
                .env("GIT_TERMINAL_PROMPT", "0")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            if let Ok(mut child) = cmd.spawn() {
                let _ = child.wait();
            }
            drop(rw);
        });
    }
}
