//! The daemon's op table: one connection's handshake, then each request routed by its op.

use super::caller;
use super::git;
use super::lists::snapshot;
use super::ops_run::{run_command, run_op};
use super::store::Store;
use super::watch::{self, Shown};
use super::{PROTOCOL_VERSION, Shared, Sub, WRITE_TIMEOUT, lock, term};
use brigadier::index;
use brigadier_core::check_id;
use brigadier_frames::wire;
use serde_json::{Value, json};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, mpsc};
use std::{process, thread};

/// The commands the app runs: those that reach a host, and providers and onboarding [D45]. The
/// rest of the CLI prints to stdout or never returns.
const ROUTED: [&str; 68] = [
    // Computer use [D913], Simulators, Voice [D151], Warm [D202], and routed CLI verbs.
    "computer",
    "sim",
    "voice",
    "mods",
    "plugins",
    "browser",
    "mockup",
    "attach",
    "note",
    "command",
    "commands",
    "start",
    "warm",
    "peers",
    "seen",
    "rename",
    "pin",
    "snooze",
    "pins",
    "space",
    "folder",
    "schedule",
    "place",
    "join",
    "label",
    "send",
    "draw",
    "stop",
    "answer",
    "level",
    "overnight",
    "recover",
    "archive",
    "restore",
    "delete",
    "agents",
    "setup",
    "forges",
    "profile",
    "settings",
    "awake",
    "storage",
    "projects",
    "accounts",
    "switching",
    "switch",
    "rebirth",
    "reconnect",
    "models",
    "pick",
    "routing",
    "set",
    "queue",
    "draft",
    "title",
    "feedback",
    "side",
    "tabs",
    "terminal",
    "shell",
    "chips",
    "rewind",
    "panel",
    "source",
    "fork",
    "host",
    "workers",
    "jobs",
];

