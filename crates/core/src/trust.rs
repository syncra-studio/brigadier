//! The CLIs' own folder trust [D166, D182]. An adapter whose CLI keeps one describes it
//! (`Accounts::trust`); this module writes Brigadier's answer there, keyed on the project's main
//! checkout so one entry covers every worktree, and puts the earlier state back on remove [D35].
//! Each entry is recorded in `trust.json` before the file is touched. Proposed: the descriptor,
//! the record and lock layout, and five tries per edit.
//!
//! Lock order: `trust.lock`, then the CLI's own lock for its file; `projects.lock` is never held
//! across them, so a slow CLI lock doesn't stall pins and starts. Remove marks its project removing
//! before `restore`, and `sync` reads the list under `trust.lock`, so neither writes past the other. A CLI
//! that takes no lock can still write between the last re-read and the rename; that
//! window is a known limit, accepted (D253).

use crate::adapters::{self, Adapter};
use crate::projects::{self, Project};
use crate::{Spec, data_of};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

mod doc;
mod file;
mod lock;
use file::{edit, read};
#[cfg(windows)]
pub(crate) mod linked;

/// How a CLI keeps folder trust: `<table>.<root>.<key>` in its settings file.
#[derive(Clone, Copy)]
pub struct Trust {
    /// The file under HOME for the computer's own login, and under an extra account's home.
    pub default: &'static str,
    pub file: &'static str,
    pub toml: bool,
    pub table: &'static str,
    pub key: &'static str,
    /// The value, as JSON text, for a trusted folder, and for an untrusted or unanswered one:
    /// None writes nothing there and puts back what Brigadier wrote before.
    pub trusted: &'static str,
    pub untrusted: Option<&'static str>,
    /// The lock its CLI takes for the file, added to the file's name; None: it takes none.
    pub lock: Option<&'static str>,
}

/// One value Brigadier wrote into another tool's file [D35].
#[derive(Serialize, Deserialize, Clone, Default, PartialEq)]
#[serde(default)]
struct Entry {
    /// Its CLI's name, for the words of an error.
    agent: String,
    file: PathBuf,
    key: Vec<String>,
    toml: bool,
    lock: Option<String>,
    /// What the key held before Brigadier's first write; None: it wasn't there.
    before: Option<Value>,
    /// Brigadier's value in the file now, and one recorded before a write that may not have
    /// landed: the file holding either is still Brigadier's.
    applied: Option<Value>,
    pending: Option<Value>,
    /// How many of the key's tables Brigadier made, innermost first, and whether it made the file
    /// and its folder.
    made: usize,
    made_file: bool,
    made_dir: bool,
}

type Records = BTreeMap<String, Vec<Entry>>;

fn err<T>(m: String) -> io::Result<T> {
    Err(io::Error::other(m))
}

fn load(data: &Path) -> io::Result<Records> {
    match fs::read(data.join("trust.json")) {
        Ok(b) => {
            let mut records: Records = serde_json::from_slice(&b)?;
            // Files an older build's canonicalize left `\\?\` on (port.md): the keys stay, as written.
            for e in records.values_mut().flatten() {
                if let Some(f) = e.file.to_str() {
                    e.file = brigadier_frames::plain(f).into();
                }
            }
            Ok(records)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Records::new()),
        Err(e) => Err(e),
    }
}

fn save(data: &Path, records: &Records) -> io::Result<()> {
    crate::write_atomic(
        &data.join("trust.json"),
        &serde_json::to_vec_pretty(records)?,
    )
}

/// Runs `f` on the current projects under `trust.lock`.
fn locked<T>(data: &Path, f: impl FnOnce(&[Project]) -> T) -> io::Result<T> {
    // Read once before the lock: a first read may migrate, which takes `projects.lock` itself.
    projects::list(data)?;
    let _trust = projects::lock(data, "trust.lock")?;
    Ok(f(&projects::list(data)?))
}

/// The file a config path names: where a symlink points, made or not (the CLIs write through it).
fn real(p: &Path) -> PathBuf {
    if let Ok(r) = brigadier_frames::canonical(p) {
        return r;
    }
    let dir = p.parent().unwrap_or(Path::new("/"));
    let dir = brigadier_frames::canonical(dir).unwrap_or_else(|_| dir.to_path_buf());
    match fs::read_link(p) {
        Ok(to) => dir.join(to),
        Err(_) => dir.join(p.file_name().unwrap_or_default()),
    }
}

