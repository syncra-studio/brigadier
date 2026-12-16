//! Dispatches daemon `"run"` commands while coordinating `Store` thread locks and active
//! `git::Watch` handles across parent+worker families and multi-ID archive/delete batches.

use super::Shared;
use super::git;
use super::lists::publish;
use super::store::Store;
use brigadier_core::{check_id, session_dir};
use serde_json::{Value, json};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock, mpsc};
use std::thread;

/// Bounded worker pool for `"run"`, `"git"`, `"mention"`, `"paths"`, and `"search"` so bursts
/// never spawn hundreds of OS threads.
pub(super) fn run_op(job: impl FnOnce() + Send + 'static) {
    type Job = Box<dyn FnOnce() + Send>;
    static POOL: OnceLock<mpsc::Sender<Job>> = OnceLock::new();
    let tx = POOL.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<Job>();
        let rx = Arc::new(Mutex::new(rx));
        for _ in 0..24 {
            let rx = rx.clone();
            thread::spawn(move || {
                loop {
                    let job = rx.lock().unwrap().recv();
                    match job {
                        Ok(job) => job(),
                        Err(_) => break,
                    }
                }
            });
        }
        tx
    });
    let _ = tx.send(Box::new(job));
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
            let rows = || state.lock().unwrap().rows.values().cloned().collect();
            brigadier::computer::test(data, args, &rows)
                .unwrap_or_else(|e| json!({"ok": false, "error": e.to_string()}))
        }
        Some("remote") => super::remote::cli(data, args),
        Some(cmd) if routed.contains(&cmd) => run(),
        _ => json!({"ok": false, "error": format!("not routed: {args:?}")}),
    };
    // A project's, a space's or a folder's change goes out before its reply, so the app's pending
    // row can leave as the reply lands [D30]. Before the first pass, that pass sends it.
    let ready = state.lock().unwrap().ready;
    if ready
        && args
            .first()
            .is_some_and(|c| matches!(c.as_str(), "projects" | "space" | "folder"))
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
