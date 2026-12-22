//! The merge queue: Rust merges a finished worker's branch into its lead's, one worker at a time
//! per family, once its review is over, so workers never run git in their lead's folder; a folder
//! chat's worker, each repo it claimed into its lead's copy of it. The merge is worked out in
//! memory first, its commit written, then the lead's checkout fast-forwarded to it (`into`): a
//! conflict, a lead on another branch or mid-merge, uncommitted lead files the merge would change,
//! or ignored ones it would overwrite leave the lead's folder untouched. Its state is `merge.json`
//! in the worker's folder: queued | merging | merged | conflict | waiting_lead, with a plain note.
//! Locks, in order: the family's `merge.lock`, the lead's `worktree.lock` (tried, never waited
//! on), the lead's checkout's fence and lock, then the worker's queue lock for its link.

mod check;
mod into;

use super::{Link, link, read_json, write_json};
use brigadier_core as core;
use brigadier_frames::log;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io;
use std::path::Path;
use std::sync::Mutex;

const FILE: &str = "merge.json";
/// A wait whose lead and branch look the same is tried again only this often (ms).
const AGAIN: u64 = 5 * 60_000;
/// A rebase ask that couldn't be sent is sent again after this (ms).
const BACKOFF: u64 = 2 * 60_000;
/// A queued or merging state this old, its family's line free, was cut short (ms).
const STALE: u64 = 30_000;

/// A worker's merge, as its row shows it.
#[derive(Serialize, Deserialize, Clone, Default)]
pub(crate) struct State {
    /// queued | merging | merged | conflict | waiting_lead; empty: none tried.
    pub state: String,
    pub note: String,
    pub at: u64,
    /// Who asked: auto (its finish or review), user (Land, Retry), pass (the daemon's retry).
    pub by: String,
    /// It was asked to rebase after its conflict.
    #[serde(default)]
    pub steered: bool,
    /// Its ask to rebase wasn't sent: not tried again before this (ms).
    #[serde(default)]
    pub retry_at: u64,
    /// Its wait's lead folders and branch tips, in a word (`into::seen`): it waits on till they change.
    #[serde(default)]
    pub seen: String,
    /// The commits it finished at, its review over, by repo: the daemon's retry merges only these.
    #[serde(default)]
    pub tips: BTreeMap<String, String>,
}

/// Workers whose merge runs now, off the daemon's loop: one at a time each.
static RUNNING: Mutex<Option<HashSet<String>>> = Mutex::new(None);

pub(crate) fn read(dir: &Path) -> State {
    read_json(&dir.join(FILE)).unwrap_or_default()
}

fn save(dir: &Path, s: &State) {
    let _ = write_json(&dir.join(FILE), s);
}

/// Before a worker's result is written: a finished task's commits merge now, its review over, as
/// its result is written only then. Says whether its work is in its lead's branch.
pub(in crate::workers) fn first(
    data: &Path,
    l: &super::Link,
    wid: &str,
    how: &str,
    direct: bool,
) -> bool {
    let dir = core::session_dir(data, wid);
    let merged = || core::worktrees::merged(&dir).unwrap_or(true);
    if !direct && how == "finished" && !l.review["of"].is_string() && !l.paused && !merged() {
        return attempt(data, wid, "auto").state == "merged" || merged();
    }
    merged()
}

/// A finished task a Pause raced held its merge off (`first`): it merges now its Pause is undone.
pub(super) fn unpaused(data: &Path, wid: &str) {
    let tried =
        |l: &Link| read(&core::session_dir(data, wid)).at >= l.last["at"].as_u64().unwrap_or(0);
    if let Some(l) = link(data, wid).filter(|l| !l.paused && l.last["landed"] == false && !tried(l))
    {
        first(data, &l, wid, l.last["how"].as_str().unwrap_or(""), false);
    }
}

/// Why its work isn't in its lead's branch, for its result: the queue's note, when it has one.
pub(in crate::workers) fn why(data: &Path, wid: &str) -> Option<String> {
    let s = read(&core::session_dir(data, wid));
    let then = match s.state.as_str() {
        "conflict" if !s.steered && s.by != "user" => {
            "Brigadier asks it to rebase in its own folder, then merges again"
        }
        "conflict" => "resolve the conflict and merge by hand, or Reset its merge",
        "waiting_lead" => "Brigadier merges it by itself once that clears",
        _ => return None,
    };
    let mut note = s.note.trim_end_matches('.').to_string();
    if let Some(first) = note.get_mut(..1) {
        first.make_ascii_lowercase();
    }
    Some(format!("{note}; {then}"))
}