/// The config files of each CLI that keeps trust: the computer's login (when the CLI is set up)
/// and each extra account's home that has one; or only `only`'s CLI in its run's home, new or not.
fn files(
    data: &Path,
    only: Option<(&dyn Adapter, Option<&Path>)>,
) -> Vec<(String, Trust, PathBuf)> {
    let mut out: Vec<(String, Trust, PathBuf)> = vec![];
    for a in adapters::all() {
        if only.is_some_and(|(o, _)| o.name() != a.name()) {
            continue;
        }
        let Some((home, trust)) = a.accounts().and_then(|x| Some((x.home, x.trust?))) else {
            continue;
        };
        let mut paths = vec![];
        let mine = adapters::own_file(home, trust.default, trust.file);
        match only {
            Some((_, Some(h))) => paths.push(h.join(trust.file)),
            // A run is about to make this home if it's new, and may trust the folder itself [D182].
            Some((_, None)) => paths.push(mine),
            None if adapters::own_home(home).is_dir() => paths.push(mine),
            None => {}
        }
        if only.is_none() {
            let accounts = fs::read_dir(data.join("accounts")).into_iter().flatten();
            paths.extend(
                accounts
                    .flatten()
                    .map(|d| d.path())
                    .chain(crate::account::linked_homes(data, a.name()))
                    .map(|home| home.join(trust.file))
                    .filter(|p| p.symlink_metadata().is_ok()),
            );
        }
        let mut seen: Vec<PathBuf> = out.iter().map(|(_, _, f)| f.clone()).collect();
        for p in paths.iter().map(|p| real(p)) {
            if !seen.contains(&p) {
                seen.push(p.clone());
                out.push((a.label().into(), trust, p));
            }
        }
    }
    out
}

/// How long an edit waits for a CLI's own lock on its file while its holder keeps it fresh: the
/// CLIs hold it for one save, milliseconds; a stale one is taken over at once (`lock.rs`).
const LOCK_WAIT: Duration = Duration::from_secs(2);

/// Makes each of project `id`'s CLI trust entries hold its answer, in every config file, or in
/// `only`'s for its run's home (None: the computer's login), and puts back the entries of a
/// folder it no longer has. Returns what couldn't be written, as `{agent, error}`. A project
/// that's gone or being removed gets nothing.
pub fn sync(data: &Path, id: &str, only: Option<(&dyn Adapter, Option<&Path>)>) -> Vec<Value> {
    synced(data, id, only, LOCK_WAIT)
}

/// `sync` in every config file, never waiting for a CLI's own lock, which it may hold for long: a
/// held file is tried again `RETRIES` times `RETRY` apart, holding no lock between, then before
/// each turn (`ensure`); one that fails otherwise isn't. Adding a project calls it, so the add
/// answers at once [D30, D85].
pub fn sync_now(data: &Path, id: &str) -> Vec<Value> {
    let failed = synced(data, id, None, Duration::ZERO);
    let busy = |failed: &[Value]| failed.iter().any(|f| f["busy"] == true);
    if busy(&failed) {
        let (data, id) = (data.to_path_buf(), id.to_string());
        crate::wait_at_exit(std::thread::spawn(move || {
            (0..RETRIES).any(|_| {
                std::thread::sleep(RETRY);
                !busy(&synced(&data, &id, None, Duration::ZERO))
            });
        }));
    }
    failed
}

/// Proposed: about the edit's old wait.
const RETRIES: usize = 10;
const RETRY: Duration = Duration::from_millis(500);

/// Puts back what projects removed while their file was busy left recorded, till none is left:
/// `RETRIES` tries `RETRY` apart, then each gap twice the last, up to `SETTLE_GAP`. A process that
/// ends stops after the first tries, leaving the rest to the daemon's next sync or start.
pub fn settle_later(data: &Path) {
    let data = data.to_path_buf();
    crate::wait_at_exit(std::thread::spawn(move || {
        let (mut tries, mut gap) = (0, RETRY);
        loop {
            let left = locked(&data, |list| -> io::Result<bool> {
                let mut records = load(&data)?;
                let old = records.clone();
                settle(&data, list, &mut records);
                if records != old {
                    save(&data, &records)?;
                }
                // A project still being removed has its record moved here once it's gone.
                let gone = |id: &String| !list.iter().any(|p| &p.id == id && !p.removing);
                Ok(records.keys().any(gone))
            });
            // A record still left is tried again, as is a failed try (a lock waited out).
            if matches!(left, Ok(Ok(false))) {
                return;
            }
            tries += 1;
            if tries > RETRIES {
                gap = (gap * 2).min(SETTLE_GAP);
            }
            let start = std::time::Instant::now();
            while start.elapsed() < gap {
                if tries >= RETRIES && crate::ending() {
                    return;
                }
                std::thread::sleep(RETRY);
            }
        }
    }));
}

const SETTLE_GAP: Duration = Duration::from_secs(60);

