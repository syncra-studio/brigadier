//! `brigadierd`: the app's one way to every host [D40, D60]. It keeps the session list from the
//! logs (`index.db`, off the write path [D67]), sweeps what dead hosts left running, and routes the
//! app's commands to the hosts. Killing it leaves every host working: they never depend on it.
//!
//! Its protocol is its own (the hosts keep theirs): the 4-byte version, a hello, then JSON frames.
//! `{"id", "op": "subscribe"}` answers `{"re", "n", "rows", "projects", "lid"}`, the lists at N, and
//! then pushes `{"n": N+1, "rows", "gone", "projects", "projects_gone", "lid"}`, `{"n": N+2, …}` in
//! order, each naming what changed by id [D40, D71]; `lid` comes whole (`Lid::shown`). A client that
//! sees a gap subscribes again for a fresh snapshot; a new connection always starts with one.
//! While a pass is cut short with sessions not folded yet (a rebuild's), the lists say `indexing`
//! and only a subscribe with `"partial": true` is answered: the others wait for every row.
//!
//! `{"id", "op": "thread", "session"}` answers `{"re", "ok", "n", "session"}`, the session's thread
//! (`item.ts`) at N, and then pushes `{"thread", "n": N+1, "items", "turns", "work"}`, each replacing
//! what it names by id [D40, D64, D65]. One thread per connection: a new request ends the last.
//! With `"side": true` it's a second one beside it, a note's chat, and with a name there one more by
//! that name, a session of a split; each is ended the same way.
//! `{"id", "op": "peek", "session"}` answers the same snapshot and follows nothing, so a session the
//! pointer is on opens at once while the open thread stays followed [D477].
//! The snapshot holds only the newest whole turns, about 2k rows, and `before`: the `n` of its
//! first row, or null when nothing is older; with `"from"` and `"to"` (`n`s) it reaches back to
//! row `from`'s turn and ends before row `to`, the rows a view opened again held, `after` naming
//! the first not sent. `{"id", "op": "thread_older", "session", "before"}`
//! answers `{"re", "ok", "items", "turns", "work", "before", "after"}`, the page before that
//! [D97, D98]; with `"after"` instead, the page from that row on down. `{"id", "op":
//! "thread_around", "session", "n"}` answers the same shape for the whole turns around row `n`,
//! an island find goes to, `before` and `after` naming the rows not sent on each side [D503].
//! `{"id", "op": "thread_find", "session", "before", "query", "limit"}` answers `{"re", "ok",
//! "matches": [{"n", "count"}], "more"}`: find in the conversation, for the rows not loaded [D470].
//! Threads are folded from each session's saved thread (`store`), saved as turns end [D503].
//!
//! `{"id", "op": "git", "session" | "project"}` follows that checkout's status the same way: a
//! snapshot, then what changed by path (see `git`) [D71].
//!
//! `{"id", "op": "terminal", "session"}` streams a sign-in's terminal (see `term`); `keys` and
//! `resize` go to its host, named by the terminal's spawn id [D45].
//!
//! The app starts one at every launch: it leaves at once if this build or a newer one runs, and
//! replaces an older one (`replace`). A packaged app starts it with `--install` (`install`), as
//! a launchd job of its own, so an update's restart leaves it and every session running [D60, D606];
//! a real Quit stops it last (`brigadier quit`): till then it starts no turn and takes no new
//! connection, and none starts beside it.
//! While it runs it keeps the Mac awake as `brigadier awake` says: off, while a session works, or
//! always (`awake`) [D30, D36], and with the lid closed too when set (`lid`) [D333].
//!
//! With Allow connections on, it runs the phone gateway (`remote`).

use brigadier::index::Index;
use brigadier_core::{data_dir, host::accounts, projects};
use brigadier_frames::{take_lock, wire};
use lists::publish;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::io;
#[cfg(unix)]
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use std::{fs, thread};

mod awake;
mod caller;
mod check;
mod git;
mod install;
mod lists;
mod logging;
mod ops;
mod ops_run;
mod pace;
mod prs;
mod remote;
mod replace;
mod reset;
mod store;
mod switch;
mod term;
mod watch;

