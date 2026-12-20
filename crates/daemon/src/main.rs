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
//! With `"side": true` it's a second one beside it, a note's chat, ended the same way.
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
//! replaces an older one (`replace_older`). A packaged app starts it with `--install` (`install`), as
//! a launchd job of its own, so an update's restart leaves it and every session running [D60, D606];
//! a real Quit stops it last (`brigadier quit`).
//! While it runs it keeps the Mac awake as `brigadier awake` says: off, while a session works, or
//! always (`awake`) [D30, D36], and with the lid closed too when set (`lid`) [D333].
//!
//! With Allow connections on, it runs the phone gateway (`remote`).

use brigadier::index::Index;
use brigadier_core::{awake_mode, data_dir, host::accounts, projects};
use brigadier_frames::{lock_held, take_lock, wire};
use lists::publish;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::io::{self, Write};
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
mod prs;
mod remote;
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
    waiting: Option<Value>,
    /// Takes a list with sessions not folded yet.
    partial: bool,
}

#[derive(Default)]
struct State {
    n: u64,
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
    /// Each new chat's model and effort as last sent, by project id, "" for no project's.
    picks: brigadier_core::picks::Picks,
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
    for (key, value) in brigadier_core::adapters::setup::long_paths() {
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
    if install {
        return install::install_and_exec(&data);
    }
    // The kernel frees this lock however a daemon dies, so whoever holds it owns the socket and the
    // index, and two daemons starting together can't replace each other's.
    let lock = data.join("daemon.lock");
    let mut awake = awake::Awake::default();
    let _lock = match take_lock(&lock)? {
        Some(held) => held,
        None if replace_older(&data, &mut awake)? => match take_lock(&lock)? {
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
    brigadier::computer::started(&data);
    brigadier::sim::started(&data);
    brigadier::voice::started(&data);
    // Terminals nothing holds any more, from a cleanup cut short [repo D35].
    let _ = brigadier::run(&data, &["terminal".into(), "sweep".into()]);
    let _ = brigadier::run(&data, &["shell".into(), "settle".into()]);
    // Each project keeps its own browser profile and GitHub account: one with none gets them [D631, D769].
    if let Err(e) = projects::to_default_profile(&data, None) {
        eprintln!("brigadierd: projects: {e}");
    }
    accounts::read_ahead(data.clone());
    git::auto_fetch(data.clone());
    brigadier::clean::startup(data.clone());
    brigadier_core::agent::budget::spawn_daemon(&SHUTDOWN);
    let mut index = Index::open(&data, false)?;
    let listener = wire::bind(&data.join("daemon.sock"))?;
    let state = Shared::default();
    let store = Arc::new(store::Store::default());
    prs::watch(data.clone(), state.clone());
    {
        let (state, data, store) = (state.clone(), data.clone(), store.clone());
        thread::spawn(move || {
            for (conn, stream) in (0u64..).zip(listener.incoming().flatten()) {
                let (state, data, store) = (state.clone(), data.clone(), store.clone());
                // A client that drops mid-handshake or mid-frame only ends its own connection.
                thread::spawn(move || ops::serve(stream, conn, &state, &data, &store, None));
            }
        });
    }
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
    // Saves each session's thread as its turns end, and at start every one not saved yet, the
    // first time once [D503]: in the background, at the lowest priority, so it never holds up
    // a live turn or the app.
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
                    brigadier::computer::gone(id);
                    brigadier::browser::gone(id);
                    brigadier::sim::removed(&data, id);
                    brigadier::rename::auto::gone(id);
                }
                let lid = Some(lid.shown(&data));
                publish(&state, &data, rows, gone, lid, Some(index.behind))
            }
            Err(e) => eprintln!("brigadierd: {e}"),
        }
        // The passes below take a row missing for a session gone: they wait for every row, as the
        // app's do, and the next pass carries on at once. A stop skips them.
        if index.behind || SHUTDOWN.load(Ordering::Relaxed) {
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
    lid.shutdown(&data);
    awake.set(false);
    brigadier::voice::stop_helper();
    Ok(())
}

/// An app update starts its daemon while the old one still runs. Stops the running one if its build
/// number is lower, and says whether it did. A daemon from before build numbers (no `build` in its
/// hello or refusal) counts as older. A refusal alone is never a reason, and a daemon that doesn't
/// answer or is the same build (Intel's aside) or newer stays, so two app copies never replace
/// each other's.
fn replace_older(data: &Path, awake: &mut awake::Awake) -> io::Result<bool> {
    let Some((pid, build)) = answering(data)? else {
        return Ok(false);
    };
    if !install::outdated(pid, build) {
        install::stays(data, pid, build);
        return Ok(false);
    }
    // The old one may hold the Mac awake: hold first, until this one's first pass decides.
    if awake_mode(data) != "off" || brigadier_core::overnight::any_night(data) {
        awake.hold_confirmed();
    }
    stop(data, pid);
    Ok(true)
}

/// The pid and build (none before build numbers) of the daemon answering on the socket, if one does.
fn answering(data: &Path) -> io::Result<Option<(i32, Option<u64>)>> {
    // A daemon starting up doesn't answer, an elevated one's user can't be told: leave either be.
    let Ok(mut stream) = wire::connect_socket(&data.join("daemon.sock")) else {
        return Ok(None);
    };
    if !wire::same_user(&stream).unwrap_or(false) {
        return Ok(None);
    }
    // The kernel names the listener, whatever version it is.
    let pid = wire::peer_pid(&stream).unwrap_or(0);
    if pid <= 0 {
        return Ok(None);
    }
    stream.set_read_timeout(Some(HANDSHAKE_TIMEOUT))?;
    stream.write_all(&PROTOCOL_VERSION.to_be_bytes())?;
    let Some(first) = wire::read_frame(&mut stream)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
    else {
        return Ok(None);
    };
    Ok(Some((pid, first["build"].as_u64())))
}

#[cfg(unix)]
fn lock_still_ours(path: &Path, ours: Option<(u64, u64)>) -> bool {
    use std::os::unix::fs::MetadataExt;
    let Some(ours) = ours else {
        return true;
    };
    fs::metadata(path).ok().map(|m| (m.dev(), m.ino())) == Some(ours)
}

/// Stops the daemon `pid`, harder if it doesn't let go of its lock.
fn stop(data: &Path, pid: i32) {
    let lock = data.join("daemon.lock");
    let start = brigadier_frames::procs::info(pid).map_or(0, |p| p.start_us);
    for kill in [false, true] {
        match kill {
            true => brigadier_frames::procs::kill_checked(pid, start),
            false => brigadier_frames::procs::term_checked(pid, start),
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        while lock_held(&lock) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        if !lock_held(&lock) {
            break;
        }
    }
}
