//! `brigadierd`: the app's one way to every host [D40, D60]. It keeps the session list from the
//! logs (`index.db`, off the write path [D67]), sweeps what dead hosts left running, and routes the
//! app's commands to the hosts. Killing it leaves every host working: they never depend on it.
//!
//! Its protocol is its own (the hosts keep theirs): the 4-byte version, a hello, then JSON frames.
//! `{"id", "op": "subscribe"}` answers `{"re", "n", "rows", "projects", "lid"}`, the lists at N, and
//! then pushes `{"n": N+1, "rows", "gone", "projects", "projects_gone", "lid"}`, `{"n": N+2, …}` in
//! order, each naming what changed by id [D40, D71]; `lid` comes whole (`Lid::shown`). A client that
//! sees a gap subscribes again for a fresh snapshot; a new connection always starts with one.
//!
//! `{"id", "op": "thread", "session"}` answers `{"re", "ok", "n", "session"}`, the session's thread
//! (`item.ts`) at N, and then pushes `{"thread", "n": N+1, "items", "turns", "work"}`, each replacing
//! what it names by id [D40, D64, D65]. One thread per connection: a new request ends the last.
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
//! a launchd job of its own, so quitting the app leaves it and every session running [D60, D606].
//! While it runs it keeps the Mac awake as `brigadier awake` says: off, while a session works, or
//! always (`awake`) [D30, D36], and with the lid closed too when set (`lid`) [D333].
//!
//! With Allow connections on, it runs the phone gateway (`remote`).

use brigadier::index::Index;
use brigadier_core::{awake_mode, data_dir};
use brigadier_core::{host::accounts, projects};
use brigadier_frames::{lock_held, take_lock, wire};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::{self, Write};
use std::path::Path;
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

mod awake;
mod caller;
mod check;
mod git;
mod install;
mod logging;
mod ops;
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
}

#[derive(Default)]
struct State {
    n: u64,
    ready: bool,
    rows: BTreeMap<String, Value>,
    projects: BTreeMap<String, Value>,
    lid: Value,
    subs: HashMap<u64, Sub>,
}

type Shared = Arc<Mutex<State>>;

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
    let mut stderr = fs::File::from(std::os::fd::AsFd::as_fd(&io::stderr()).try_clone_to_owned()?);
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
    // Terminals nothing holds any more, from a cleanup cut short [repo D35].
    let _ = brigadier::run(&data, &["terminal".into(), "sweep".into()]);
    let _ = brigadier::run(&data, &["shell".into(), "settle".into()]);
    // Each project keeps its own browser profile and GitHub account: one with none gets them [D631, D769].
    if let Err(e) = projects::to_default_profile(&data, None) {
        eprintln!("brigadierd: projects: {e}");
    }
    accounts::read_ahead(data.clone());
    git::auto_fetch(data.clone());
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
            row: Box::new(move |id| rows.lock().unwrap().rows.get(id).cloned()),
            project: Box::new(move |p| projects.lock().unwrap().projects.contains_key(p)),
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
    loop {
        if let Err(e) = logging::trim(&mut stderr) {
            eprintln!("brigadierd: stderr log: {e}");
        }
        let all = full.is_none_or(|at| at.elapsed() >= FULL);
        let looked = brigadier_frames::log::now_ms();
        match index.sync(all) {
            Ok((rows, gone)) => {
                if all {
                    full = Some(Instant::now());
                }
                for row in &rows {
                    let id = row["id"].as_str().unwrap_or("");
                    // A summary turn's end too, for its checks and queue, not as a turn of the user's.
                    let end = json!([row["finished"], row["summarized"]]);
                    let (running, at) = (row["running"] == true, row["archived"].as_u64());
                    let was = ends.insert(id.to_string(), (end.clone(), running, at));
                    let turn_ended = brigadier::browser::row_seen(row, was.as_ref(), &end, looked);
                    if turn_ended {
                        let _ = ended.send(id.into());
                        // Not on a running row's first sight: a new worker may already hold the
                        // computer or a tab [D907].
                        if was.is_some() || !running {
                            let finished = row["finished"].as_u64().unwrap_or(0);
                            brigadier::computer::turn_ended(id, finished);
                        }
                        check::turn_ended(&data, id);
                    }
                }
                for id in &gone {
                    ends.remove(id);
                    brigadier::browser::gone(id);
                }
                publish(&state, &data, rows, gone, Some(lid.shown(&data)))
            }
            Err(e) => eprintln!("brigadierd: {e}"),
        }
        switch::auto_switch(&data, &index.rows, &mut seen);
        // A switch begun shows at once, one that failed tells its limit, whatever the log says.
        let again: Vec<Value> = (switch::again().iter())
            .filter_map(|id| index.rows.get(id).cloned())
            .collect();
        if !again.is_empty() {
            publish(&state, &data, again, vec![], None);
        }
        switch::rebirth(&data, &index.rows);
        switch::reconnect(&data, &index.rows);
        reset::at_reset(&data, &index.rows);
        brigadier::rewind::ends(&data, &index.rows, &mut finished);
        brigadier::archives(&data, &index.rows);
        brigadier::queue::drain(&data, &index.rows);
        brigadier::control::repeats(&data, &index.rows);
        brigadier::cards::left_up(&data, &index.rows);
        brigadier::control::hush(&data, &index.rows);
        brigadier::control::unchecked(&data, &index.rows);
        brigadier::workers::pass(&data, &index.rows, &index.looked);
        brigadier::usage::pass(&data, &index.rows);
        brigadier::peers::pass(&data, &index.rows);
        brigadier::signin::pass(&data);
        brigadier::overnight::pass(&data, &index.rows);
        // A failed pass keeps its folded rows.
        let on = awake::wanted(&data, &index.rows);
        // The phone's Keep this Mac awake holds too, apart from the setting (remote design §4.6).
        awake.set(on || remote::awake(&data));
        remote.pass(&data, &index.rows);
        lid.set(&data, on && brigadier_core::lid::wanted(&data));
        changed = brigadier::queue::wake::changed(changed, TICK);
    }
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

