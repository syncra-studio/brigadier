//! The merge queue: Rust merges a finished worker's branch into its lead's, one worker at a time
//! per family, once its review is over, so workers never run git in their lead's folder. The merge
//! is worked out in memory first (`git merge-tree`), its commit written, then the lead's checkout
//! fast-forwarded to it: a conflict, a lead on another branch or mid-merge, or uncommitted lead
//! files the merge would change leave the lead's folder untouched. Its state is `merge.json` in the
//! worker's folder: queued | merging | merged | conflict | waiting_lead, with a plain note.
//! Locks, in order: the family's `merge.lock`, the lead's `worktree.lock` (tried, never waited
//! on), then the worker's queue lock for its link.

use super::{link, overlap, read_json, write_json};
use brigadier_core as core;
use brigadier_frames::log;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeSet, HashSet};
use std::fs::{self, OpenOptions};
use std::io;
use std::path::Path;
use std::sync::Mutex;

const FILE: &str = "merge.json";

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
        attempt(data, wid, "auto");
    }
    merged()
}

/// Why its work isn't in its lead's branch, for its result: the queue's note, when it has one.
pub(in crate::workers) fn why(data: &Path, wid: &str) -> Option<String> {
    let s = read(&core::session_dir(data, wid));
    let then = match s.state.as_str() {
        "conflict" => "Brigadier asks it to rebase in its own folder, then merges again",
        "waiting_lead" => "Brigadier merges it by itself once that clears",
        _ => return None,
    };
    let mut note = s.note.trim_end_matches('.').to_string();
    if let Some(first) = note.get_mut(..1) {
        first.make_ascii_lowercase();
    }
    Some(format!("{note}; {then}"))
}

/// The user's Land, or Retry of a merge: the same queue, now. Refused while it works.
pub(super) fn land(data: &Path, wid: &str) -> Result<State, String> {
    if working(data, wid) {
        return Err("It's still working: it merges once it finishes.".into());
    }
    let dir = core::session_dir(data, wid);
    if core::worktrees::merged(&dir).unwrap_or(false) {
        let s = State {
            state: "merged".into(),
            by: "user".into(),
            at: log::now_ms(),
            ..State::default()
        };
        save(&dir, &s);
        landed(data, &dir, wid);
        return Ok(s);
    }
    let s = attempt(data, wid, "user");
    match s.state.as_str() {
        "merged" => Ok(s),
        "" => Err("It has no branch of its own to merge.".into()),
        _ => Err(s.note),
    }
}

/// The user's Reset: its merge state cleared and it asked to rebase onto its base's latest.
pub(super) fn reset(data: &Path, wid: &str) -> Result<(), String> {
    if working(data, wid) {
        return Err("It's still working.".into());
    }
    let dir = core::session_dir(data, wid);
    let _ = fs::remove_file(dir.join(FILE));
    steer(data, wid, "Your lead reset your merge.")
}

/// The daemon's look at a finished worker that isn't merged: a wait on its lead's folder is tried
/// again, and one that conflicts is asked once to rebase. Off the loop, one at a time each.
pub(super) fn pass(data: &Path, wid: &str) {
    let s = read(&core::session_dir(data, wid));
    let conflict = s.state == "conflict" && !s.steered && s.by != "user";
    if s.state != "waiting_lead" && !conflict {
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
        if conflict {
            let dir = core::session_dir(&data, &wid);
            save(
                &dir,
                &State {
                    steered: true,
                    ..s.clone()
                },
            );
            let _ = steer(&data, &wid, &s.note);
        } else if !working(&data, &wid) {
            attempt(&data, &wid, "pass");
        }
        let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
        running.get_or_insert_with(HashSet::new).remove(&wid);
    });
}

/// Its reported task runs, or a turn the user started in it.
pub(super) fn working(data: &Path, wid: &str) -> bool {
    super::busy(data, wid) || crate::sessions::working(data, wid, &brigadier_frames::procs::all())
}