/// The user's Land, or Retry of a merge: the same queue, now. Refused while it works. Landed only
/// once its branch is in its lead's own checkout.
pub(super) fn land(data: &Path, wid: &str) -> Result<State, String> {
    if working(data, wid) {
        return Err("It's still working: it merges once it finishes.".into());
    }
    let s = attempt(data, wid, "user");
    match s.state.as_str() {
        "merged" => Ok(s),
        "" if s.note.is_empty() => Err("It has no branch of its own to merge.".into()),
        _ => Err(s.note),
    }
}

/// The user's Reset: its merge state cleared, in its family's line, and it asked to rebase onto
/// its base's latest.
pub(super) fn reset(data: &Path, wid: &str) -> Result<(), String> {
    if working(data, wid) {
        return Err("It's still working.".into());
    }
    let l = link(data, wid).ok_or("It has ended.")?;
    {
        let _line = line(data, &l, true).map_err(|e| e.to_string())?;
        let _ = fs::remove_file(core::session_dir(data, wid).join(FILE));
    }
    steer(data, wid, "Your lead reset your merge.")
}

/// The daemon's look at a finished worker that isn't merged: a wait on its lead's folder is tried
/// again once that folder or its branch changed, one that conflicts is asked to rebase, and a
/// queue a crash or restart cut short goes on. Off the loop, one at a time each.
pub(super) fn pass(data: &Path, wid: &str) {
    let s = read(&core::session_dir(data, wid));
    let now = log::now_ms();
    let conflict = s.state == "conflict" && !s.steered && s.by != "user" && s.retry_at <= now;
    let cut = matches!(s.state.as_str(), "queued" | "merging") && now > s.at + STALE;
    if s.state != "waiting_lead" && !conflict && !cut {
        return;
    }
    if !RUNNING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get_or_insert_with(HashSet::new)
        .insert(wid.into())
    {
        return;
    }
    let (data, wid) = (data.to_path_buf(), wid.to_string());
    std::thread::spawn(move || {
        // A cut queue's line still held is a merge under way in another process.
        let free = || link(&data, &wid).is_some_and(|l| line(&data, &l, false).is_ok());
        if conflict {
            steered(&data, &wid, &s);
        } else if !working(&data, &wid) && (!cut || free()) && !unchanged(&data, &wid, &s) {
            attempt(&data, &wid, "pass");
        }
        let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
        running.get_or_insert_with(HashSet::new).remove(&wid);
    });
}

/// Whether a wait's lead folders and branch tips are as it found them, and it's not been long.
fn unchanged(data: &Path, wid: &str, s: &State) -> bool {
    !s.seen.is_empty()
        && log::now_ms() < s.at + AGAIN
        && link(data, wid).is_some_and(|l| seen(data, wid, &l) == s.seen)
}

/// Its rebase ask for conflict `s`, marked sent only once it went; one that didn't goes again
/// after a while.
fn steered(data: &Path, wid: &str, s: &State) {
    let sent = steer(data, wid, &s.note);
    let Some(l) = link(data, wid) else {
        return;
    };
    let Ok(_line) = line(data, &l, true) else {
        return;
    };
    let dir = core::session_dir(data, wid);
    let mut now = read(&dir);
    // Reset, or merged again, meanwhile.
    if now.state != "conflict" || now.at != s.at {
        return;
    }
    match sent {
        Ok(()) => now.steered = true,
        Err(_) => now.retry_at = log::now_ms() + BACKOFF,
    }
    save(&dir, &now);
}

/// Its reported task runs, or a turn the user started in it.
pub(super) fn working(data: &Path, wid: &str) -> bool {
    super::busy(data, wid) || crate::sessions::working(data, wid, &brigadier_frames::procs::all())
}

/// Asks worker `wid`, from its lead, to rebase onto its base in its own folder and commit again.
fn steer(data: &Path, wid: &str, why: &str) -> Result<(), String> {
    let l = link(data, wid).ok_or("It has ended.")?;
    let dir = core::session_dir(data, wid);
    if let Some(why) = core::session::retired(&dir) {
        return Err(why.into());
    }
    let lands = core::worktrees::lands(&dir).ok().flatten().or_else(|| {
        core::folder::claims(&dir)
            .into_iter()
            .find_map(|(_, rec)| core::worktrees::lands(&rec).ok().flatten())
    });
    let base = lands.map_or_else(|| "your base".into(), |l| l.base);
    let text = format!(
        "{why} In your own folder, rebase your branch onto the latest {base} (`git rebase {base}`), resolve each conflict, run your checks and commit. Never run git in your lead's folder: Brigadier merges your branch again once you finish."
    );
    let row = json!({"id": wid, "archived": core::session::lifecycle(&dir).0});
    let sent = crate::peers::send(data, &l.parent, &row, &text, None, &|| true);
    match sent["ok"] == true {
        true => Ok(()),
        false => Err(sent["error"].as_str().unwrap_or("It wasn't sent.").into()),
    }
}

