//! Dispatches daemon `"run"` commands while coordinating `Store` thread locks and active
//! `git::Watch` handles across parent+worker families and multi-ID archive/delete batches.

use super::git;
use super::lists::publish;
use super::prs;
use super::store::Store;
use super::{Shared, lock};
use brigadier_core::{check_id, host, session_dir};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Condvar, LazyLock, Mutex};
use std::thread;
use std::time::Duration;

type Job = Box<dyn FnOnce() + Send>;
const WORKER_IDLE: Duration = Duration::from_secs(60);

/// A job, given the request's `re` and where its reply goes.
pub(super) trait Reply: FnOnce(Value, &Sender<String>) + Send + 'static {}
impl<T: FnOnce(Value, &Sender<String>) + Send + 'static> Reply for T {}

/// Worker threads started as jobs need them, at most `max`, so bursts never spawn hundreds of OS
/// threads; one with no job for `WORKER_IDLE` ends. A job sends its own reply; one that panics is
/// answered for, and its thread takes the next.
struct Pool(Arc<(Mutex<Workers>, Condvar)>);

#[derive(Default)]
struct Workers {
    jobs: VecDeque<Job>,
    total: usize,
    idle: usize,
    max: usize,
}

impl Pool {
    fn new(max: usize) -> Self {
        let workers = Workers {
            max,
            ..Default::default()
        };
        Self(Arc::new((Mutex::new(workers), Condvar::new())))
    }

    fn run(&self, re: Value, out: &Sender<String>, job: impl Reply) {
        let out = out.clone();
        let task: Job = Box::new(move || {
            if catch_unwind(AssertUnwindSafe(|| job(re.clone(), &out))).is_err() {
                let failed = json!({"re": re, "ok": false, "error": "internal error"});
                let _ = out.send(failed.to_string());
            }
        });
        let mut workers = lock(&self.0.0);
        workers.jobs.push_back(task);
        // An idle one counts till it has taken its job, so each waiting job has one of its own.
        if workers.jobs.len() <= workers.idle {
            self.0.1.notify_one();
        } else if workers.total < workers.max {
            workers.total += 1;
            let shared = self.0.clone();
            let started = thread::Builder::new().spawn(move || work(&shared.0, &shared.1));
            // No thread to be had: the job waits for the next one free.
            if started.is_err() {
                workers.total -= 1;
            }
        }
    }
}

fn work(workers: &Mutex<Workers>, more: &Condvar) {
    let mut held = lock(workers);
    loop {
        if let Some(job) = held.jobs.pop_front() {
            drop(held);
            job();
            held = lock(workers);
            continue;
        }
        held.idle += 1;
        let (back, wait) =
            (more.wait_timeout(held, WORKER_IDLE)).unwrap_or_else(|e| e.into_inner());
        held = back;
        held.idle -= 1;
        if wait.timed_out() && held.jobs.is_empty() {
            held.total -= 1;
            return;
        }
    }
}

/// What the user waits on in a chat: never behind a search, a git read or a delete.
/// `workers`: a worker's Stop, Pause, Land or Retry, which the user waits on as a session's own.
const URGENT: [&str; 23] = [
    "stop", "answer", "queue", "level", "seen", "draft", "rename", "pin", "snooze", "place",
    "join", "label", "command", "tabs", "panel", "side", "chips", "note", "remote", "pick",
    "workers", "draw", "offer",
];

/// What reaches or starts an agent, which can take seconds: never ahead of a Stop or an answer.
const LIFECYCLE: [&str; 3] = ["start", "send", "recover"];

/// Runs the job of the `"run"` command `cmd`: an urgent one, or one that reaches an agent, on
/// threads of its own.
pub(super) fn run_command(cmd: &str, re: Value, out: &Sender<String>, job: impl Reply) {
    static URGENT_POOL: LazyLock<Pool> = LazyLock::new(|| Pool::new(16));
    static LIFECYCLE_POOL: LazyLock<Pool> = LazyLock::new(|| Pool::new(16));
    if URGENT.contains(&cmd) {
        URGENT_POOL.run(re, out, job)
    } else if LIFECYCLE.contains(&cmd) {
        LIFECYCLE_POOL.run(re, out, job)
    } else {
        run_op(re, out, job)
    }
}

/// Runs any other op's job, answering `re` on `out`.
pub(super) fn run_op(re: Value, out: &Sender<String>, job: impl Reply) {
    static POOL: LazyLock<Pool> = LazyLock::new(|| Pool::new(24));
    POOL.run(re, out, job);
}

/// Collects every non-flag session id argument plus its worker family so `Store` releases all
/// `thread/rows` handles and `git::drop_under` closes all directory watchers before delete/archive.
fn affected_ids(data: &Path, args: &[String]) -> Vec<String> {
    let mut ids = vec![];
    for arg in args.iter().skip(1).filter(|a| !a.starts_with("--")) {
        if check_id(arg).is_ok() {
            ids.push(arg.clone());
            ids.extend(brigadier::workers::below_ids(data, arg));
        }
    }
    ids.sort();
    ids.dedup();
    ids
}

