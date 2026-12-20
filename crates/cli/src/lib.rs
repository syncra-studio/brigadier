//! The commands every client shares: the `brigadier` CLI and drills, and the daemon that is the
//! app's one way to every host. Each command answers one JSON value.

mod a2ui;
mod accounts;
pub mod agent;
pub mod archived;
mod attach;
pub mod browser;
pub mod cards;
pub mod check;
mod chips;
pub mod clean;
mod command;
mod commands;
mod commit;
pub mod computer;
pub mod control;
mod download;
mod feedback;
mod fork;
mod git;
mod help;
mod host;
pub mod index;
mod labels;
mod last;
pub mod mcp;
pub mod mention;
mod models;
pub mod mods;
pub mod offer;
mod out;
mod outcomes;
pub mod overnight;
pub mod owner;
mod panel;
pub mod peers;
mod pins;
mod plugins;
pub mod preview;
pub mod queue;
pub mod relay;
mod rename;
pub mod rewind;
pub mod routing;
pub mod schedules;
mod send;
use send::send;
mod sessions;
pub use sessions::freed::{archives, evict as evict_freed};
mod settings;
mod setup;
mod side;
pub mod signin;
pub mod sim;
mod spaces;
mod start;
mod storage;
mod switching;
mod tabs;
pub mod usage;
pub mod voice;
pub mod workers;
pub use brigadier_core::title;
/// This process is the CLI, gone once it answers: what it would wait for on a thread gets a
/// process of its own (a `!` command's end).
pub static ALONE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

use attach::book::unsent;
use brigadier_core::{self as core, adapters, fold};
use brigadier_frames::{log, procs};
pub use help::USAGE;
use serde_json::{Value, json};
use std::fs;
use std::io::{self, Write};
use std::path::Path;

fn flag<'a>(args: &'a [String], name: &str) -> Option<&'a str> {
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1))
        .map(String::as_str)
}

/// A message's `--parts`: the composer's draft as its JSON, chips and files; Null for plain text [D109].
/// Opens a file, folder or URL with its default app: `open` on macOS, `xdg-open` on Linux.
#[cfg(unix)]
pub(crate) fn open(target: impl AsRef<std::ffi::OsStr>) -> io::Result<std::process::ExitStatus> {
    let opener = if cfg!(target_os = "linux") {
        "xdg-open"
    } else {
        "open"
    };
    std::process::Command::new(opener).arg(target).status()
}

/// What [`reveal`] shows things in, as each system names it.
pub(crate) const FILE_MANAGER: &str = if cfg!(windows) {
    "File Explorer"
} else if cfg!(target_os = "macos") {
    "Finder"
} else {
    "the file manager"
};

/// Shows a file or folder in the file manager, selected in its folder.
/// shortcut: Linux opens the folder it's in without selecting it; use the file manager's D-Bus
/// ShowItems if users miss it.
#[cfg(unix)]
pub(crate) fn reveal(path: impl AsRef<Path>) -> io::Result<std::process::ExitStatus> {
    let path = path.as_ref();
    if cfg!(target_os = "linux") {
        return open(path.parent().unwrap_or(path));
    }
    std::process::Command::new("open")
        .arg("-R")
        .arg(path)
        .status()
}

/// Opens it with its default app, through the shell as Explorer does.
#[cfg(windows)]
pub(crate) fn open(target: impl AsRef<std::ffi::OsStr>) -> io::Result<std::process::ExitStatus> {
    shell_open(target.as_ref(), None)
}

/// Explorer, its folder open and it selected.
#[cfg(windows)]
pub(crate) fn reveal(path: impl AsRef<Path>) -> io::Result<std::process::ExitStatus> {
    let select = format!("/select,\"{}\"", path.as_ref().display());
    shell_open("explorer.exe".as_ref(), Some(select.as_ref()))
}

#[cfg(windows)]
fn shell_open(
    file: &std::ffi::OsStr,
    args: Option<&std::ffi::OsStr>,
) -> io::Result<std::process::ExitStatus> {
    use brigadier_frames::win::wide;
    use std::os::windows::process::ExitStatusExt;
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    let (verb, file, args) = (wide("open"), wide(file), args.map(wide));
    let args = args.as_ref().map_or(std::ptr::null(), |a| a.as_ptr());
    let null = std::ptr::null();
    // SW_SHOWNORMAL; above 32 is success.
    let done = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            file.as_ptr(),
            args,
            null,
            1,
        )
    };
    Ok(std::process::ExitStatus::from_raw(u32::from(
        done as isize <= 32,
    )))
}

pub(crate) fn parts(args: &[String]) -> io::Result<Value> {
    flag(args, "--parts").map_or(Ok(Value::Null), |p| Ok(serde_json::from_str(p)?))
}