const PROTOCOL_VERSION: u32 = wire::DAEMON_PROTOCOL;
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
// shortcut: polls every log's size each tick (about 10k stats a second at 10k sessions); move to
// kqueue if that shows up in a profile.
const TICK: Duration = Duration::from_millis(500);
/// How often the sessions at rest are looked at too: what no file of theirs says, and the retry of
/// what was cut short or failed.
const FULL: Duration = Duration::from_secs(5);

struct Sub {
    out: Sender<String>,
    /// The subscribe request still waiting for the first list.
    waiting: Option<(Value, Option<String>)>,
    /// Takes a list with sessions not folded yet.
    partial: bool,
    window: Arc<pace::Window>,
}

#[derive(Default)]
struct State {
    n: u64,
    history: lists::History,
    ready: bool,
    /// The rows lack sessions not folded yet.
    indexing: bool,
    rows: BTreeMap<String, Value>,
    projects: BTreeMap<String, Value>,
    /// The spaces and folders as last sent, and what marks the rows and projects.
    spaces: brigadier_core::spaces::Saved,
    lid: Value,
    /// When the accounts as kept last changed (`usage::stamp`).
    usage: u64,
    /// When `routing.json` last changed (`routing::stamp`).
    routing: u64,
    /// When a kept pull requests search last changed (`host::pulls_stamp`).
    pulls: u64,
    /// Each new chat's model and effort as last sent, by project id, "" for no project's.
    picks: brigadier_core::picks::Picks,
    /// The files the above were last read from, as they were then.
    read: lists::Read,
    subs: HashMap<u64, Sub>,
}

type Shared = Arc<Mutex<State>>;

/// One thread's panic never takes the others down with it.
pub(crate) fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Asked to end: the main loop does, after its pass, woken at once through `WAKE`, a pipe.
static SHUTDOWN: AtomicBool = AtomicBool::new(false);
#[cfg(unix)]
static WAKE: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(-1);

/// Only a store and a write: nothing else is safe in a signal handler.
#[cfg(unix)]
extern "C" fn shut_down(_: libc::c_int) {
    SHUTDOWN.store(true, Ordering::Relaxed);
    unsafe { libc::write(WAKE.load(Ordering::Relaxed), [0u8].as_ptr().cast(), 1) };
}