/// Asks worker `wid`, from its lead, to rebase onto its base in its own folder and commit again.
fn steer(data: &Path, wid: &str, why: &str) -> Result<(), String> {
    let l = link(data, wid).ok_or("It has ended.")?;
    let lands = core::worktrees::lands(&core::session_dir(data, wid))
        .ok()
        .flatten();
    let base = lands.map_or_else(|| "your base".into(), |l| l.base);
    let text = format!(
        "{why} In your own folder, rebase your branch onto the latest {base} (`git rebase {base}`), resolve each conflict, run your checks and commit. Never run git in your lead's folder: Brigadier merges your branch again once you finish."
    );
    let sent = crate::peers::send(data, &l.parent, &json!({"id": wid}), &text, None, &|| true);
    match sent["ok"] == true {
        true => Ok(()),
        false => Err(sent["error"].as_str().unwrap_or("It wasn't sent.").into()),
    }
}

/// One merge of `wid`'s branch into its lead's checkout, in its family's line.
fn attempt(data: &Path, wid: &str, by: &str) -> State {
    let dir = core::session_dir(data, wid);
    let before = read(&dir);
    let (Some(l), Some(lands)) = (link(data, wid), core::worktrees::lands(&dir).ok().flatten())
    else {
        return State::default();
    };
    let Some(branch) = lands.branch.clone() else {
        return State::default();
    };
    let mut s = State {
        state: "queued".into(),
        by: by.into(),
        at: log::now_ms(),
        steered: before.steered,
        ..State::default()
    };
    // A retry of a wait shows no queue: only what changes.
    if by != "pass" {
        save(&dir, &s);
    }
    let (state, note) = match core::load(data, &l.parent) {
        Err(_) => ("waiting_lead", "Its lead is gone.".to_string()),
        Ok(lead) => {
            let root = core::session_dir(data, &l.root);
            match lock(&root.join("merge.lock"), true) {
                Err(e) => (
                    "waiting_lead",
                    format!("Its family's merge line failed: {e}"),
                ),
                Ok(_line) => {
                    if by != "pass" {
                        s.state = "merging".into();
                        save(&dir, &s);
                    }
                    let lead_dir = core::session_dir(data, &l.parent);
                    match lock(&lead_dir.join("worktree.lock"), false) {
                        Ok(_tree) => into(&lead.cwd, &branch, &lands.base),
                        Err(_) => (
                            "waiting_lead",
                            "Its lead's folder is busy being archived, restored or moved.".into(),
                        ),
                    }
                }
            }
        }
    };
    (s.state, s.note, s.at) = (state.into(), note, log::now_ms());
    // A new conflict is asked about again.
    s.steered &= before.state == "conflict" && before.note == s.note;
    if by != "pass" || (before.state, &before.note) != (s.state.clone(), &s.note) {
        save(&dir, &s);
    }
    if state == "merged" {
        landed(data, &dir, wid);
    }
    s
}