fn has(args: &[String], name: &str) -> bool {
    args.iter().any(|a| a == name)
}

fn arg(args: &[String], i: usize) -> io::Result<&str> {
    args.get(i)
        .map(String::as_str)
        .ok_or_else(|| io::Error::other(USAGE))
}

fn call_fn<'a>(data: &'a Path, id: &'a str) -> impl Fn(Value) -> io::Result<Value> + 'a {
    move |req| owner::call(data, id, req)
}

/// The child the owner holds right now, if any. An owner that doesn't answer reads as none.
fn child(data: &Path, id: &str) -> core::Running {
    let ping = owner::call(data, id, json!({"op": "ping"})).ok()?;
    ping["child"].as_i64()?;
    Some(ping["spawn"].as_u64().unwrap_or(0))
}

fn status_of(data: &Path, id: &str, all: &[procs::Proc]) -> io::Result<Value> {
    let dir = core::session_dir(data, id);
    let f = core::fold(&dir, true)?;
    let live = fold::live(&f.fold, owner::state_in(data, id, all), &dir, all);
    let mut s = fold::status(&f.fold, &live);
    s["id"] = id.into();
    Ok(s)
}

pub use a2ui::resolve_input as a2ui_input;
pub use attach::book::kept_op;
pub use attach::note::own as own_notes;
pub use attach::slot::forget_device;
pub use out::{heard, mask_json};
pub use relay::mockup::Watch as MockupWatch;
pub use relay::mockup::started as mockups_started;
pub use settings::choices as setting_choices;
pub use side::kept as side_kept;
use start::start;
pub use start::sweep_warm;
pub use switching::{retryable, switch_settings, wants};
pub use tabs::phone as phone_tabs;
pub use tabs::terminal::holders as terminal_holders;