/// One repository a worker's merge goes into: its name (none: its own worktree's), its branch and
/// base, and its lead's checkout of it.
struct Repo {
    name: String,
    branch: String,
    base: String,
    to: String,
}

/// What `wid`'s merge goes into: its own worktree's branch into its lead's folder, and each repo
/// it claimed into its lead's copy of it, else the repo itself. None: its lead is gone.
fn repos(data: &Path, wid: &str, l: &Link) -> Option<Vec<Repo>> {
    let lead = core::load(data, &l.parent).ok()?;
    let dir = core::session_dir(data, wid);
    let lands = |rec: &Path| {
        let l = core::worktrees::lands(rec).ok().flatten()?;
        Some((l.branch?, l.base, l.repo))
    };
    let mut all: Vec<Repo> = (lands(&dir).into_iter())
        .map(|(branch, base, _)| Repo {
            name: String::new(),
            branch,
            base,
            to: lead.cwd.clone(),
        })
        .collect();
    let theirs = core::folder::claims(&lead.dir);
    for (name, rec) in core::folder::claims(&dir) {
        let Some((branch, base, repo)) = lands(&rec) else {
            continue;
        };
        let copy =
            (theirs.iter().find(|(n, _)| *n == name)).and_then(|(_, r)| core::worktrees::folder(r));
        let to = copy.unwrap_or(repo).display().to_string();
        all.push(Repo {
            name,
            branch,
            base,
            to,
        });
    }
    Some(all)
}