/// Its worker.json marked landed and merged.
fn landed(data: &Path, dir: &Path, wid: &str) {
    if let Ok(_queue) = crate::queue::hold(dir)
        && let Some(mut l) = link(data, wid)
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

/// Merges `branch` into `base`, checked out in `to`, if git finds no conflict and the lead's own
/// uncommitted files are none the merge changes: its state and note.
fn into(to: &str, branch: &str, base: &str) -> (&'static str, String) {
    let wait = |n: String| ("waiting_lead", n);
    match git(to, &["symbolic-ref", "--quiet", "--short", "HEAD"]) {
        Some(h) if h == base => {}
        Some(h) => return wait(format!("Its lead's folder is on {h}, not {base}.")),
        None => {
            return wait(format!(
                "Its lead's folder isn't on {base} (detached, or mid-rebase)."
            ));
        }
    }
    for (head, what) in [
        ("MERGE_HEAD", "merge"),
        ("CHERRY_PICK_HEAD", "cherry-pick"),
        ("REVERT_HEAD", "revert"),
    ] {
        if git(to, &["rev-parse", "-q", "--verify", head]).is_some() {
            return wait(format!("Its lead's folder is mid-{what}."));
        }
    }
    let tip = format!("refs/heads/{branch}^{{commit}}");
    let (Some(ours), Some(tip)) = (
        git(to, &["rev-parse", "HEAD"]),
        git(to, &["rev-parse", &tip]),
    ) else {
        return wait(format!("git couldn't read {base} or {branch}."));
    };
    if git(to, &["merge-base", "--is-ancestor", &tip, &ours]).is_some() {
        return ("merged", String::new());
    }
    let tree = match tree(to, &ours, &tip) {
        Ok(t) => t,
        Err(Some(paths)) => {
            return (
                "conflict",
                format!("It conflicts with {base} in {}.", list(&paths)),
            );
        }
        Err(None) => return wait("git couldn't work out the merge.".into()),
    };
    let changed: BTreeSet<String> =
        git(to, &["diff-tree", "-r", "--name-only", "-z", &ours, &tree])
            .unwrap_or_default()
            .split('\0')
            .filter(|p| !p.is_empty())
            .map(String::from)
            .collect();
    let Some(status) = git(
        to,
        &["status", "--porcelain", "-z", "--untracked-files=all"],
    ) else {
        return wait("git couldn't read its lead's folder.".into());
    };
    let both: Vec<String> = (overlap::paths(&status).into_iter())
        .filter(|p| changed.contains(p))
        .collect();
    if !both.is_empty() {
        return wait(format!(
            "Uncommitted changes in its lead's folder touch {}, which the merge changes.",
            list(&both)
        ));
    }
    let message = format!("Merge branch '{branch}' into {base}");
    let made = git(
        to,
        &[
            "commit-tree",
            &tree,
            "-p",
            &ours,
            "-p",
            &tip,
            "-m",
            &message,
        ],
    );
    let Some(commit) = made else {
        return wait("git couldn't write the merge commit.".into());
    };
    // A fast-forward to it: git touches no file of the lead's own, or refuses and changes nothing.
    match run(to, &["merge", "--ff-only", "--no-edit", &commit]) {
        Some((0, _, _)) => ("merged", String::new()),
        Some((_, _, err)) => wait(format!(
            "git refused the merge: {}",
            err.lines().next().unwrap_or("").trim()
        )),
        None => wait("git didn't answer.".into()),
    }
}

/// The merge's tree, worked out in memory, or its conflicted paths (none: git couldn't answer).
/// No merge driver of the repository's own is used, as Land's check [D181]: attributes come from
/// the empty tree; a git too old for that is asked plainly.
fn tree(to: &str, ours: &str, tip: &str) -> Result<String, Option<Vec<String>>> {
    let format = git(to, &["rev-parse", "--show-object-format"]).unwrap_or_default();
    let empty = match format.as_str() {
        "sha256" => "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321",
        _ => "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
    };
    let attr = format!("--attr-source={empty}");
    let safe = [
        "-c",
        "core.attributesFile=/dev/null",
        "-c",
        "merge.default=text",
        attr.as_str(),
    ];
    let args = [
        "merge-tree",
        "--write-tree",
        "--name-only",
        "--no-messages",
        ours,
        tip,
    ];
    let answered = |o: &Option<(i32, String, String)>| matches!(o, Some((0 | 1, _, _)));
    let out = Some(run(to, &[&safe[..], &args[..]].concat()))
        .filter(answered)
        .unwrap_or_else(|| run(to, &args));
    match out {
        Some((0, o, _)) => o.lines().next().map(String::from).ok_or(None),
        Some((1, o, _)) => {
            let paths: BTreeSet<String> = (o.lines().skip(1))
                .filter(|p| !p.is_empty())
                .map(String::from)
                .collect();
            Err(Some(paths.into_iter().collect()))
        }
        _ => Err(None),
    }
}

/// "a, b and 3 more".
fn list(paths: &[String]) -> String {
    let shown = paths.iter().take(5).cloned().collect::<Vec<_>>().join(", ");
    match paths.len() {
        n if n > 5 => format!("{shown} and {} more", n - 5),
        _ => shown,
    }
}

fn git(dir: &str, args: &[&str]) -> Option<String> {
    match run(dir, args)? {
        (0, out, _) => Some(out.trim_end_matches('\n').to_string()),
        _ => None,
    }
}

/// Git in `dir`, as `family::git`: its exit code, output and error.
fn run(dir: &str, args: &[&str]) -> Option<(i32, String, String)> {
    let mut cmd = brigadier_frames::spawn::windowless("git");
    for k in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_COMMON_DIR",
        "GIT_INDEX_FILE",
    ] {
        cmd.env_remove(k);
    }
    cmd.env("GIT_TERMINAL_PROMPT", "0")
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.fsmonitor=false",
        ])
        .arg("-C")
        .arg(dir)
        .args(args);
    let out = core::adapters::setup::run(&mut cmd, 60).ok()?;
    let text = |b: &[u8]| String::from_utf8_lossy(b).to_string();
    Some((out.status.code()?, text(&out.stdout), text(&out.stderr)))
}