/// Home's unsent words have no session to live in; this can't be a session id.
const HOME_DRAFT: &str = "@home";

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let cmd = args.first().map(String::as_str).unwrap_or("");
    // Every session id this command names, checked before any path is built from it [D706].
    let ids = match cmd {
        "status" | "up" | "archive" => &args[1..],
        "a2ui" => args.get(2..3).unwrap_or_default(),
        "index" | "awake" | "settings" | "agents" | "setup" | "profile" | "projects" | "forges"
        | "accounts" | "switching" | "models" | "title" | "feedback" | "git" | "source"
        | "panel" | "routing" | "plugins" | "mods" | "browser" | "computer" | "terminal"
        | "storage" | "voice" | "sim" | "pins" | "schedule" | "space" | "folder" | "pick" => {
            &[][..]
        }
        _ => &args[1.min(args.len())..2.min(args.len())],
    };
    let home = matches!(cmd, "draft" | "tabs" | "attach" | "note" | "commands");
    // `host @`: the Code Review page, which names no folder [D159].
    let page = cmd == "host" && args.get(1).is_some_and(|a| a == core::host::REVIEW);
    let checked = |a: &&String| {
        *a != "--all"
            && !(cmd == "archive"
                && (*a == "--check" || *a == "--lossless" || a.starts_with("--named=")))
            && !(home && *a == HOME_DRAFT)
            && !page
    };
    for id in ids.iter().filter(checked) {
        let bare = id
            .strip_prefix("@home:")
            .filter(|_| matches!(cmd, "tabs" | "draft"));
        core::check_id(bare.unwrap_or(id))?;
    }
    // A paired device's own draft and files, its slot named last, by the daemon alone [D51].
    if let [rest @ .., slot, device] = args
        && slot == "--slot"
    {
        return attach::slot::run(data, rest, device);
    }
    match cmd {
        // A new chat from Home's draft (`--home`) is kept in its book until it settles [C65].
        "start" => match attach::book::opt(args, "--home") {
            Some(key) if key == HOME_DRAFT || key.starts_with("@home:") => {
                start::from_home(data, args, key)
            }
            Some(_) => Err(io::Error::other(USAGE)),
            None => start(data, args),
        },
        "warm" => start::warm(data, args),
        "send" => {
            let dir = core::session_dir(data, arg(args, 1)?);
            attach::book::going(&attach::book::Place::Session(dir, None), args, |a| {
                send(data, a)
            })
        }
        // The user saw the session up to `at`, the end time its row showed; it only moves on [D173].
        "seen" => {
            let (id, at) = (arg(args, 1)?, arg(args, 2)?);
            let at: u64 = at
                .parse()
                .map_err(|_| io::Error::other(format!("bad time {at:?}")))?;
            core::load(data, id)?;
            let dir = core::session_dir(data, id);
            // Mark unread: seen up to the end before its last, so that last one is news again.
            if has(args, "--unread") {
                core::write_atomic(&dir.join("seen"), at.to_string().as_bytes())?;
                return Ok(json!({"ok": true, "at": index::touched(&dir)}));
            }
            core::host::opened(&dir)?;
            let old: u64 = fs::read_to_string(dir.join("seen"))
                .ok()
                .and_then(|s| s.trim().parse().ok())
                .unwrap_or(0);
            if at > old {
                core::write_atomic(&dir.join("seen"), at.to_string().as_bytes())?;
            }
            Ok(json!({"ok": true, "at": index::touched(&dir)}))
        }
        // The user's own marks, one small file each in the session's folder [D185, D186]. Each
        // answers the folder's time after the write: the row that shows it has `touched` as late.
        // `pin --at` and `place` are a drag's: the place it was let go in its list, a sort key as
        // the list's own (pin time, last send). A place holds until the next send moves it up.
        "rename" | "pin" | "place" | "join" | "snooze" => {
            let id = arg(args, 1)?;
            let mut spec = core::load(data, id)?;
            let dir = core::session_dir(data, id);
            let key = |at: &str| {
                at.parse::<u64>()
                    .map_err(|_| io::Error::other(format!("bad place {at:?}")))
            };
            match args[0].as_str() {
                "rename" => return rename::run(data, args),
                "pin" if has(args, "--off") => remove(&dir.join("pinned"))?,
                "pin" => {
                    let at = flag(args, "--at")
                        .map(key)
                        .transpose()?
                        .unwrap_or_else(log::now_ms);
                    core::write_atomic(&dir.join("pinned"), at.to_string().as_bytes())?
                }
                "place" if has(args, "--off") => remove(&dir.join("placed"))?,
                // Out of the Inbox's way till `until` (ms), or back now [snooze].
                "snooze" if has(args, "--off") => remove(&dir.join("snoozed"))?,
                "snooze" => core::write_atomic(
                    &dir.join("snoozed"),
                    key(arg(args, 2)?)?.to_string().as_bytes(),
                )?,
                "place" => {
                    let at = key(arg(args, 2)?)?;
                    core::write_atomic(
                        &dir.join("placed"),
                        format!("{at} {}", log::now_ms()).as_bytes(),
                    )?
                }
                // A chat, with no checkout of its own, joins a project; a session in a repo stays in its own.
                _ => {
                    let project = core::projects::get(data, arg(args, 2)?)?;
                    if Path::new(&spec.cwd) != dir.join("scratch") {
                        return Err(io::Error::other(
                            "It works in its own repository, so it stays in its project.",
                        ));
                    }
                    spec.project = Some(project.id);
                    core::write_atomic(
                        &dir.join("session.json"),
                        serde_json::to_string_pretty(&spec)?.as_bytes(),
                    )?;
                    // Out of a folder that no longer takes it.
                    let _ = core::spaces::settle(data);
                }
            }
            Ok(json!({"ok": true, "at": index::touched(&dir)}))
        }
        "label" => labels::run(data, args),
        "draft" if matches!(arg(args, 2), Ok("retry" | "adopt" | "drop")) => {
            let place = attach::place(data, arg(args, 1)?, None)?;
            attach::book::ops(&place, args, |a| match a[0].as_str() {
                "send" => send(data, a),
                "start" => start(data, a),
                _ => queue::run(data, a),
            })
        }
        "draft" => attach::kept(data, args, None),
        "attach" | "note" => attach::run(data, args, None),
        "command" => command::run(data, args),
        "commands" => commands::run(data, args),
        "status" => {
            let all = procs::all();
            let ids: Vec<String> = if has(args, "--all") {
                core::sessions(data)
            } else {
                args[1..].to_vec()
            };
            let mut stdout = io::stdout().lock();
            for id in &ids {
                let s = status_of(data, id, &all)
                    .unwrap_or_else(|e| json!({"id": id, "ok": false, "error": e.to_string()}));
                if !heard(writeln!(stdout, "{s}"))? {
                    break;
                }
            }
            Ok(Value::Null)
        }
        "quit" if has(args, "--check") => Ok(sessions::quit_check(data)),
        "quit" => Ok(sessions::quit(data)),
        "stop" => queue::stop(data, arg(args, 1)?, "user", None).inspect(|_| {
            workers::still(data, &args[1]);
            if let Some(l) = workers::link(data, &args[1]) {
                workers::stop_review(data, &l.parent, &args[1], "user");
            }
        }),
        "workers" => workers::run(data, args),
        "peers" => peers::run(data, args),
        "rewind" => rewind::run(data, args),
        "fork" => fork::run(data, args),
        "side" => side::run(data, args),
        "tabs" | "terminal" | "shell" => tabs::run(data, args),
        "browser" => browser::run(data, args),
        "computer" => computer::run(data, args),
        "sim" => sim::run(data, args),
        "voice" => voice::run(data, args),
        "mods" => mods::run(data, args),
        "chips" => chips::run(data, args),
        "queue" if args.get(2).is_some_and(|a| a == "add") => {
            let dir = core::session_dir(data, arg(args, 1)?);
            attach::book::going(&attach::book::Place::Session(dir, None), args, |a| {
                queue::run(data, a)
            })
        }
        "queue" => queue::run(data, args),
        "recover" => {
            let id = arg(args, 1)?;
            let reply = queue::recover(data, id, false)?;
            // Its agent's reply to what it sent is waited for here, with no lock held [D66].
            let cid = reply["cid"].as_str().unwrap_or("").to_string();
            Ok(core::applied(&core::session_dir(data, id), &cid, reply))
        }
        "archive" | "restore" | "delete" | "jobs" | "audit" => sessions::run(data, args),
        "feedback" => feedback::run(data, args),
        "title" => rename::title(data, args),
        "level" => control::level(data, args),
        "overnight" => overnight::run(data, args),
        "answer" => control::answer(data, args),
        "a2ui" => a2ui::app(data, args),
        "up" => (args[1..].iter())
            .try_for_each(|id| owner::ensure(data, &core::load(data, id)?))
            .map(|()| json!({"ok": true})),
        "mockup" => relay::mockup::app(data, args),
        "owner" => Ok(
            json!({"pid": owner::pid(data, arg(args, 1)?), "state": format!("{:?}", owner::state(data, arg(args, 1)?))}),
        ),
        "read" => out::read(data, arg(args, 1)?, args),
        // (proposed) A diagnostic: the thread the app draws, from the same fold [D64, D65].
        "thread" => {
            let id = arg(args, 1)?;
            let spec = core::load(data, id)?;
            let mut saved = core::thread::Saved::default();
            // A visible setup marker guarantees SPAWNED is logged before this read starts.
            let setup = core::worktrees::setup_state(&spec.dir, true);
            saved.advance(&spec.dir, false)?;
            let mut thread = saved.thread;
            let f = thread.status_fold();
            let live = fold::live(f, owner::state(data, id), &spec.dir, &procs::all());
            if thread.running() && fold::status(f, &live)["state"] == "interrupted" {
                thread.interrupt(log::now_ms());
            }
            thread.sync_setup(setup, live.child.is_some());
            Ok(thread.session(id, "", None, None))
        }
        "index" => index::rebuild(data, has(args, "--cold")),
        "git" => git::run(data, args),
        "source" => git::source(data, args),
        "panel" => panel::run(data, args),
        "host" => host::run(data, args),
        "agents" | "setup" | "profile" | "projects" | "forges" => setup::run(data, args),
        "settings" => settings::run(data, args),
        "routing" => routing::run(data, args),
        "plugins" => plugins::run(data, args),
        "pins" => pins::run(data, args),
        "space" | "folder" => spaces::run(data, args),
        "schedule" => schedules::run(data, args),
        "models" | "set" => models::run(data, args),
        "pick" => models::pick(data, args),
        "accounts" | "switching" | "switch" | "rebirth" | "reconnect" => accounts::run(data, args),
        "reset" => accounts::run(data, args),
        "awake" => settings::awake(data, args),
        "storage" => storage::run(data, args),
        "transcript" => {
            let id = arg(args, 1)?;
            let spec = core::load(data, id)?;
            // A tool may be announced at start and again at its end: count it once, by id. Ids are
            // only unique within a turn (a backend may number them afresh per process).
            let (mut texts, mut turn, mut tools) = (0u64, 0u64, std::collections::BTreeSet::new());
            core::read(&spec.dir, |i| match i["kind"].as_str() {
                Some("text") => texts += 1,
                Some("turn_start") => turn += 1,
                // A subagent's own steps are in its own transcript, not the parent's.
                Some("tool") if i["parent"].is_null() => {
                    tools.insert((turn, i["id"].as_str().unwrap_or("").to_string()));
                }
                _ => {}
            })?;
            let tools = tools.len();
            let f = core::fold(&spec.dir, true)?;
            let theirs: Vec<Value> = f
                .fold
                .resume
                .iter()
                .filter_map(|(b, r)| {
                    adapters::get(b)?
                        .transcript(&spec, r)
                        .map(|(x, t)| json!({"backend": b, "texts": x, "tools": t}))
                })
                .collect();
            Ok(json!({"ok": true, "ours": {"texts": texts, "tools": tools}, "theirs": theirs}))
        }
        "help" | "--help" | "-h" => Ok(json!({"ok": true, "text": USAGE})),
        "" => Err(io::Error::other(USAGE)),
        _ => Err(io::Error::other(format!(
            "`brigadier {cmd}` isn't a command. `brigadier help` lists them."
        ))),
    }
}

/// Removes a file that may already be gone.
fn remove(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}