fn main() -> io::Result<()> {
    // Started from an agent's shell, it and all it starts are still nobody's: no session's mark or
    // grant goes on. No thread runs yet.
    for key in [brigadier_core::agent::SESSION, brigadier_core::agent::GRANT] {
        unsafe { std::env::remove_var(key) };
    }
    // The install's, read once as this started; not for what it starts [O134].
    #[cfg(target_os = "macos")]
    unsafe {
        std::env::remove_var(install::LARGE_CACHE)
    };
    // The git it runs itself takes Windows' long paths too.
    #[cfg(windows)]
    brigadier_frames::win::private_handles();
    #[cfg(windows)]
    for (key, value) in brigadier_frames::system::long_paths() {
        unsafe { std::env::set_var(key, value) };
    }
    // Before the data folder: an ignored argument started a daemon replacing the live one [D950].
    let args: Vec<String> = std::env::args().skip(1).collect();
    let usage = "usage: brigadierd [--install | --version | --help]";
    let install = match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        [] => false,
        ["--install"] => true,
        ["--version" | "-V"] => {
            println!(
                "brigadierd {} (build {})",
                env!("CARGO_PKG_VERSION"),
                wire::build()
            );
            return Ok(());
        }
        ["--help" | "-h"] => {
            println!("{usage}");
            return Ok(());
        }
        _ => {
            eprintln!("{usage}");
            std::process::exit(2);
        }
    };
    let data = data_dir();
    fs::create_dir_all(&data)?;
    #[cfg(unix)]
    fs::set_permissions(&data, std::os::unix::fs::PermissionsExt::from_mode(0o700))?;
    // An app opened again while its last Quit still runs asks again till that's over: this one would
    // be stopped with the rest.
    if brigadier::owner::quitting(&data) {
        return Ok(());
    }
    if install {
        return install::install_and_exec(&data);
    }
    // The kernel frees this lock however a daemon dies, so whoever holds it owns the socket and the
    // index, and two daemons starting together can't replace each other's.
    let lock = data.join("daemon.lock");
    let mut awake = awake::Awake::default();
    let _lock = match take_lock(&lock)? {
        Some(held) => held,
        None if replace::replace_older(&data, &mut awake)? => match take_lock(&lock)? {
            Some(held) => held,
            None => return Ok(()),
        },
        None => return Ok(()),
    };
    #[cfg(unix)]
    let lock_id = {
        use std::os::unix::fs::MetadataExt;
        _lock.metadata().ok().map(|m| (m.dev(), m.ino()))
    };
    // Bound before the sweeps below, whose time it saves: a window's link waits here, answered once they're done.
    let listener = wire::bind(&data.join("daemon.sock"))?;
    brigadier_core::os::set_daemon_mode(true);
    #[cfg(unix)]
    let mut stderr = fs::File::from(std::os::fd::AsFd::as_fd(&io::stderr()).try_clone_to_owned()?);
    #[cfg(unix)]
    let _stamped = logging::stamp(&stderr);
    // Its stderr is append-only there, so the log is cut through its own handle; a daemon started
    // by hand still runs when there's none to open.
    #[cfg(windows)]
    let mut stderr = logging::cutter(&data.join("daemon.log")).or_else(|_| {
        std::os::windows::io::AsHandle::as_handle(&io::stderr())
            .try_clone_to_owned()
            .map(fs::File::from)
    })?;
    // Sleep a daemon that died, or a reboot, left disabled for the lid [D333].
    brigadier_core::lid::recover(&data);
    let mut lid = brigadier_core::lid::Lid::default();
    // Before a delete or archive cut short takes the folder a Replace all cut short left files in.
    brigadier_core::git::recover::sweep(&data);
    brigadier_core::worktrees::sweep(&data);
    brigadier::rewind::sweep(&data);
    brigadier::queue::started(&data);
    brigadier::computer::started(&data);
    brigadier::sim::started(&data);
    brigadier::voice::started(&data);
    brigadier::offer::started(&data);
    // Terminals nothing holds any more, from a cleanup cut short [repo D35].
    let _ = brigadier::run(&data, &["terminal".into(), "sweep".into()]);
    let _ = brigadier::run(&data, &["shell".into(), "settle".into()]);
    // Once: the picks an older build copied into each project go, so it follows its space.
    if let Err(e) = projects::split(&data) {
        eprintln!("brigadierd: projects: {e}");
    }
    // A split's tab closed as the last one stopped leaves it before the first list.
    let _ = brigadier_core::spaces::settle(&data);
    accounts::read_ahead(data.clone());
    git::auto_fetch(data.clone());
    brigadier::clean::startup(data.clone());
    for a in brigadier_core::adapters::all() {
        a.tidy(&data, &SHUTDOWN);
    }
    brigadier_core::agent::budget::spawn_daemon(&SHUTDOWN);
    let state = Shared::default();
    let store = Arc::new(store::Store::default());
    prs::watch(data.clone(), state.clone());
    {
        let (state, data, store) = (state.clone(), data.clone(), store.clone());
        thread::spawn(move || {
            for (conn, stream) in (0u64..).zip(listener.incoming().flatten()) {
                // Dropped, an app opened again waits for its own daemon.
                if brigadier::owner::quitting(&data) {
                    continue;
                }
                let (state, data, store) = (state.clone(), data.clone(), store.clone());
                // A client that drops mid-handshake or mid-frame only ends its own connection.
                thread::spawn(move || ops::serve(stream, conn, &state, &data, &store, None));
            }
        });
    }
    // After the accept thread: the open thread and what the user asks don't wait for it, only the list does.
    let mut index = Index::open(&data, false)?;
    {
        let (state, data, store) = (state.clone(), data.clone(), store.clone());
        let (rows, projects) = (state.clone(), state.clone());
        remote::host(remote::Host {
            serve: Box::new(move |stream, conn, device| {
                let _ = ops::serve(stream, conn, &state, &data, &store, Some(device));
            }),
            row: Box::new(move |id| crate::lock(&rows).rows.get(id).cloned()),
            project: Box::new(move |p| crate::lock(&projects).projects.get(p).cloned()),
        });
    }
    // Saves threads at turn ends and startup, lowest priority: a live turn never waits [D503].
    let (ended, queue) = std::sync::mpsc::channel::<String>();
    {
        let (data, store) = (data.clone(), store.clone());
        thread::spawn(move || {
            #[cfg(target_os = "macos")]
            unsafe {
                libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_BACKGROUND, 0)
            };
            // Linux's nice is per thread.
            #[cfg(target_os = "linux")]
            unsafe {
                libc::setpriority(libc::PRIO_PROCESS, libc::gettid() as libc::id_t, 19)
            };
            for id in queue {
                store.catch_up(&data, &id);
                // glibc keeps what a catch-up freed (a first save's whole thread) otherwise
                // (proposed, O134).
                #[cfg(all(target_os = "linux", target_env = "gnu"))]
                unsafe {
                    libc::malloc_trim(0)
                };
            }
        });
    }
    let mut ends = HashMap::new();
    // The limit each session was last looked at for, by its item count and the switching settings:
    // once per limit, and again when a setting or the accounts change [D51].
    let mut seen: HashMap<String, Value> = HashMap::new();
    let mut finished: HashMap<String, u64> = HashMap::new();
    let mut changed = 0;
    let mut full: Option<Instant> = None;
    let mut remote = remote::Remote::default();
    #[cfg(unix)]
    {
        let (mut woken, wake) = io::pipe()?;
        WAKE.store(std::os::fd::IntoRawFd::into_raw_fd(wake), Ordering::Relaxed);
        thread::spawn(move || {
            io::Read::read_exact(&mut woken, &mut [0]).map(|()| brigadier::queue::wake::now())
        });
        for sig in [libc::SIGTERM, libc::SIGINT] {
            unsafe { libc::signal(sig, shut_down as *const () as libc::sighandler_t) };
        }
    }
    while !SHUTDOWN.load(Ordering::Relaxed) {
        if let Err(e) = logging::trim(&mut stderr) {
            eprintln!("brigadierd: stderr log: {e}");
        }
        // A pass cut short goes on with the sessions it didn't reach, which have no entry yet, so
        // they're looked at at rest or not; a full one comes once it caught up.
        let all = !index.behind && full.is_none_or(|at| at.elapsed() >= FULL);
        // Exit if our data dir / `daemon.lock` was removed or replaced by another daemon so an
        // unreachable daemon never spins in the background.
        #[cfg(unix)]
        if all && !lock_still_ours(&lock, lock_id) {
            eprintln!("brigadierd: daemon.lock removed or replaced; exiting");
            break;
        }
        let looked = brigadier_frames::log::now_ms();
        match index.sync_with(all, &mut switch::Hooks::new(&data)) {
            Ok((rows, gone)) => {
                // A full pass is done once it looked at every session.
                if all && !index.behind {
                    full = Some(Instant::now());
                }
                for row in &rows {
                    let id = row["id"].as_str().unwrap_or("");
                    // A summary turn's end too, for its checks and queue, not as a turn of the user's.
                    let end = json!([row["finished"], row["summarized"]]);
                    let (running, at) = (row["running"] == true, row["archived"].as_u64());
                    let was = ends.insert(id.to_string(), (end.clone(), running, at));
                    if at.is_some() && was.as_ref().is_none_or(|w| w.2.is_none()) {
                        brigadier::sim::archived(&data, id);
                        // It leaves its split; at the start they were settled already.
                        if was.is_some() {
                            let _ = brigadier_core::spaces::settle(&data);
                        }
                    }
                    let turn_ended = brigadier::browser::row_seen(row, was.as_ref(), &end, looked);
                    if turn_ended {
                        // On daemon startup (`was.is_none()`), skip already-archived sessions that
                        // have no cached `thread/` folder to remove so we avoid a startup storm.
                        let skip_archived = was.is_none()
                            && at.is_some()
                            && !brigadier_core::session_dir(&data, id)
                                .join("thread")
                                .exists();
                        if !skip_archived {
                            let _ = ended.send(id.into());
                        }
                        // Not on a running row's first sight: a new worker may already hold the
                        // computer or a tab [D907].
                        if was.is_some() || !running {
                            let finished = row["finished"].as_u64().unwrap_or(0);
                            brigadier::computer::turn_ended(id, finished);
                            brigadier::sim::turn_ended(&data, id, running);
                        }
                        check::turn_ended(&data, row, was.as_ref(), looked);
                    } else if !running && was.is_some_and(|w| w.1) {
                        // A host that died wrote no finish: its devices go all the same.
                        brigadier::sim::turn_ended(&data, id, false);
                    }
                }
                for id in &gone {
                    let dir = brigadier_core::session_dir(&data, id);
                    ends.remove(id);
                    seen.remove(id);
                    finished.remove(id);
                    store.evict(id);
                    git::drop_under_async(&dir);
                    switch::evict(id);
                    prs::evict(id);
                    brigadier_core::kept::evict(&dir);
                    brigadier_core::fold::evict_history(&dir);
                    brigadier::evict_freed(id);
                    brigadier::cards::gone(id);
                    brigadier::computer::gone(id);
                    brigadier::sim::removed(&data, id);
                    brigadier::rename::auto::gone(id);
                }
                let lid = Some(lid.shown(&data));
                publish(&state, &data, rows, gone.clone(), lid, Some(index.behind));
                // After the list: the app drops a deleted chat's tabs before it's told to close them.
                for id in &gone {
                    brigadier::browser::gone(id);
                }
            }
            Err(e) => eprintln!("brigadierd: {e}"),
        }
        // The passes below take a row missing for a session gone: they wait for every row, as the
        // app's do, and the next pass carries on at once. A stop skips them.
        if index.behind || SHUTDOWN.load(Ordering::Relaxed) {
            continue;
        }
        // Nor do they start a turn, or a host, the quit already went past.
        if brigadier::owner::quitting(&data) {
            changed = brigadier::queue::wake::changed(changed, TICK);
            continue;
        }
        switch::auto_switch(&data, &index.rows, &mut seen);
        // A switch begun shows at once, one that failed tells its limit, whatever the log says.
        let again = switch::again();
        if !again.is_empty() {
            index.touch(&again);
            brigadier::queue::wake::now();
        }
        switch::rebirth(&data, &index.rows);
        switch::reconnect(&data, &index.rows);
        reset::at_reset(&data, &index.rows);
        brigadier::sweep_warm(&data);
        brigadier::rewind::ends(&data, &index.rows, &mut finished);
        brigadier::archives(&data, &index.rows);
        brigadier::queue::drain(&data, &index.rows, switch::going);
        brigadier::control::repeats(&data, &index.rows);
        brigadier::cards::left_up(&data, &index.rows);
        brigadier::control::hush(&data, &index.rows);
        brigadier::control::unchecked(&data, &index.rows);
        brigadier::workers::pass(&data, &index.rows, &index.looked);
        brigadier::routing::pass(&data, &index.rows);
        brigadier::usage::pass(&data, &index.rows);
        brigadier::usage::keep(&data, &index.rows);
        brigadier::peers::pass(&data, &index.rows);
        brigadier::signin::pass(&data);
        brigadier::overnight::pass(&data, &index.rows);
        brigadier::schedules::pass(&data);
        brigadier::schedules::tidy(&data, &index.rows);
        brigadier::schedules::limits(&data, &index.rows);
        // A failed pass keeps its folded rows.
        let on = awake::wanted(&data, &index.rows);
        // The phone's Keep this Mac awake holds too, apart from the setting (remote design §4.6).
        awake.set(on || remote::awake(&data));
        remote.pass(&data, &index.rows);
        lid.set(&data, on && brigadier_core::lid::wanted(&data));
        changed = brigadier::queue::wake::changed(changed, TICK);
    }
    brigadier_core::agent::budget::stop_daemon();
    lid.shutdown(&data);
    awake.set(false);
    brigadier::voice::stop_helper();
    Ok(())
}

#[cfg(unix)]
fn lock_still_ours(path: &Path, ours: Option<(u64, u64)>) -> bool {
    use std::os::unix::fs::MetadataExt;
    let Some(ours) = ours else {
        return true;
    };
    fs::metadata(path).ok().map(|m| (m.dev(), m.ino())) == Some(ours)
}