/// Applies one pass's changes, and the projects' (read under the lock, so two readers never send
/// them out of order) and the lid's (none: as it was), as update N+1 and sends it, in order, to every
/// subscriber. Requests that came before the first pass get their snapshot now.
// shortcut: reads `projects.json` every pass, a small file (proposed); stat it first if many
// projects ever make that show in a profile.
fn publish(
    state: &Shared,
    data: &Path,
    mut rows: Vec<Value>,
    gone: Vec<String>,
    lid: Option<Value>,
) {
    switch::hold(data, &mut rows);
    let mut s = state.lock().unwrap();
    let (mut projects, mut projects_gone) = (vec![], vec![]);
    match projects::list(data) {
        Ok(list) => {
            let shown = |p: projects::Project| {
                let mut shown = json!(p);
                shown["github"] = accounts::known(data, &p);
                (p.id, shown)
            };
            let list: BTreeMap<String, Value> = list.into_iter().map(shown).collect();
            // One just added, by the app or a CLI, or whose account was cleared, finds its account [D631].
            for p in list
                .values()
                .filter(|p| s.ready && p["github_account"].is_null())
            {
                let old = s.projects.get(p["id"].as_str().unwrap_or(""));
                if old.is_none_or(|o| o["folder"] != p["folder"] || !o["github_account"].is_null())
                {
                    accounts::find_behind(data, p["id"].as_str().unwrap_or(""));
                }
            }
            projects_gone = s
                .projects
                .keys()
                .filter(|id| !list.contains_key(*id))
                .cloned()
                .collect();
            projects = list
                .iter()
                .filter(|(id, p)| s.projects.get(*id) != Some(p))
                .map(|(_, p)| p.clone())
                .collect();
            s.projects = list;
        }
        // A damaged file keeps the last list it read.
        Err(e) => eprintln!("brigadierd: projects: {e}"),
    }
    // A turn's start or end reads its session's checkout again [D48]: `running` is whether the fold
    // has a turn open, and `finished` moves at each end, so a turn begun and ended within one pass
    // still counts.
    let turned: Vec<&str> = (rows.iter())
        .filter(|row| {
            let old = s.rows.get(row["id"].as_str().unwrap_or(""));
            old.is_none_or(|old| {
                old["running"] != row["running"] || old["finished"] != row["finished"]
            })
        })
        .filter_map(|row| row["id"].as_str())
        .collect();
    git::turned(data, &turned);
    // A row first seen now is read as the watch's first anyway: marking it would read it twice.
    let seen: Vec<&str> = (turned.iter().copied())
        .filter(|id| s.rows.contains_key(*id))
        .collect();
    prs::turned(&seen);
    let delta = !rows.is_empty()
        || !gone.is_empty()
        || !projects.is_empty()
        || !projects_gone.is_empty()
        || lid.as_ref().is_some_and(|lid| s.lid != *lid);
    if let Some(lid) = lid {
        s.lid = lid;
    }
    for row in &rows {
        s.rows
            .insert(row["id"].as_str().unwrap_or("").into(), row.clone());
    }
    for id in &gone {
        s.rows.remove(id);
    }
    s.n += delta as u64;
    s.ready = true;
    let State {
        n,
        rows: all,
        projects: all_projects,
        lid,
        subs,
        ..
    } = &mut *s;
    let update = json!({"n": *n, "rows": rows, "gone": gone, "projects": projects,
        "projects_gone": projects_gone, "lid": lid});
    let update = update.to_string();
    subs.retain(|_, sub| match sub.waiting.take() {
        Some(re) => sub
            .out
            .send(snapshot(&re, *n, all, all_projects, lid))
            .is_ok(),
        None => !delta || sub.out.send(update.clone()).is_ok(),
    });
}

fn snapshot(
    re: &Value,
    n: u64,
    rows: &BTreeMap<String, Value>,
    projects: &BTreeMap<String, Value>,
    lid: &Value,
) -> String {
    let (rows, projects) = (rows.values(), projects.values());
    json!({"re": re, "n": n, "rows": rows.collect::<Vec<_>>(), "projects": projects.collect::<Vec<_>>(), "lid": lid})
        .to_string()
}
