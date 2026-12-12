//! A chat's finished workers go with its archive, at any depth, and come back with its restore: each
//! archived as the chat is, marked as gone with it, so no list shows it as a chat archived. One at
//! work then goes when it finishes; what a crash cut short goes on at the daemon's start.

use super::{delete, stop, unarchived};
use crate::workers;
use brigadier_core::{self as core, session, session::Guard};
use brigadier_frames::procs;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;

/// The archived session above worker `wid` that is nearest, and the family's topmost; None for one
/// under none.
pub(super) fn lead(data: &Path, wid: &str) -> Option<(String, String)> {
    let (mut at, mut near, mut top) = (wid.to_string(), None, None);
    while let Some(l) = workers::link(data, &at) {
        at = l.parent;
        if session::lifecycle(&core::session_dir(data, &at))
            .0
            .is_some()
        {
            near.get_or_insert(at.clone());
            top = Some(at.clone());
        }
    }
    near.zip(top)
}

/// The workers below `id` an archive takes: made, in no archive, restore or delete, not at work.
pub(super) fn finished(data: &Path, id: &str, all: &[procs::Proc]) -> Vec<String> {
    (workers::below(data, id).into_iter())
        .filter(|r| r.state != "starting" && unarchived(&core::session_dir(data, &r.wid)))
        .map(|r| r.wid)
        .filter(|w| !workers::at_work(data, w, all))
        .collect()
}

/// Where `id`'s archive keeps the workers whose losses its confirm named, till they are archived:
/// a daemon cut short before them still frees them as asked.
fn named_at(data: &Path, id: &str) -> PathBuf {
    core::session_dir(data, id).join("archive-named.json")
}

/// Records whose losses `id`'s archive confirm named; none given (no confirm), those done now.
pub(super) fn name(data: &Path, id: &str, named: Option<Vec<String>>) -> io::Result<()> {
    let named = named.unwrap_or_else(|| finished(data, id, &procs::all()));
    fs::write(named_at(data, id), serde_json::to_vec(&named)?)
}