pub(super) fn execute(
    data: &Path,
    args: &[String],
    state: &Shared,
    store: &Store,
    routed: &[&str],
) -> Value {
    let is_check = args.iter().any(|a| a == "--check");
    let run = || {
        brigadier::run(data, args).unwrap_or_else(|e| json!({"ok": false, "error": e.to_string()}))
    };
    let woken = wakes(args).and_then(|id| wake(data, id));
    let reply = match args.first().map(String::as_str) {
        // `--check` is read-only: never evict or drop watchers.
        Some("delete") if !is_check => {
            let ids = affected_ids(data, args);
            for id in &ids {
                git::drop_under(&session_dir(data, id));
            }
            store.deleting_many(&ids, run)
        }
        Some("archive") if !is_check => {
            let ids = affected_ids(data, args);
            for id in &ids {
                git::drop_under(&session_dir(data, id));
            }
            store.archiving(data, &ids, run)
        }
        Some("projects") if args.get(1).is_some_and(|a| a == "remove") && !is_check => {
            if let Some(pid) = args.get(2)
                && let Ok(sids) = brigadier_core::projects::sessions(data, pid)
            {
                for id in &sids {
                    git::drop_under(&session_dir(data, id));
                }
                store.deleting_many(&sids, run)
            } else {
                run()
            }
        }
        // Test screen access reads who holds the computer from the rows [C91].
        Some("computer") if args.get(1).is_some_and(|a| a == "test") => {
            let rows = || lock(state).rows.values().cloned().collect();
            brigadier::computer::test(data, args, &rows)
                .unwrap_or_else(|e| json!({"ok": false, "error": e.to_string()}))
        }
        // Its limit about to move it on: the message waits in the queue for that [D51], as does
        // the answer to a question the limit left up.
        Some("send" | "answer")
            if {
                let row = (args.get(1)).and_then(|id| lock(state).rows.get(id).cloned());
                row.is_some_and(|r| super::switch::due(data, &r))
            } =>
        {
            // Before a phone's `--slot <device>`, which its files are found by only as the last pair.
            let slot = matches!(args, [.., flag, _] if flag == "--slot");
            let mut args = args.to_vec();
            args.insert(args.len() - if slot { 2 } else { 0 }, "--behind".into());
            brigadier::run(data, &args)
                .unwrap_or_else(|e| json!({"ok": false, "error": e.to_string()}))
        }
        Some("remote") => super::remote::cli(data, args),
        // A tool's own page in a chat.
        Some("app") => run(),
        Some(cmd) if routed.contains(&cmd) => run(),
        _ => json!({"ok": false, "error": format!("not routed: {args:?}")}),
    };
    // Refused, it never reached the chat: snoozed as it was.
    if let Some((file, until)) = woken
        && reply["ok"] != true
        && reply["logged"] != true
    {
        let _ = brigadier_core::write_atomic(&file, &until);
    }
    // A project's, a space's or a folder's change goes out before its reply, so the app's pending
    // row can leave as the reply lands [D30]. Before the first pass, that pass sends it.
    let ready = lock(state).ready;
    if ready
        && args
            .first()
            .is_some_and(|c| matches!(c.as_str(), "projects" | "space" | "folder" | "pick"))
        && !reads_projects(args)
    {
        publish(state, data, vec![], vec![], None, None);
    }
    // Wake the index loop at once after mutating commands so rows settle without waiting for TICK.
    if ready
        && args.first().is_some_and(|c| {
            matches!(
                c.as_str(),
                "send"
                    | "start"
                    | "answer"
                    | "stop"
                    | "pin"
                    | "snooze"
                    | "place"
                    | "join"
                    | "rename"
                    | "archive"
                    | "restore"
                    | "seen"
                    | "label"
                    | "delete"
                    | "workers"
                    | "fork"
                    | "rewind"
                    | "queue"
                    | "shell"
                    | "jobs"
                    | "mockup"
                    | "overnight"
                    | "offer"
                    | "set"
                    | "level"
                    | "recover"
            )
        })
    {
        brigadier::queue::wake::now();
    }
    sync_prs(data, args, &reply, state);
    reply
}

/// A `projects` command that only reads: it changes no list, so none goes out after it.
fn reads_projects(args: &[String]) -> bool {
    args.first().is_some_and(|c| c == "projects")
        && args.get(1).is_none_or(|c| {
            matches!(
                c.as_str(),
                "--check"
                    | "find"
                    | "inspect"
                    | "github"
                    | "warm"
                    | "identity"
                    | "branches"
                    | "icon"
            )
        })
}

/// The chat whose snooze this command ends: the user's own message to it, or their answer to its
/// card. Another session's, a worker's or a schedule's never comes through `execute`.
fn wakes(args: &[String]) -> Option<&str> {
    let word = |at: usize| args.get(at).map(String::as_str);
    match (word(0)?, word(2)) {
        ("send" | "answer", _) | ("queue", Some("add")) | ("draft", Some("retry")) => word(1),
        ("draw", _) if matches!(word(1), Some("answer" | "skip")) => word(2),
        _ => None,
    }
}