fn synced(
    data: &Path,
    id: &str,
    only: Option<(&dyn Adapter, Option<&Path>)>,
    wait: Duration,
) -> Vec<Value> {
    let run = || -> io::Result<Vec<Value>> {
        locked(data, |list| {
            let mut records = load(data)?;
            let old = records.clone();
            settle(data, list, &mut records);
            let Some(p) = list.iter().find(|p| p.id == id && !p.removing) else {
                if records != old {
                    save(data, &records)?;
                }
                return Ok(vec![]);
            };
            let mut entries = records.remove(id).unwrap_or_default();
            let mut failed = vec![];
            let mut wanted = vec![];
            for (agent, trust, file) in files(data, only) {
                let key = vec![trust.table.into(), p.folder.clone(), trust.key.into()];
                wanted.push((file.clone(), key.clone()));
                let value = if p.trusted == Some(true) {
                    Some(trust.trusted)
                } else {
                    trust.untrusted
                };
                let at = entries.iter().position(|e| e.file == file && e.key == key);
                let done = match (value, at) {
                    (Some(v), _) => {
                        let v: Value = serde_json::from_str(v)?;
                        if at.is_none() {
                            entries.push(Entry {
                                agent: agent.clone(),
                                file: file.clone(),
                                key,
                                toml: trust.toml,
                                lock: trust.lock.map(String::from),
                                ..Entry::default()
                            });
                        }
                        let i = at.unwrap_or(entries.len() - 1);
                        write(data, id, &mut records, &mut entries, i, v, wait)
                    }
                    (None, Some(i)) => put_back(data, &entries[i], wait).map(|()| {
                        entries.remove(i);
                    }),
                    (None, None) => Ok(()),
                };
                if let Err(e) = done {
                    let busy = e.kind() == io::ErrorKind::WouldBlock;
                    failed.push(json!({"agent": agent, "error": e.to_string(), "busy": busy}));
                }
            }
            // Entries of an earlier folder, in the files this sync covers.
            let files: Vec<&PathBuf> = wanted.iter().map(|(f, _)| f).collect();
            let mut i = 0;
            while i < entries.len() {
                let e = &entries[i];
                if !files.contains(&&e.file) || wanted.iter().any(|w| w.0 == e.file && w.1 == e.key)
                {
                    i += 1;
                    continue;
                }
                match put_back(data, e, wait) {
                    Ok(()) => drop(entries.remove(i)),
                    Err(err) => {
                        let busy = err.kind() == io::ErrorKind::WouldBlock;
                        failed.push(
                            json!({"agent": e.agent, "error": err.to_string(), "busy": busy}),
                        );
                        i += 1;
                    }
                }
            }
            entries.retain(|e| e.applied.is_some() || e.pending.is_some());
            keep(&mut records, id, entries);
            if records != old {
                save(data, &records)?;
            }
            Ok(failed)
        })?
    };
    run().unwrap_or_else(|e| vec![json!({"agent": "", "error": e.to_string()})])
}

fn keep(records: &mut Records, id: &str, entries: Vec<Entry>) {
    if entries.is_empty() {
        records.remove(id);
    } else {
        records.insert(id.into(), entries);
    }
}

/// Before a turn: require the profile's folder and give its CLI the project's trust answer.
/// Refuse an untrusted turn if the answer cannot be written [D182].
pub fn ensure(spec: &Spec, a: &dyn Adapter) -> Result<(), String> {
    crate::account::require_available(spec)?;
    let Some(trust) = a.accounts().and_then(|x| x.trust) else {
        return Ok(());
    };
    let data = data_of(spec);
    let Some(id) = projects::list(&data)
        .ok()
        .and_then(|list| projects::of(spec, &list, &mut projects::Roots::default()))
    else {
        return Ok(());
    };
    let home = spec.account.as_ref().map(|(_, h)| h.as_path());
    let failed = sync(&data, &id, Some((a, home)));
    match failed.first() {
        Some(f)
            if trust.untrusted.is_some()
                && !projects::get(&data, &id).is_ok_and(|p| p.trusted == Some(true)) =>
        {
            let why = f["error"].as_str().unwrap_or_default();
            Err(format!(
                "This folder isn't trusted, and Brigadier couldn't record that in {}'s own settings, so it could trust the folder on its own: {why}",
                a.label()
            ))
        }
        _ => Ok(()),
    }
}

