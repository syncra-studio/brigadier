//! Keeps Brigadier's threads out of the recent list of the vendor's desktop app, which takes every
//! app-server thread for the user's own: Codex's own archive hides one once its chat's process
//! ended, and its unarchive brings it back before the chat goes on or is forked (Codex refuses both
//! on an archived thread).

use super::{Codex, models};
use crate::adapters::{Adapter, cli_home, setup};
use crate::{Run, Spec, account};
use brigadier_frames::{canonical, log::now_ms, take_lock};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::{self, sleep};
use std::time::{Duration, Instant};

/// A file per thread a chat opened, locked while its helper lives: the kernel frees it however that
/// one ends, and the file tells a later start what a crash left. A byte in it: made with memory on.
const OPEN: &str = "agents/codex-open";
/// A thread free at two passes is archived: a restart opens it again sooner.
const PASS: Duration = Duration::from_secs(60);
/// The first sweep's wait, past the start's own work, and the time between two.
const FIRST: Duration = Duration::from_secs(600);
const AGAIN: Duration = Duration::from_secs(24 * 60 * 60);
/// How long a thread must lie unchanged for the sweep, in seconds.
const DAY: u64 = 24 * 60 * 60;
/// The rest after each thread the sweep archives, so the computer stays smooth.
const REST: Duration = Duration::from_millis(100);

/// Archives what its chats closed, and daily what other copies and crashes left. A test copy does
/// only its own: the user's history isn't its to go over.
pub(super) fn start(data: PathBuf, stop: &'static AtomicBool) {
    thread::spawn(move || {
        let mut due = Instant::now() + FIRST;
        let mut free = HashSet::new();
        loop {
            sleep(PASS);
            if stop.load(Ordering::Relaxed) {
                return;
            }
            free = closed(&data, &free);
            if Instant::now() >= due && data == crate::default_data_dir() {
                sweep(&data, stop);
                due = Instant::now() + AGAIN;
            }
        }
    });
}

/// Archives the threads free now and at the last pass (`seen`); returns those free since. One Codex
/// wouldn't archive waits for the sweep.
fn closed(data: &Path, seen: &HashSet<String>) -> HashSet<String> {
    let mut free = HashSet::new();
    let files = std::fs::read_dir(data.join(OPEN));
    for path in files.into_iter().flatten().flatten().map(|e| e.path()) {
        let Some(id) = path.file_name().map(|n| n.to_string_lossy().into_owned()) else {
            continue;
        };
        if !seen.contains(&id) {
            if matches!(take_lock(&path), Ok(Some(_))) {
                free.insert(id);
            }
            continue;
        }
        locked(&path, || {
            // Codex makes its memories of unarchived threads only: the sweep takes it after that.
            if !path.metadata().is_ok_and(|m| m.len() > 0)
                && let Err(e) = ask("thread/archive", &id)
                && !hidden(&e)
            {
                eprintln!("Codex kept thread {id} in its list: {e}");
            }
        });
    }
    free
}

/// Runs `work` while no helper can open the thread of `path`, unless one has it; its file goes.
fn locked(path: &Path, work: impl FnOnce()) {
    if let Ok(Some(_lock)) = take_lock(path) {
        work();
        let _ = std::fs::remove_file(path);
    }
}

/// Archives Brigadier's old threads in every home. Codex itself refuses one a process has open.
fn sweep(data: &Path, stop: &AtomicBool) {
    let Some(exe) = Codex.exe() else { return };
    if std::fs::create_dir_all(data.join(OPEN)).is_err() {
        return;
    }
    for run in homes() {
        if !cli_home(&run, ".codex", "").is_dir() {
            continue;
        }
        let old = match old(&run, &exe) {
            Ok(old) => old,
            Err(e) => {
                eprintln!("Codex's old threads stay in its list: {e}");
                continue;
            }
        };
        let (mut done, mut silent) = (0, false);
        for id in &old {
            if stop.load(Ordering::Relaxed) {
                return;
            }
            if silent {
                break;
            }
            locked(&data.join(OPEN).join(id), || {
                let put = request(&run, &exe, "thread/archive", json!({"threadId": id}));
                done += usize::from(put.is_ok());
                // No answer at all, by `request` and its server: the next sweep goes on.
                silent = put.is_err_and(|e| e.starts_with("Codex"));
            });
            sleep(REST);
        }
        if !old.is_empty() {
            eprintln!("Codex archived {done} of {} old threads", old.len());
        }
    }
}

