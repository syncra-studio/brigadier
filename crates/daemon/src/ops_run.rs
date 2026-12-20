//! Dispatches daemon `"run"` commands while coordinating `Store` thread locks and active
//! `git::Watch` handles across parent+worker families and multi-ID archive/delete batches.

use super::git;
use super::lists::publish;
use super::store::Store;
use super::{Shared, lock};
use brigadier_core::{check_id, session_dir};
use serde_json::{Value, json};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, LazyLock, Mutex};
use std::thread;

type Job = Box<dyn FnOnce() + Send>;

/// A job, given the request's `re` and where its reply goes.
pub(super) trait Reply: FnOnce(Value, &Sender<String>) + Send + 'static {}
impl<T: FnOnce(Value, &Sender<String>) + Send + 'static> Reply for T {}

/// Bounded worker threads, so bursts never spawn hundreds of OS threads. A job sends its own reply;
/// one that panics is answered for, and its thread takes the next.
struct Pool(Sender<Job>);

impl Pool {
    fn new(threads: usize) -> Self {
        let (tx, rx) = mpsc::channel::<Job>();
        let rx = Arc::new(Mutex::new(rx));
        for _ in 0..threads {
            let rx = rx.clone();
            thread::spawn(move || {
                loop {
                    let job = lock(&rx).recv();
                    match job {
                        Ok(job) => job(),
                        Err(_) => break,
                    }
                }
            });
        }
        Self(tx)
    }

    fn run(&self, re: Value, out: &Sender<String>, job: impl Reply) {
        let out = out.clone();
        let _ = self.0.send(Box::new(move || {
            if catch_unwind(AssertUnwindSafe(|| job(re.clone(), &out))).is_err() {
                let failed = json!({"re": re, "ok": false, "error": "internal error"});
                let _ = out.send(failed.to_string());
            }
        }));
    }
}

/// What the user waits on in a chat: never behind a search, a git read or a delete.
/// `workers`: a worker's Stop, Pause, Land or Retry, which the user waits on as a session's own.
const URGENT: [&str; 22] = [
    "stop", "answer", "queue", "level", "seen", "draft", "rename", "pin", "snooze", "place",
    "join", "label", "a2ui", "command", "tabs", "panel", "side", "chips", "note", "remote", "pick",
    "workers",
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
        Some("remote") => super::remote::cli(data, args),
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
                    | "set"
                    | "level"
                    | "recover"
            )
        })
    {
        brigadier::queue::wake::now();
    }
    reply
}