/// Archives `id`'s finished workers, then drops what they kept of it. Those that failed, with why.
/// The caller holds `id`'s family lock.
pub(super) fn archive(data: &Path, id: &str, new: bool) -> Vec<String> {
    let mut stayed = vec![];
    let record = named_at(data, id);
    // A torn record names none: each then keeps what it would lose.
    let named: Vec<String> = (fs::read(&record).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let all = procs::all();
    let gone = finished(data, id, &all);
    // Each before the one its folder is based on the branch of.
    for wid in gone.iter().rev() {
        // Its confirm named what it loses; one done since, or later, was never asked about.
        let guard = match named.contains(wid) {
            true => Guard::Named,
            false => Guard::Lossless,
        };
        if let Err(e) = one(data, wid, guard, true) {
            let dir = core::session_dir(data, wid);
            let title =
                core::load(data, wid).map_or(dir.display().to_string(), |s| core::share::title(&s));
            stayed.push(format!("{title}: {e}"));
        }
    }
    // What a guard kept, or a folder based on their branch held: of those archived before, later.
    let below = match new {
        true => vec![],
        false => workers::below(data, id),
    };
    let below = below.into_iter().rev().map(|r| r.wid);
    for at in below.chain([id.to_string()]) {
        if let Ok(spec) = core::load(data, &at)
            && session::lifecycle(&spec.dir).0.is_some()
            && session::left(data, &spec)
            && let Err(e) = session::tidy(&spec)
        {
            eprintln!("brigadierd: archived {at}: {e}");
        }
    }
    let _ = fs::remove_file(&record);
    stayed
}

/// One worker's archive, unless it's at work again; `with` its chat's, so its restore brings it back.
fn one(data: &Path, wid: &str, guard: Guard, with: bool) -> io::Result<()> {
    let spec = core::load(data, wid)?;
    crate::agent::new::settle(data, wid)?;
    crate::rewind::settled(data, &spec)?;
    core::git::recover::settled(data, wid)?;
    match session::archive(&spec, with, guard, || stop_idle(data, wid)) {
        Err(_) if workers::at_work(data, wid, &procs::all()) => Ok(()),
        done => done,
    }
}

/// A worker's stop, unless it's at work: under its lock, so no turn starts after the look.
fn stop_idle(data: &Path, wid: &str) -> io::Result<()> {
    match workers::at_work(data, wid, &procs::all()) {
        true => Err(io::Error::other("it's at work")),
        false => stop(data, wid, "archive"),
    }
}

/// Restores `spec`'s session and the workers that went with it; those that couldn't be, with why.
pub(super) fn restore(data: &Path, spec: &core::Spec) -> io::Result<Vec<String>> {
    let _family = workers::family_lock(data, &spec.id)?;
    session::restore(data, spec)?;
    let mut failed = vec![];
    let mut under = vec![spec.id.clone()];
    while let Some(id) = under.pop() {
        for r in workers::records(data, &id) {
            let dir = core::session_dir(data, &r.wid);
            // One still archiving is called off as its chat is [D32].
            let archived = session::lifecycle(&dir).0.is_some() || session::archiving(&dir);
            // One archived by itself before stays, and what went with that.
            if archived && !session::went_with(&dir) {
                continue;
            }
            if archived
                && let Err(e) = core::load(data, &r.wid).and_then(|s| session::restore(data, &s))
            {
                failed.push(format!("{}: {e}", r.title));
                continue;
            }
            under.push(r.wid);
        }
    }
    Ok(failed)
}

static PASS_TRIED: Mutex<Option<HashMap<String, Value>>> = Mutex::new(None);
static ARCHIVE_TRIED: Mutex<Option<HashSet<(String, u64)>>> = Mutex::new(None);

/// Evicts a deleted session from archive retry tracking maps.
pub fn evict(id: &str) {
    if let Some(m) = PASS_TRIED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_mut()
    {
        m.remove(id);
    }
    if let Some(s) = ARCHIVE_TRIED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_mut()
    {
        s.retain(|(sid, _)| sid != id);
    }
}

/// The daemon's pass: a worker that finished under a chat archived meanwhile goes too. Tried once
/// as its log stands; the daemon's next start tries again.
pub(crate) fn pass(data: &Path, wid: &str, row: &Value) {
    if row["running"] == true || !unarchived(&core::session_dir(data, wid)) {
        return;
    }
    let Some((_, root)) = lead(data, wid) else {
        return;
    };
    let seen = (PASS_TRIED.lock().unwrap())
        .get_or_insert_with(HashMap::new)
        .insert(wid.into(), row["items"].clone());
    if seen.as_ref() == Some(&row["items"]) {
        return;
    }
    let data = data.to_path_buf();
    std::thread::spawn(move || again(&data, &root));
}

/// Free up space's: what its archive, or its chat's, left of `id`.
pub(crate) fn again_of(data: &Path, id: &str) -> io::Result<()> {
    let spec = core::load(data, id)?;
    let Some((_, root)) = lead(data, id) else {
        return session::tidy(&spec);
    };
    let _family = workers::family_lock(data, &root)?;
    if lead(data, id).is_none() {
        return Ok(());
    }
    match session::lifecycle(&spec.dir) {
        (Some(_), _) => session::tidy(&spec),
        (None, Value::Null) => one(data, id, Guard::Lossless, true),
        _ => Ok(()),
    }
}

/// What an archive of `id` before left: its finished workers, and what they kept of it.
fn again(data: &Path, id: &str) {
    let Ok(_family) = workers::family_lock(data, id) else {
        return;
    };
    if session::lifecycle(&core::session_dir(data, id)).0.is_none() {
        return;
    }
    for e in archive(data, id, false) {
        eprintln!("brigadierd: a worker of archived {id}: {e}");
    }
}

/// A reviewer once its review ended: archived as a finished worker is, so its worktree goes by
/// archive's own path, never by hand, and its host stops; its session stays for `brigadier read`.
/// One still at work, or with edits archive would lose, stays. Archived by itself, so its chat's
/// restore never brings its checkout back. A mockup's reviewer's tabs close.
pub(crate) fn reviewed(data: &Path, wid: &str) {
    let Some(l) = workers::link(data, wid).filter(|l| l.review["of"].is_string()) else {
        return;
    };
    let dir = core::session_dir(data, wid);
    if l.last.is_null() || !dir.join("session.json").exists() {
        return;
    }
    let Ok(_family) = workers::family_lock(data, &l.root) else {
        return;
    };
    if unarchived(&dir)
        && !workers::at_work(data, wid, &procs::all())
        && let Err(e) = one(data, wid, Guard::Lossless, false)
    {
        eprintln!("brigadierd: reviewer {wid}'s folder: {e}");
    }
}

/// The daemon's start, off its way: what archives, restores, deletes and Removes cut short, or from
/// before workers went with them, left; and each ended reviewer's worktree a past version left.
pub fn sweep(data: &Path) {
    for id in core::ids(data) {
        reviewed(data, &id);
    }
    // A delete a crash cut short before its host stopped goes on; a family's, with its family.
    for id in core::ids(data) {
        let dir = core::session_dir(data, &id);
        let Some(chosen) =
            session::stopping(&dir, since()).filter(|_| !dir.join(workers::CLOSING).exists())
        else {
            continue;
        };
        match delete(data, &id, &chosen, "delete") {
            Ok(reply) if reply["ok"] == true => {}
            Ok(reply) => eprintln!("brigadierd: delete of {id}: {}", reply["left"]),
            Err(e) => eprintln!("brigadierd: delete of {id}: {e}"),
        }
    }
    // A Remove project cut short goes on, its sessions still marked as no new work's; one whose
    // lock is held is still at work.
    let removing = core::projects::list(data).unwrap_or_default().into_iter();
    for project in removing.filter(|p| p.removing) {
        let Ok(Some(_live)) = super::removal::live(data, &project.id) else {
            continue;
        };
        let done = core::projects::sessions(data, &project.id)
            .and_then(|ids| super::removal::removal(data, &project, &ids));
        match done {
            Ok(reply) if reply["ok"] == true => {}
            Ok(reply) => eprintln!("brigadierd: remove of {}: {}", project.id, reply["left"]),
            Err(e) => eprintln!("brigadierd: remove of {}: {e}", project.id),
        }
    }
    // Begun before a crash in Undo's grace: their night ends and tab groups go as `finish` does.
    let before = |id: &str| {
        let (_, cut) = session::lifecycle(&core::session_dir(data, id));
        cut["op"] == "archive" && cut["at"].as_u64().is_none_or(|at| at < since())
    };
    let begun: Vec<String> = (core::ids(data).into_iter())
        .filter(|id| before(id) && lead(data, id).is_none())
        .collect();
    for id in &begun {
        if let Err(e) = crate::overnight::archived(data, id) {
            eprintln!("brigadierd: overnight of archived {id}: {e}");
        }
    }
    let cut = || {
        session::cut(data, since(), |id| match lead(data, id) {
            Some(_) => stop_idle(data, id),
            None => stop(data, id, "archive"),
        })
    };
    // The git a daemon that died left running ends in a while; what still can't waits for the next start.
    let _ = [2, 4, 8, 16, 32].iter().any(|wait| {
        let done = !cut();
        if !done {
            thread::sleep(Duration::from_secs(*wait));
        }
        done
    });
    for id in begun
        .iter()
        .filter(|id| !unarchived(&core::session_dir(data, id)))
    {
        ungroup(data, id);
    }
    for id in core::ids(data) {
        let dir = core::session_dir(data, &id);
        if session::lifecycle(&dir).0.is_none() {
            continue;
        }
        if lead(data, &id).is_some() {
            // With its family's topmost.
            continue;
        }
        let worker = workers::link(data, &id);
        match worker.filter(|_| session::went_with(&dir)) {
            // Its chat's restore was cut short.
            Some(l) if core::session_dir(data, &l.parent).exists() => {
                if let Ok(spec) = core::load(data, &id)
                    && let Err(e) = restore(data, &spec)
                {
                    eprintln!("brigadierd: restoring worker {id}: {e}");
                }
            }
            _ => again(data, &id),
        }
    }
}

/// When this process started (ms): an archive begun before is the start's sweep's to finish, one
/// begun since `archives`' [D32].
fn since() -> u64 {
    static AT: OnceLock<u64> = OnceLock::new();
    let me = || procs::info(std::process::id() as i32).map(|p| procs::wall_us(p.start_us) / 1000);
    *AT.get_or_init(|| me().unwrap_or(0))
}

/// The daemon's pass: each archive begun since its start has its work kept and folder freed off
/// the loop, one at a time, as its begin left it [D32]. Each is tried once; one that fails tells
/// why on its row and is tried again at the next start, or when it's archived again.
pub fn archives(data: &Path, rows: &BTreeMap<String, Value>) {
    static BUSY: AtomicBool = AtomicBool::new(false);
    let at = |row: &Value| {
        (row["lifecycle"]["op"] == "archive")
            .then(|| row["lifecycle"]["at"].as_u64())
            .flatten()
    };
    let mut tried = ARCHIVE_TRIED.lock().unwrap();
    let tried = tried.get_or_insert_with(HashSet::new);
    let mut due: Vec<(String, u64)> = (rows.iter())
        .filter_map(|(id, row)| {
            at(row)
                .filter(|at| *at >= since())
                .map(|at| (id.clone(), at))
        })
        .filter(|key| !tried.contains(key))
        .collect();
    if due.is_empty() || BUSY.swap(true, Ordering::SeqCst) {
        return;
    }
    // A chat before its workers, as one archive of them all went before [D32].
    due.sort_by_cached_key(|(id, _)| {
        std::iter::successors(Some(id.clone()), |at| {
            workers::link(data, at).map(|l| l.parent)
        })
        .count()
    });
    tried.extend(due.iter().cloned());
    let data = data.to_path_buf();
    thread::spawn(move || {
        // RAII guard ensures a panic never wedges `BUSY` permanently.
        struct Reset;
        impl Drop for Reset {
            fn drop(&mut self) {
                BUSY.store(false, Ordering::SeqCst);
            }
        }
        let _reset = Reset;
        // Group by root family so independent sessions finish in parallel (up to 4 at a time),
        // while keeping parents before their workers within each family.
        let mut by_root: BTreeMap<String, Vec<(String, u64)>> = BTreeMap::new();
        for (id, at) in due {
            let root = workers::place(&data, &id).0;
            by_root.entry(root).or_default().push((id, at));
        }
        let groups: Vec<Vec<(String, u64)>> = by_root.into_values().collect();
        for batch in groups.chunks(4) {
            thread::scope(|s| {
                for group in batch {
                    let data = &data;
                    s.spawn(move || {
                        for (id, at) in group {
                            let left =
                                (at + GRACE_MS).saturating_sub(brigadier_frames::log::now_ms());
                            thread::sleep(Duration::from_millis(left));
                            finish(data, id, *at);
                        }
                    });
                }
            });
        }
        // Sweep terminals once grace has elapsed and archived hosts/workers have stopped.
        crate::tabs::terminal::sweep(&data);
    });
}

/// How long an archive's agent keeps running after the click, for Undo (its toast's 4 s and the
/// trip back) to call it off with nothing stopped or freed.
const GRACE_MS: u64 = 5_000;

/// Finishes an archive still in Undo's grace right away (e.g. a new local checkout session taking
/// over the folder).
pub(crate) fn finish_now(data: &Path, id: &str) {
    let dir = core::session_dir(data, id);
    if session::archiving(&dir)
        && let Some(at) = session::lifecycle(&dir).1.get("at").and_then(Value::as_u64)
    {
        finish(data, id, at);
    }
}

/// The archive of `id` begun `at`'s second half, under its family's lock: a restore, delete or
/// archive again since leaves it be, the last with its own grace. Its host stops, its work is kept
/// and its folder freed, then its finished workers go as it did; what failed is written for its
/// toast [D32].
fn finish(data: &Path, id: &str, at: u64) {
    let dir = core::session_dir(data, id);
    let ours = || session::lifecycle(&dir).1.get("at").and_then(Value::as_u64) == Some(at);
    if !session::archiving(&dir) || !ours() {
        return;
    }
    // Before the family's lock, which ending the night takes to stop its workers.
    if let Err(e) = crate::overnight::archived(data, id) {
        eprintln!("brigadierd: overnight of archived {id}: {e}");
    }
    // Outside the session's lock, which the tabs take, and while its intent stays: a crash
    // after this ungroups again at the next start.
    ungroup(data, id);
    let done = workers::family_lock(data, id).and_then(|_family| {
        let spec = core::load(data, id)?;
        if !session::archiving(&spec.dir) || !ours() {
            return Ok(vec![]);
        }
        session::finish(&spec, Some(at), || stop(data, id, "archive"))?;
        Ok(archive(data, id, true))
    });
    let mut told = match done {
        Ok(stayed) if stayed.is_empty() => return,
        Ok(stayed) => {
            json!({"warning": format!("Archived, but not its workers: {}", stayed.join("; "))})
        }
        Err(e) => json!({"error": e.to_string()}),
    };
    told["at"] = brigadier_frames::log::now_ms().into();
    let dir = core::session_dir(data, id);
    if let Err(e) = core::write_atomic(&dir.join(session::FAILED), told.to_string().as_bytes()) {
        eprintln!("brigadierd: archive of {id}: {e}");
    }
}

/// An archived session's tab groups go, its own and a worker's in its parent's row: the tabs stay
/// the user's [D901 D909].
fn ungroup(data: &Path, id: &str) {
    let parent = crate::workers::link(data, id).map(|l| l.parent);
    for owner in [Some(id.to_string()), parent].into_iter().flatten() {
        let args = ["tabs", &owner, "ungroup", id].map(String::from);
        if let Err(e) = crate::tabs::run(data, &args) {
            eprintln!("brigadierd: tab groups of archived {id}: {e}");
        }
    }
}