/// The listed threads of Brigadier's in `run`'s home unchanged for a day; one Codex may still make
/// memories of, for as long as it does that.
fn old(run: &Run, exe: &Path) -> Result<Vec<String>, String> {
    let now = now_ms() / 1000;
    let config = std::fs::read_to_string(cli_home(run, ".codex", "config.toml"));
    let config: toml_edit::DocumentMut = config.unwrap_or_default().parse().unwrap_or_default();
    let days = (config
        .get("memories")
        .and_then(|m| m.get("max_rollout_age_days")))
    .and_then(|d| d.as_integer())
    .and_then(|d| u64::try_from(d).ok());
    // Its own default (codex-rs `DEFAULT_MEMORIES_MAX_ROLLOUT_AGE_DAYS`).
    let remembers = days.unwrap_or(10).saturating_mul(DAY);
    let (mut found, mut cursor) = (vec![], Value::Null);
    loop {
        let params = json!({"cursor": cursor, "limit": 100, "archived": false, "modelProviders": [], "useStateDbOnly": true});
        let page = request(run, exe, "thread/list", params)?;
        for t in page["data"].as_array().into_iter().flatten() {
            let (Some(id), Some(at)) = (t["id"].as_str(), t["updatedAt"].as_u64()) else {
                continue;
            };
            let age = now.saturating_sub(at);
            if t["originator"] != models::CLIENT || age < DAY || crate::check_id(id).is_err() {
                continue;
            }
            let mode = |path| setup::first_field(Path::new(path), &["payload", "memory_mode"]);
            if age > remembers || t["path"].as_str().and_then(mode).as_deref() == Some("disabled") {
                found.push(id.to_string());
            }
        }
        cursor = page["nextCursor"].clone();
        if cursor.is_null() {
            return Ok(found);
        }
    }
}

/// Marks `thread` as open for as long as this process lives, waiting out an archive of it under way;
/// a test copy's in the installed app's folder too, whose sweep goes over every copy's threads.
/// A chat never fails on it: unmarked, its thread waits for the sweep.
pub(super) fn hold(thread: &str, memory: bool) {
    if crate::check_id(thread).is_err() {
        return;
    }
    let copies = [crate::data_dir(), crate::default_data_dir()];
    let copies: BTreeSet<_> = copies.iter().filter_map(|d| canonical(d).ok()).collect();
    for dir in copies.iter().map(|d| d.join(OPEN)) {
        let path = dir.join(thread);
        if std::fs::create_dir_all(&dir).is_err() {
            continue;
        }
        for _ in 0..100 {
            match take_lock(&path) {
                // One archived meanwhile took its file along; the next try makes it anew.
                Ok(Some(lock)) if path.exists() => {
                    let _ = lock.set_len(memory.into());
                    std::mem::forget(lock);
                    break;
                }
                Ok(_) => sleep(Duration::from_millis(100)),
                Err(_) => break,
            }
        }
    }
}

/// Leaves `thread`, which a fork made or brought back, to be archived unless a chat opens it.
pub(super) fn leave(thread: &str, memory: bool) {
    let dir = crate::data_dir().join(OPEN);
    if crate::check_id(thread).is_ok()
        && std::fs::create_dir_all(&dir).is_ok()
        && let Ok(Some(lock)) = take_lock(&dir.join(thread))
    {
        let _ = lock.set_len(memory.into());
    }
}

/// Whether Codex refused a thread for being archived: an added account's own database, which still
/// has the place it was in, says there's no rollout.
pub(super) fn hidden(error: &str) -> bool {
    error.contains("is archived") || error.starts_with("no rollout found")
}

/// Brings an archived thread back to where it was.
pub(super) fn restore(thread: &str) -> Result<(), String> {
    ask("thread/unarchive", thread)
}

/// Asks each home till one has `thread`. An added account has its threads in the main setup's
/// folders but a database of its own, so they always move through the main one's.
fn ask(method: &str, thread: &str) -> Result<(), String> {
    let exe = Codex.exe().ok_or("Codex is not installed")?;
    let mut last = Ok(());
    for run in homes() {
        last = request(&run, &exe, method, json!({"threadId": thread})).map(drop);
        if last.is_ok() {
            break;
        }
    }
    last
}

fn request(run: &Run, exe: &Path, method: &str, params: Value) -> Result<Value, String> {
    models::pooled(run, exe, &crate::data_dir(), method, params)
        .unwrap_or_else(|| Err("Codex's server didn't start".into()))
}

/// The computer's own login and each linked profile.
fn homes() -> Vec<Run> {
    let linked = account::linked_homes(&crate::data_dir(), Codex.name());
    let linked = linked.into_iter().map(|h| Some(("CODEX_HOME".into(), h)));
    (std::iter::once(None).chain(linked))
        .map(|account| {
            let mut run = Run::own_login(&Spec::default());
            run.account = account;
            run
        })
        .collect()
}
