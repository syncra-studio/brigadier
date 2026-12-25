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
use std::path::Path;
use std::sync::mpsc::Sender;
use std::sync::{Arc, Condvar, LazyLock, Mutex};
use std::thread;
use std::time::Duration;

type Job = Box<dyn FnOnce() + Send>;
const WORKER_IDLE: Duration = Duration::from_secs(60);

/// A job, given the request's `re` and where its reply goes.
pub(super) trait Reply: FnOnce(Value, &Sender<String>) + Send + 'static {}
impl<T: FnOnce(Value, &Sender<String>) + Send + 'static> Reply for T {}

struct PoolInner {
    jobs: VecDeque<Job>,
    total: usize,
    idle: usize,
    max: usize,
}

/// Bounded worker threads that spawn on demand up to `max` and exit after `WORKER_IDLE` so an idle
/// daemon holds no dormant pool threads. A job sends its own reply; one that panics is answered
/// for, and its thread takes the next.
struct Pool(Arc<(Mutex<PoolInner>, Condvar)>);

impl Pool {
    fn new(max: usize) -> Self {
        Self(Arc::new((
            Mutex::new(PoolInner {
                jobs: VecDeque::new(),
                total: 0,
                idle: 0,
                max,
            }),
            Condvar::new(),
        )))
    }

    fn run(&self, re: Value, out: &Sender<String>, job: impl Reply) {
        let out = out.clone();
        let task: Job = Box::new(move || {
            if catch_unwind(AssertUnwindSafe(|| job(re.clone(), &out))).is_err() {
                let failed = json!({"re": re, "ok": false, "error": "internal error"});
                let _ = out.send(failed.to_string());
            }
        });
        let (mu, cv) = &*self.0;
        let mut inner = lock(mu);
        inner.jobs.push_back(task);
        if inner.jobs.len() <= inner.idle {
            cv.notify_one();
            return;
        }
        if inner.total < inner.max {
            inner.total += 1;
            let shared = self.0.clone();
            drop(inner);
            thread::spawn(move || {
                let (mu, cv) = &*shared;
                loop {
                    let job = {
                        let mut inner = lock(mu);
                        loop {
                            if let Some(job) = inner.jobs.pop_front() {
                                break Some(job);
                            }
                            inner.idle += 1;
                            let (guard, wait) = cv
                                .wait_timeout(inner, WORKER_IDLE)
                                .unwrap_or_else(|e| e.into_inner());
                            inner = guard;
                            inner.idle -= 1;
                            if let Some(job) = inner.jobs.pop_front() {
                                break Some(job);
                            }
                            if wait.timed_out() {
                                inner.total -= 1;
                                break None;
                            }
                        }
                    };
                    match job {
                        Some(job) => job(),
                        None => break,
                    }
                }
            });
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
    // A project's, a space's or a folder's change goes out before its reply, so the app's pending
    // row can leave as the reply lands [D30]. Before the first pass, that pass sends it.
    let ready = lock(state).ready;
    if ready
        && args
            .first()
            .is_some_and(|c| matches!(c.as_str(), "projects" | "space" | "folder" | "pick"))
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