/// Its repos' lead folders and branch tips, in a word.
fn seen(data: &Path, wid: &str, l: &Link) -> String {
    (repos(data, wid, l).unwrap_or_default().iter())
        .map(|r| into::seen(&r.to, &r.branch))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Its family's merge line, `merge.lock`: waited on when `wait`, else only taken when free.
fn line(data: &Path, l: &Link, wait: bool) -> io::Result<fs::File> {
    lock(&core::session_dir(data, &l.root).join("merge.lock"), wait)
}

/// Why `wid`'s merge doesn't go now, under its family's line: archived, ended, paused, or at work
/// again; at its own finish, only work that began while it waited (`was`: busy before).
fn held(data: &Path, wid: &str, by: &str, was: bool) -> Option<String> {
    let dir = core::session_dir(data, wid);
    if let Some(why) = core::session::retired(&dir) {
        return Some(why.into());
    }
    if super::closing(data, wid) || super::rewound::cut_off(data, wid) {
        return Some("It has ended.".into());
    }
    let Some(l) = link(data, wid) else {
        return Some("It has ended.".into());
    };
    if let Some(why) = core::session::retired(&core::session_dir(data, &l.parent)) {
        return Some(why.into());
    }
    if l.paused {
        return Some("It's paused: Resume carries it on.".into());
    }
    let again = match by {
        "auto" => !was && super::busy(data, wid),
        _ => working(data, wid),
    };
    if again {
        return Some("It's working again: it merges once it finishes.".into());
    }
    None
}

/// At its finish just after a review that found nothing: what its reviewer was given, for a repo
/// with commits made while it reviewed, so `each` holds those off. An earlier turn's review, its
/// head not the tip now, says nothing.
fn reviewed(l: &Link, mut now: BTreeMap<String, String>) -> BTreeMap<String, String> {
    let r = &l.review;
    if r["state"] == "done" && r["verdict"] == "nothing" {
        for (name, tip) in now.iter_mut() {
            let saw = r["reviewed"][name.as_str()].as_str();
            if let Some(saw) = saw.filter(|_| r["head"][name.as_str()] == *tip) {
                *tip = saw.into();
            }
        }
    }
    now
}

/// Each repo's branch tip now, by its name.
fn tips(repos: &[Repo]) -> BTreeMap<String, String> {
    let tip = |r: &Repo| into::git(&r.to, &["rev-parse", &format!("refs/heads/{}", r.branch)]);
    (repos.iter())
        .map(|r| (r.name.clone(), tip(r).unwrap_or_default()))
        .collect()
}

/// One merge of `wid`'s branch into its lead's checkout, in its family's line.
fn attempt(data: &Path, wid: &str, by: &str) -> State {
    let dir = core::session_dir(data, wid);
    let before = read(&dir);
    let Some(l) = link(data, wid) else {
        return State::default();
    };
    let Some(repos) = repos(data, wid, &l) else {
        return State {
            state: "waiting_lead".into(),
            note: "Its lead is gone.".into(),
            ..State::default()
        };
    };
    if repos.is_empty() {
        return State::default();
    }
    // The daemon's retry merges what it finished at, never commits made since, which no review saw.
    let tips = match tips(&repos) {
        now if by == "auto" => reviewed(&l, now),
        now if by != "pass" || before.tips.is_empty() => now,
        _ => before.tips.clone(),
    };
    let mut s = State {
        state: "queued".into(),
        by: by.into(),
        at: log::now_ms(),
        steered: before.steered,
        tips,
        ..State::default()
    };
    // A retry of a wait shows no queue: only what changes.
    if by != "pass" {
        save(&dir, &s);
    }
    let lead_dir = core::session_dir(data, &l.parent);
    let was = by == "auto" && super::busy(data, wid);
    // Held till its state is saved, so a Reset can't come between.
    let in_line = line(data, &l, true);
    let (state, note, moved) = match &in_line {
        Err(e) => (
            "waiting_lead",
            format!("Its family's merge line failed: {e}"),
            vec![],
        ),
        Ok(_) => {
            // What changed while it waited in line: its state as it was, the queue not shown.
            // Reset while it waited: its state cleared, none of it comes back.
            if read(&dir).state.is_empty() {
                return State {
                    note: "Its merge was reset.".into(),
                    ..State::default()
                };
            }
            if let Some(why) = held(data, wid, by, was) {
                if by != "pass" && !dir.join("archived").exists() {
                    save(&dir, &before);
                }
                return State {
                    note: why,
                    ..State::default()
                };
            }
            if by != "pass" {
                s.state = "merging".into();
                save(&dir, &s);
            }
            let cur = link(data, wid);
            s.seen = seen(data, wid, cur.as_ref().unwrap_or(&l));
            match lock(&lead_dir.join("worktree.lock"), false) {
                Ok(_tree) => each(data, &s.tips, &repos),
                Err(_) => {
                    s.seen.clear();
                    (
                        "waiting_lead",
                        "Its lead's folder is busy (a turn starting, or it being archived, restored or moved); Brigadier tries again.".into(),
                        vec![],
                    )
                }
            }
        }
    };
    (s.state, s.note, s.at) = (state.into(), note, log::now_ms());
    if state != "waiting_lead" {
        s.seen.clear();
    }
    // A new conflict is asked about again.
    s.steered &= before.state == "conflict" && before.note == s.note;
    // Archived, ended or reset meanwhile: nothing of it is kept.
    if core::session::retired(&dir).is_none() && link(data, wid).is_some() {
        save(&dir, &s);
        if state == "merged" {
            landed(data, &dir, wid);
        }
    }
    drop(in_line);
    if !moved.is_empty() {
        check::after(data, &l, wid, moved);
    }
    s
}

/// Each of its repos merged in turn, the first that doesn't stopping the rest: its state, note,
/// and each repo whose HEAD moved to a new merge commit; a claimed repo's note under its name.
fn each(
    data: &Path,
    then: &BTreeMap<String, String>,
    repos: &[Repo],
) -> (&'static str, String, Vec<check::Merged>) {
    let now = tips(repos);
    let mut moved = vec![];
    for r in repos {
        let (state, note, commit) = match now.get(&r.name) != then.get(&r.name) {
            true => (
                "waiting_lead",
                "It has commits since it finished that no review saw: Land merges them."
                    .to_string(),
                None,
            ),
            false => into::into(data, &r.to, &r.branch, &r.base),
        };
        if let Some(commit) = commit {
            moved.push(check::Merged {
                to: r.to.clone(),
                repo: r.name.clone(),
                commit,
            });
        }
        if state != "merged" {
            let note = match r.name.as_str() {
                "" => note,
                name => format!("In {name}: {note}"),
            };
            return (state, note, moved);
        }
    }
    ("merged", String::new(), moved)
}

/// Its worker.json marked landed and merged: its last task's.
fn landed(data: &Path, dir: &Path, wid: &str) {
    if let Ok(_queue) = crate::queue::hold(dir)
        && let Some(mut l) = link(data, wid).filter(|l| l.last["how"].is_string())
    {
        (l.last["landed"], l.last["merged"]) = (true.into(), true.into());
        let _ = write_json(&dir.join("worker.json"), &l);
    }
}

/// `path` locked: waited on when `wait`, else only taken when free.
fn lock(path: &Path, wait: bool) -> io::Result<fs::File> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)?;
    match wait {
        true => file.lock()?,
        false => file.try_lock().map_err(|_| io::Error::other("busy"))?,
    }
    Ok(file)
}