/// Ends `id`'s snooze before its message goes, so its row never shows both; what it was, to put
/// back if the message is refused.
fn wake(data: &Path, id: &str) -> Option<(PathBuf, Vec<u8>)> {
    check_id(id).ok()?;
    let dir = session_dir(data, id);
    let file = dir.join("snoozed");
    let until = std::fs::read(&file).ok()?;
    brigadier::index::clear_mark(&dir, "snoozed").ok()?;
    Some((file, until))
}

/// Whether `id` names an unarchived session or one of its folder-chat repo claims (`<sid>@<repo>`).
fn active_session(data: &Path, state: &Shared, id: &str) -> bool {
    let owner = id.split_once('@').map_or(id, |(sid, _)| sid);
    if owner.is_empty() || check_id(owner).is_err() {
        return false;
    }
    let s = lock(state);
    if s.ready {
        s.rows
            .get(owner)
            .is_some_and(|row| row["archived"].is_null())
    } else {
        let dir = session_dir(data, owner);
        dir.is_dir() && !dir.join("archived").exists()
    }
}

/// Unarchived sessions currently listing the qualified PR ref `canonical` (`host/owner/name#n`).
fn sessions_with_pr(state: &Shared, canonical: &str) -> Vec<String> {
    let s = lock(state);
    (s.rows.iter())
        .filter(|(_, row)| row["archived"].is_null())
        .filter(|(_, row)| {
            row["prs"]["prs"].as_array().into_iter().flatten().any(|p| {
                p["url"]
                    .as_str()
                    .and_then(host::ref_of)
                    .is_some_and(|r| r.eq_ignore_ascii_case(canonical))
            })
        })
        .map(|(id, _)| id.clone())
        .collect()
}

/// Triggers one coalesced PR refresh (or an immediate index wake when files were already written)
/// after successful PR or branch mutations.
fn sync_prs(data: &Path, args: &[String], reply: &Value, state: &Shared) {
    if reply["ok"] != true {
        return;
    }
    match args.first().map(String::as_str) {
        Some("host") => {
            let id = args.get(1).map(String::as_str).unwrap_or("");
            let verb = args.get(2).map(String::as_str).unwrap_or("");
            match verb {
                // Already wrote `prs.json` or `pr-watch.json`: publish at once without re-fetching.
                "list" | "detach" => brigadier::queue::wake::now(),
                "view" if args.get(4).map(String::as_str) != Some("kept") => {
                    brigadier::queue::wake::now();
                }
                "watch" if matches!(args.get(3).map(String::as_str), Some("on" | "off")) => {
                    if reply["prWatch"]["enabled"] != true {
                        prs::wake::clear_watch(data, state, id);
                    }
                    brigadier::queue::wake::now();
                }
                "create" if reply["written"] != false && reply["rebased"] != true => {
                    if active_session(data, state, id) {
                        prs::changed(data, id);
                        git::turned(data, &[id]);
                    }
                    prs::folders_changed();
                }
                "attach" => {
                    if active_session(data, state, id) {
                        prs::changed(data, id);
                    }
                }
                "merge" | "close" | "reopen" | "draft" | "ready" | "update-branch"
                | "automerge" | "review" | "reviewers" | "resolve" | "unresolve" | "rerun"
                | "edit"
                    if verb != "edit" || args.iter().any(|a| a == "--title") =>
                {
                    let mut targets: Vec<String> = Vec::new();
                    if active_session(data, state, id) {
                        targets.push(id.to_string());
                    }
                    let raw_ref = if verb == "rerun" {
                        args.windows(2)
                            .find(|w| w[0] == "--pr")
                            .map(|w| w[1].as_str())
                    } else {
                        args.get(3).map(String::as_str)
                    };
                    if let Some((at, n)) = raw_ref.and_then(host::qualified) {
                        let canonical = format!("{at}#{n}");
                        for sid in sessions_with_pr(state, &canonical) {
                            let covered = targets.iter().any(|t| {
                                t == &sid
                                    || t.split_once('@').is_some_and(|(o, _)| o == sid.as_str())
                            });
                            if !covered {
                                targets.push(sid);
                            }
                        }
                    }
                    for target in targets {
                        prs::changed(data, &target);
                    }
                    prs::folders_changed();
                }
                _ => {}
            }
        }
        Some("source") if args.get(1).map(String::as_str) != Some("--project") => {
            let id = args.get(1).map(String::as_str).unwrap_or("");
            let verb = args.get(2).map(String::as_str).unwrap_or("");
            let mutated = matches!(
                verb,
                "switch" | "create" | "use-branch" | "switch-back" | "restore-checkout"
            ) || (verb == "update" && reply["why"].is_null());
            if mutated && active_session(data, state, id) {
                prs::changed(data, id);
                git::turned(data, &[id]);
            }
        }
        _ => {}
    }
}