pub(super) fn serve(
    mut stream: wire::Stream,
    conn: u64,
    state: &Shared,
    data: &Path,
    store: &Arc<Store>,
    phone: Option<super::remote::Device>,
) -> io::Result<()> {
    let version = match wire::admit(&mut stream)? {
        Ok(version) => version,
        Err(why) => {
            let refused = json!({"status": "refused", "error": why});
            return wire::write_frame(&mut stream, &refused.to_string());
        }
    };
    let caller = match phone {
        Some(device) => caller::Caller::Remote(device),
        None => caller::of(&stream, data),
    };
    let here = Arc::new(AtomicBool::new(true));
    let peer = wire::peer_pid(&stream).unwrap_or(0);
    if version != PROTOCOL_VERSION {
        let refused = json!({"status": "refused", "error": format!("protocol version mismatch: daemon speaks {PROTOCOL_VERSION}, client sent {version}"), "build": wire::build()});
        return wire::write_frame(&mut stream, &refused.to_string());
    }
    // One writer per connection. Device frames have a separate limit for each view before
    // entering this queue, and are skipped here when that view needs to catch up.
    let (out, queue) = mpsc::channel::<String>();
    let mut writer = stream.try_clone()?;
    writer.set_write_timeout(Some(WRITE_TIMEOUT))?;
    thread::spawn(move || {
        for line in queue {
            let wrote = brigadier::sim::live::write_queued(&line, |frame| {
                wire::write_frame(&mut writer, frame)
            });
            if wrote.is_err() {
                break;
            }
        }
        let _ = writer.shutdown(std::net::Shutdown::Both);
    });
    // Bumped to end this connection's thread watch: a new request, or the connection closing.
    let watching = Arc::new(AtomicU64::new(0));
    // The same for each terminal this connection streams, by its id, and the bytes of it the app has
    // drawn: every open terminal tab streams at once [D315].
    let terms: term::Streams = Arc::default();
    // The same for the checkout this connection watches.
    let gitting = Arc::new(AtomicU64::new(0));
    // The thread this connection watches, by session, for its older pages.
    let shown: Shown = Arc::default();
    // A second thread followed beside it (`"side": true`): a note's chat, while its page keeps the session's open.
    let side = Arc::new(AtomicU64::new(0));
    let side_shown: Shown = Arc::default();
    let hello = json!({"status": "running", "pid": process::id(), "version": env!("CARGO_PKG_VERSION"), "build": wire::build()});
    let _ = out.send(hello.to_string());
    while let Ok(text) = wire::read_frame(&mut stream) {
        let req: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        let re = req["id"].clone();
        // A session's proxy asking for a server's token: its host's pid alone is answered.
        if req["op"] == "upstream" && !matches!(caller, caller::Caller::Remote(_)) {
            let data = PathBuf::from(data);
            run_op(re, &out, move |re, out| {
                let mut reply = brigadier::signin::upstream(&data, peer, &req);
                reply["re"] = re;
                let _ = out.send(reply.to_string());
            });
            continue;
        }
        if caller::serve(&caller, &req, &out, data, state, &here) {
            continue;
        }
        match req["op"].as_str().unwrap_or("") {
            "subscribe" => {
                let mut s = lock(state);
                // The app's sidebar takes the rows as they're folded; the rest wait for every one.
                let partial = req["partial"] == true;
                let ready = s.ready && (partial || !s.indexing);
                if ready {
                    let _ = out.send(snapshot(&re, &s));
                }
                let waiting = (!ready).then_some(re);
                s.subs.insert(
                    conn,
                    Sub {
                        out: out.clone(),
                        waiting,
                        partial,
                    },
                );
            }
            "thread_unwatch" => {
                let (watching, shown) = match req["side"] == true {
                    true => (&side, &side_shown),
                    false => (&watching, &shown),
                };
                watching.fetch_add(1, Ordering::SeqCst);
                *lock(shown) = None;
                let _ = out.send(json!({"re": re, "ok": true}).to_string());
            }
            // A peek is the same snapshot with nothing followed after it, so the open thread stays watched.
            op @ ("thread" | "peek") => {
                let follow = op == "thread";
                let (watching, shown) = match req["side"] == true {
                    true => (&side, &side_shown),
                    false => (&watching, &shown),
                };
                let id = req["session"].as_str().unwrap_or("").to_string();
                let title = lock(state)
                    .rows
                    .get(&id)
                    .map_or(Value::Null, |r| r["title"].clone());
                let reach = (req["from"].as_u64(), req["to"].as_u64());
                let mine = if follow {
                    watching.fetch_add(1, Ordering::SeqCst) + 1
                } else {
                    0
                };
                let (out, data) = (out.clone(), PathBuf::from(data));
                let (watching, shown, store) = (watching.clone(), shown.clone(), store.clone());
                thread::spawn(move || {
                    watch::watch(
                        &data,
                        &id,
                        title,
                        reach,
                        re,
                        &out,
                        follow.then_some(mine),
                        &watching,
                        &shown,
                        &store,
                    )
                });
            }
            // Read from the watched thread under its lock, so no update to a row in the page
            // overtakes it. A saved row that can't be read fails the read; the watch then has the
            // client ask for a fresh thread.
            op @ ("thread_older" | "thread_around" | "thread_find") => {
                let id = req["session"].as_str().unwrap_or("");
                // The open thread's, or the side chat's followed beside it.
                let held = |shown: &Shown| {
                    let held = lock(shown);
                    held.as_ref()
                        .filter(|(s, _)| s == id)
                        .map(|(_, t)| t.clone())
                };
                let thread = held(&shown).or_else(|| held(&side_shown));
                // Off the connection's reads: a find reads the whole thread. Answered under the lock.
                let (op, id, data) = (op.to_string(), id.to_string(), PathBuf::from(data));
                run_op(re, &out, move |re, out| {
                    let mut locked = thread.as_ref().map(|t| lock(t));
                    let n = |key: &str| req[key].as_u64();
                    let mut reply = match &mut locked {
                        Some(saved) => {
                            let thread = &mut saved.thread;
                            let found = match op.as_str() {
                                "thread_older" => {
                                    thread.older(n("before").unwrap_or(0), n("after"))
                                }
                                "thread_around" => thread.around(n("n").unwrap_or(0)),
                                _ => {
                                    let res = thread.find(
                                        n("before").unwrap_or(0),
                                        req["query"].as_str().unwrap_or(""),
                                        n("limit").unwrap_or(250) as usize,
                                    );
                                    // Release historical rows loaded by read_all so daemon RAM stays bounded.
                                    let keep_from = thread.items.len().saturating_sub(2000);
                                    thread.items.unload_before(keep_from);
                                    res
                                }
                            };
                            match thread.items.broken() {
                                true => json!({"ok": false, "error": "read"}),
                                false => found,
                            }
                        }
                        None => json!({"ok": false, "error": "not_watching"}),
                    };
                    brigadier::made::live(&data, &id, &mut reply);
                    reply["re"] = re;
                    if reply["ok"].is_null() {
                        reply["ok"] = true.into();
                    }
                    let _ = out.send(reply.to_string());
                });
            }
            // `{"op": "terminal", "session", "stop": true}` ends the stream without a new one.
            "terminal" => {
                let id = req["session"].as_str().unwrap_or("").to_string();
                let entry = lock(&terms).entry(id.clone()).or_default().clone();
                let mine = entry.0.fetch_add(1, Ordering::SeqCst) + 1;
                if req["stop"] != true {
                    let (out, data) = (out.clone(), PathBuf::from(data));
                    thread::spawn(move || {
                        term::watch(&data, &id, re, &out, mine, &entry.0, &entry.1)
                    });
                }
            }
            // The Device tab's live view (brigadier::sim::live): `stop` ends it.
            "sim_watch" => match req["stop"] == true {
                true => {
                    brigadier::sim::live::unwatch(conn, req["watch"].as_str().unwrap_or(""));
                    let _ = out.send(json!({"re": re, "ok": true}).to_string());
                }
                false => {
                    use brigadier::sim::live::{self, WatchRequest};

                    let device = req["device"].as_str().unwrap_or("").to_string();
                    let side = req["side"].as_u64().map(|n| n as u32);
                    let native = match caller {
                        caller::Caller::App => req["native"].as_str().map(String::from),
                        _ => None,
                    };
                    let again = req["again"] == true;
                    let session = req["session"].as_str().map(String::from);
                    let (out, data) = (out.clone(), PathBuf::from(data));
                    thread::spawn(move || {
                        let request = WatchRequest {
                            device: &device,
                            side,
                            native,
                            again,
                            session,
                        };
                        live::watch(&data, conn, request, re, out)
                    });
                }
            },
            "sim_devices" | "sim_boot" | "sim_launch" | "sim_control" | "sim_create"
            | "sim_delete" | "sim_shape" | "sim_elements" | "sim_quit" => {
                let (out, data) = (out.clone(), PathBuf::from(data));
                // Own thread, not the pool: a boot can hold one for a minute.
                thread::spawn(move || {
                    use brigadier::sim::{control, live, pointing, shape};
                    let session = req["session"].as_str().unwrap_or("");
                    let device = req["device"].as_str().unwrap_or("");
                    let op = req["op"].as_str().unwrap_or("");
                    let mut reply = match op {
                        "sim_boot" => control::boot(&data, session, device),
                        "sim_launch" => live::launch(&data, conn, &req),
                        "sim_control" => control::control(&data, &req),
                        "sim_create" => control::create(&data, &req),
                        "sim_delete" => control::delete(&data, &req),
                        "sim_shape" => shape::shape(&data, device),
                        "sim_quit" => brigadier::sim::quit(&data),
                        "sim_elements" => {
                            pointing(&data, device, req["turn"].as_u64().unwrap_or(0))
                        }
                        _ => live::devices(&data, Some(session).filter(|s| !s.is_empty())),
                    };
                    reply["re"] = re;
                    let _ = out.send(reply.to_string());
                });
            }
            // Where device views live, per session; each page hears the others' changes.
            "sim_views" => brigadier::sim::views::views(data, conn, &req, &out),
            // In order on this connection, so a drag's moves never pass its down.
            "sim_input" => {
                let mut reply = brigadier::sim::live::input(conn, &req);
                reply["re"] = re;
                let _ = out.send(reply.to_string());
            }
            "git" => {
                let mine = gitting.fetch_add(1, Ordering::SeqCst) + 1;
                let (data, gitting) = (PathBuf::from(data), gitting.clone());
                run_op(re, &out, move |_, out| {
                    git::subscribe(&data, conn, &req, out, mine, &gitting)
                });
            }
            "git_unwatch" => {
                gitting.fetch_add(1, Ordering::SeqCst);
                git::leave(conn);
                let _ = out.send(json!({"re": re, "ok": true}).to_string());
            }
            // This connection's page runs the agents' browser calls, pushed as `{"browser": …}` [D516].
            "browser" => {
                brigadier::browser::page(conn, out.clone(), req["chat"].as_str().unwrap_or(""));
                let _ = out.send(json!({"re": re, "ok": true}).to_string());
            }
            // Brigadier Computer Use, connected out: the driver's calls go to it, its answers come back [D913].
            "computer_helper" => brigadier::computer::helper(data, conn, out.clone(), peer),
            "computer_reply" => brigadier::computer::reply(conn, req["reply"].clone()),
            "git_refresh" => {
                git::refresh(conn);
                if let Some(id) = req["session"].as_str().filter(|id| check_id(id).is_ok()) {
                    super::prs::changed(data, id);
                }
                let _ = out.send(json!({"re": re, "ok": true}).to_string());
            }
            "term_ack" => {
                if let Some(entry) = lock(&terms).get(req["term"].as_str().unwrap_or("")) {
                    entry
                        .1
                        .fetch_add(req["bytes"].as_u64().unwrap_or(0), Ordering::SeqCst);
                }
            }
            // Answered in order on this connection, so keys never pass each other.
            "keys" | "resize" => {
                let id = req["session"].as_str().unwrap_or("");
                let mut call = req.clone();
                call.as_object_mut()
                    .map(|o| (o.remove("id"), o.remove("session")));
                let mut reply = match check_id(id) {
                    Ok(()) => brigadier::owner::call(data, id, call)
                        .unwrap_or_else(|e| json!({"ok": false, "error": e.to_string()})),
                    Err(e) => json!({"ok": false, "error": e.to_string()}),
                };
                reply["re"] = re;
                let _ = out.send(reply.to_string());
            }
            // Settings › Archived's list, from the rows this daemon holds [D2014].
            "archived" => {
                let (rows, projects) = {
                    let s = lock(state);
                    (s.rows.clone(), s.projects.clone())
                };
                let mut reply = brigadier::archived::list(data, &rows, &projects, &req);
                reply["re"] = re;
                let _ = out.send(reply.to_string());
            }
            // What the user sees in a session now, told to its agent with their next message.
            "focus_set" => {
                let id = req["session"].as_str().filter(|id| check_id(id).is_ok());
                let dir = id.map(|id| brigadier_core::session_dir(data, id));
                let ok = dir.filter(|d| d.is_dir()).is_some_and(|d| {
                    brigadier_core::message::context::set(&d, req["focus"].clone()).is_ok()
                });
                let _ = out.send(json!({"re": re, "ok": ok}).to_string());
            }
            // The composer's `@` menu, from the rows this daemon holds [D2010].
            "mention" => {
                let rows = lock(state).rows.clone();
                let data = PathBuf::from(data);
                // A big checkout's listing takes a moment: never hold up this connection's reads.
                run_op(re, &out, move |re, out| {
                    let mut reply = brigadier::mention::run(&data, &rows, &req);
                    reply["re"] = re;
                    let _ = out.send(reply.to_string());
                });
            }
            // Which of an answer's path-like words are the checkout's files and folders [D251].
            "paths" => {
                let data = PathBuf::from(data);
                // A phone's, by its own rules [D115]; the desktop's as it always was.
                let phone = match &caller {
                    caller::Caller::Remote(device) => Some(device.id()),
                    _ => None,
                };
                run_op(re, &out, move |re, out| {
                    let mut reply = match phone {
                        Some(device) => super::remote::paths(&data, &device, &req),
                        None => brigadier::mention::paths(&data, &req),
                    };
                    reply["re"] = re;
                    let _ = out.send(reply.to_string());
                });
            }
            "search" => {
                let q = req["q"].as_str().unwrap_or("").to_string();
                let data = PathBuf::from(data);
                // Off the connection read loop so rapid Cmd+K typing never stalls other ops.
                run_op(re, &out, move |re, out| {
                    let reply = match index::search(&data, &q, req["live"] == true) {
                        Ok(hits) => json!({"re": re, "ok": true, "hits": hits}),
                        Err(e) => json!({"re": re, "ok": false, "error": e.to_string()}),
                    };
                    let _ = out.send(reply.to_string());
                });
            }
            "run" => {
                let args: Vec<String> = req["args"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|a| a.as_str().map(String::from))
                    .collect();
                let (data, state, store) = (PathBuf::from(data), state.clone(), store.clone());
                let cmd = args.first().cloned().unwrap_or_default();
                // A start waits for its host to answer: never hold up this connection's reads.
                run_command(&cmd, re, &out, move |re, out| {
                    let mut reply = super::ops_run::execute(&data, &args, &state, &store, &ROUTED);
                    reply["re"] = re;
                    let _ = out.send(reply.to_string());
                });
            }
            other => {
                let error =
                    json!({"re": re, "ok": false, "error": format!("unknown op {other:?}")});
                let _ = out.send(error.to_string());
            }
        }
    }
    here.store(false, Ordering::SeqCst);
    watching.fetch_add(1, Ordering::SeqCst);
    side.fetch_add(1, Ordering::SeqCst);
    for entry in lock(&terms).values() {
        entry.0.fetch_add(1, Ordering::SeqCst);
    }
    gitting.fetch_add(1, Ordering::SeqCst);
    git::leave(conn);
    brigadier::browser::leave(conn);
    brigadier::computer::leave(data, conn);
    brigadier::sim::live::leave(data, conn);
    lock(state).subs.remove(&conn);
    Ok(())
}