/// Puts back every CLI trust entry of project `id` [D35, D166]: removing it calls this first.
/// A failed one keeps its record. One only busy (`busy`) doesn't hold the remove up: once the
/// project is gone, `settle` puts it back. Err says which failed and why, and keeps the project.
pub fn restore(data: &Path, id: &str) -> io::Result<()> {
    let busy = locked(data, |list| -> io::Result<bool> {
        let mut records = load(data)?;
        settle(data, list, &mut records);
        let mut entries = records.remove(id).unwrap_or_default();
        let mut failed = vec![];
        entries.retain(|e| match put_back(data, e, LOCK_WAIT) {
            Ok(()) => false,
            Err(err) => {
                if err.kind() != io::ErrorKind::WouldBlock {
                    failed.push(format!(
                        "Brigadier couldn't take back the trust it gave this folder in {}'s settings: {err}",
                        e.agent
                    ));
                }
                true
            }
        });
        let busy = !entries.is_empty();
        keep(&mut records, id, entries);
        save(data, &records)?;
        if failed.is_empty() {
            Ok(busy)
        } else {
            err(failed.join("; "))
        }
    })??;
    if busy {
        settle_later(data);
    }
    Ok(())
}

/// Entries of projects removed while their file was busy: each goes back now if its file is
/// free or its lock stale, else stays recorded for the next sync. One whose folder was added
/// again belongs to that project from then on, so its remove puts it back.
fn settle(data: &Path, list: &[Project], records: &mut Records) {
    let gone: Vec<String> = (records.keys())
        .filter(|id| !list.iter().any(|p| &p.id == *id))
        .cloned()
        .collect();
    for id in gone {
        for e in records.remove(&id).unwrap_or_default() {
            if let Some(p) = list.iter().find(|p| e.key.get(1) == Some(&p.folder)) {
                let theirs = records.entry(p.id.clone()).or_default();
                if !theirs.iter().any(|t| t.file == e.file && t.key == e.key) {
                    theirs.push(e);
                }
            } else if put_back(data, &e, Duration::ZERO).is_err() {
                records.entry(id.clone()).or_default().push(e);
            }
        }
    }
}

/// Writes `v` at entry `i`'s key: its pending value is recorded first, its applied value after.
fn write(
    data: &Path,
    id: &str,
    records: &mut Records,
    entries: &mut [Entry],
    i: usize,
    v: Value,
    wait: Duration,
) -> io::Result<()> {
    let e = entries[i].clone();
    let mut recorded = false;
    // Already there, as at every turn start after the first: the CLI's own lock, which it may
    // hold for seconds, isn't waited for. A file mid-write reads as not there.
    let there = read(data, &e.file)
        .ok()
        .flatten()
        .and_then(|t| doc::parse(Some(&t), e.toml).ok());
    let there = there.and_then(|d| doc::get(&d, &e.key).ok().flatten()) == Some(v.clone());
    if !there {
        edit(data, &e, wait, |text, doc| {
            let now = doc::get(doc, &e.key)?;
            if now.as_ref() == Some(&v) {
                return Ok(None);
            }
            let mut new = doc::parse(text, e.toml)?;
            let made = doc::set(&mut new, &e.key, &v)?;
            let entry = &mut entries[i];
            if entry.applied.is_none() && entry.pending.is_none() {
                // The first write: the baseline restore always goes back to.
                entry.before = now;
                entry.made = made;
                entry.made_file = text.is_none();
                entry.made_dir = !e.file.parent().is_some_and(Path::exists);
            }
            entry.pending = Some(v.clone());
            let mut all = records.clone();
            all.insert(id.into(), entries.to_vec());
            save(data, &all)?;
            recorded = true;
            Ok(Some(doc::render(&new, text)))
        })?;
    }
    // The file holds `v` now; while any value there is Brigadier's, this one is too.
    let entry = &mut entries[i];
    if recorded || entry.applied.is_some() || entry.pending.is_some() {
        entry.applied = Some(v);
        entry.pending = None;
    }
    Ok(())
}

/// Puts back what the key held before Brigadier's first write, while the file still holds a
/// value of Brigadier's; a value someone set since is theirs and stays.
fn put_back(data: &Path, e: &Entry, wait: Duration) -> io::Result<()> {
    if e.applied.is_none() && e.pending.is_none() {
        return Ok(());
    }
    let mut gone = false;
    edit(data, e, wait, |text, doc| {
        let Some(text) = text else {
            return Ok(None);
        };
        let now = doc::get(doc, &e.key)?;
        if now.is_none() || (now != e.applied && now != e.pending) {
            return Ok(None);
        }
        let mut new = doc::parse(Some(text), e.toml)?;
        match &e.before {
            Some(v) => doc::set(&mut new, &e.key, v).map(drop)?,
            None => doc::unset(&mut new, &e.key, e.made)?,
        }
        let out = doc::render(&new, Some(text));
        gone = e.made_file && matches!(out.trim(), "" | "{}");
        Ok(Some(out))
    })?;
    if gone {
        fs::remove_file(&e.file)?;
        if e.made_dir {
            let _ = e.file.parent().map(fs::remove_dir);
        }
    }
    Ok(())
}
