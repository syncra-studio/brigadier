//! `brigadier preview`: one dev server or test app per worktree and name. A start of one that runs
//! hands it back; a restart ends the old one first. It runs here, in the agent's own shell and at
//! its level, never in the daemon, so it isn't on `brigadier`'s grant [D3023]. Started with the
//! session's mark under its agent, it's the session's; it ends as its worker's task does.

mod copy;
mod memory;
mod pages;
mod share;

use brigadier_core::{self as core, agent::SESSION};
use brigadier_frames::{procs, spawn};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs::{self, File, OpenOptions};
use std::io;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub(crate) use copy::end_all;
pub(crate) use memory::critical;
use pages::url;
pub(crate) use pages::{Served, given, recorded, serves, serving};
pub(crate) use share::{daemon, holds_stale, release_held, release_stale};

pub const HELP: &str = "brigadier preview [--all] [--json]
brigadier preview <name> [--restart] [--front] [--keychain] [--json] [-- <command>]
brigadier preview <name> --stop | --release

Runs a dev server or test app as your worktree's one <name> (web, app, api…), in the background.
If it already runs, you get that one back: its URL, log and owner, never a second copy. --restart
stops it, waits till it's gone, then starts <command>, else its last, on the same data; --stop stops
it and deletes its data; with neither and no command, it says how it is. Alone, it lists your
previews and the ones other sessions run in your worktree (and a worker's lead's running ones):
name, running or not, URL, owner and log; --all adds every session's running ones.
Workers share their lead's running test copy in turn instead of starting a second copy (except mockup
workers). Run `brigadier preview <name>` to take a turn on your lead's running copy, and `--release`
when done (or it frees when your turn ends); only the lead starts, restarts or stops its copy.
It gets a free port of its own in $PORT, and its own BRIGADIER_DATA; quote the command so its
$PORT is the preview's: brigadier preview web -- 'pnpm dev --port $PORT'. Its output goes to its
log. It stops when your task ends, and its BRIGADIER_DATA goes with it.
A test copy of Brigadier stays behind your windows unless your shell sets BRIGADIER_BEHIND; --front
shows it in front. --keychain gives it a throwaway keychain (BRIGADIER_KEYCHAIN) for its secrets.
Stop what you started by its pid, --restart or --stop, never pkill/killall by name: that hits the
user's own Brigadier and apps too (macOS pkill reads options after the pattern as more patterns).
Your session's ports are $BRIGADIER_PORT to +9, other sessions' others: use them for any you pin.";

/// TERM, then this long before the KILL.
const GRACE: Duration = Duration::from_secs(5);
/// How long a start waits for its server to answer or print its address.
const UP: Duration = Duration::from_secs(10);

#[derive(Serialize, Deserialize)]
struct Preview {
    pid: i32,
    start_us: u64,
    port: u16,
    command: String,
    log: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cwd: Option<PathBuf>,
}

/// The call with what follows `preview`.
pub fn run(args: &[String]) -> Value {
    match go(args) {
        Ok(v) => v,
        Err(e) => json!({"ok": false, "error": e.to_string()}),
    }
}

fn go(args: &[String]) -> io::Result<Value> {
    let dir = std::env::var_os(SESSION).map(PathBuf::from);
    match dir.filter(|d| d.join("session.json").exists()) {
        Some(dir) => {
            // It runs on the worktree's build output: once that's copied in [D56].
            let wait = |at: &Path| core::worktree_setup::copied(at, Duration::from_secs(1800));
            let _ = std::env::current_dir().is_ok_and(|here| wait(&here)) || wait(&dir);
            hold(&dir, args)
        }
        None if args.iter().any(|a| a == "--help") => Ok(json!({"ok": true, "text": HELP})),
        None => Err(io::Error::other(
            "`brigadier preview` runs only in a session's shell.",
        )),
    }
}

/// The call for session folder `dir`: its agent's, or Brigadier's own for a mockup's worker [mockup-rebuild D8].
pub(crate) fn hold(dir: &Path, args: &[String]) -> io::Result<Value> {
    hold_in(dir, args, None, None)
}

/// The call, its command on `login`'s PATH when given (the daemon has only the system's).
pub(crate) fn hold_on(dir: &Path, args: &[String], login: Option<&str>) -> io::Result<Value> {
    hold_in(dir, args, login, None)
}

/// The call, optionally on `login`'s PATH and in working folder `cwd`.
pub(crate) fn hold_in(
    dir: &Path,
    args: &[String],
    login: Option<&str>,
    cwd: Option<&Path>,
) -> io::Result<Value> {
    let (flags, command) = match args.iter().position(|a| a == "--") {
        Some(i) => (
            &args[..i],
            crate::workers::brief::shell_line(&args[i + 1..]),
        ),
        None => (args, String::new()),
    };
    let has = |f: &str| flags.iter().any(|a| a == f);
    if has("--help") {
        return Ok(json!({"ok": true, "text": HELP}));
    }
    // Alone: this worktree's previews, yours and other sessions', each how it is [D23].
    if command.is_empty() && flags.iter().all(|f| f == "--json" || f == "--all") {
        let mut v = list(dir, has("--all"));
        if has("--json")
            && let Some(v) = v.as_object_mut()
        {
            v.remove("text");
        }
        return Ok(v);
    }
    let name = flags.first().filter(|n| !n.starts_with('-'));
    let Some(name) = name.filter(|n| valid_name(n.as_str())) else {
        return Err(io::Error::other(
            "Name it: `brigadier preview <name> -- <command>`, a name of letters, digits, - and _.",
        ));
    };
    if let Some(odd) = flags[1..].iter().find(|f| {
        !matches!(
            f.as_str(),
            "--restart" | "--stop" | "--release" | "--json" | "--front" | "--keychain"
        )
    }) {
        return Err(io::Error::other(format!(
            "`{odd}` isn't an option of `brigadier preview`. `brigadier preview --help` shows its options."
        )));
    }
    if let Some(reply) = share::intercept(dir, name, flags, &command)? {
        return Ok(reply);
    }
    // The short link: no space for a build or a socket path to break on.
    let at = core::background::temp(dir).join("previews");
    fs::create_dir_all(&at)?;
    // One start of a name per worktree at a time, then per session: a second waits, then finds
    // the first, its own or another session's in the same worktree.
    let _shared = shared_lock(dir, name)?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(at.join(format!("{name}.lock")))?;
    lock.lock()?;
    let json = has("--json");
    if let Some((other, p)) = sibling(dir, name) {
        if has("--restart") || has("--stop") {
            return Err(io::Error::other(format!(
                "{name} in this worktree is {other}'s; ask it to restart or stop it."
            )));
        }
        return Ok(answer(
            name,
            &p,
            "already running, so you have that one",
            &other,
            json,
        ));
    }
    let path = at.join(format!("{name}.json"));
    let was = read(&path);
    let live = was.as_ref().filter(|p| !group(p).is_empty());
    let owner = id(dir);
    let reply = |p: &Preview, how: &str| answer(name, p, how, &owner, json);
    // Alive is handed back: a test app may answer on no port at all.
    if let Some(p) = live.filter(|_| !has("--restart") && !has("--stop")) {
        let mut out = reply(p, "already running, so you have that one");
        let root = dir.parent().and_then(Path::parent).unwrap_or(dir);
        share::note_holder(root, dir, name, p, &mut out);
        return Ok(out);
    }
    // A restart with no command runs the last one again.
    let command = match (command.is_empty(), &was) {
        (true, Some(p)) if has("--restart") => p.command.clone(),
        _ => command,
    };
    // A device run past `brigadier sim`, while Simulators is on.
    let sims = dir
        .parent()
        .and_then(Path::parent)
        .is_none_or(crate::mods::simulators_on);
    if !has("--stop")
        && sims
        && let Some(why) = core::adapters::guard::device::refused(&command, Some(dir))
    {
        return Err(io::Error::other(why));
    }
    let data = at.join(format!("{name}.data"));
    let fresh = fs::symlink_metadata(&data).is_err();
    match live {
        Some(p) => stop(p)?,
        // One that ended may have left its daemon: a new copy would talk to that old one.
        None => copy::end_daemon(&data),
    }
    share::clear_turn(&at, name);
    if has("--stop") || command.is_empty() {
        let how = if live.is_some() {
            "stopped"
        } else {
            "not running"
        };
        // Asked only how it is, its record stays: its task's end finds its data by it.
        let note = match has("--stop") {
            true => copy::dropped(dir, &data, &path),
            false => String::new(),
        };
        return Ok(
            json!({"ok": true, "text": format!("{name}: {how}.{note}"), "name": name, "state": how}),
        );
    }
    copy::fits(&data, name)?;
    // Its turn while every core is busy with other builds, held till it has started.
    let _turn = core::agent::budget::turn(&command, &critical);
    let pressure = memory::critical_copies(dir);
    // Its port picked and its record kept under the session's one lock, so two names starting at
    // once never pick the same; let go before the wait for it to answer. Its leading `.` keeps
    // it apart from any name's own lock.
    let mut picking = OpenOptions::new();
    let picking =
        (picking.create(true).truncate(false).write(true)).open(at.join(".previews.lock"))?;
    picking.lock()?;
    let port = port(dir, name, was.as_ref().map(|p| p.port))?;
    let log = at.join(format!("{name}.log"));
    let out = File::create(&log)?;
    let (shell, flag) = if cfg!(windows) {
        ("cmd", "/C")
    } else {
        ("/bin/sh", "-c")
    };
    let mut cmd = Command::new(shell);
    // Its own data folder: an app it runs never shares the session's, nor another preview's. The
    // session's mark even when the daemon starts it, so archive and delete find it [mockup-rebuild D8].
    cmd.args([flag, &command])
        .env(SESSION, dir)
        .env("PORT", port.to_string())
        .env("BRIGADIER_DATA", &data);
    copy::env(&mut cmd, &at, name, has("--front"), has("--keychain"))?;
    core::agent::budget::apply(&mut cmd);
    if let Some(login) = login {
        cmd.env("PATH", login);
    }
    if let Some(at) = cwd {
        cmd.current_dir(at);
    }
    cmd.stdin(Stdio::null())
        .stdout(out.try_clone()?)
        .stderr(out);
    let mut child = spawn::grouped(&mut cmd)?;
    let pid = child.id() as i32;
    let start_us = procs::info(pid).map_or(0, |p| p.start_us);
    let p = Preview {
        pid,
        start_us,
        port,
        command,
        log,
        cwd: cwd
            .map(Path::to_path_buf)
            .or_else(|| std::env::current_dir().ok()),
    };
    core::write_atomic(&path, &serde_json::to_vec(&p)?)?;
    drop(picking);
    let until = Instant::now() + UP;
    let mut ended =
        |p: &Preview| child.try_wait().is_ok_and(|w| w.is_some()) && group(p).is_empty();
    while url(&p).is_none() && !ended(&p) && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(200));
    }
    if ended(&p) {
        let note = copy::failed_start(dir, &data, &path, fresh);
        return Err(io::Error::other(format!(
            "{name} ended as it started; its log: {}{note}",
            p.log.display()
        )));
    }
    let mut out = reply(
        &p,
        if live.is_some() {
            "restarted"
        } else {
            "started"
        },
    );
    if let Some(copies) = pressure {
        memory::attach(&mut out, &copies);
    }
    Ok(out)
}

fn read(path: &Path) -> Option<Preview> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}
fn id(dir: &Path) -> String {
    (dir.file_name()).map_or(String::new(), |n| n.to_string_lossy().into_owned())
}

pub(crate) fn valid_name(n: &str) -> bool {
    !n.is_empty()
        && n.len() <= 40
        && n.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Its last port if still free, else the first free one of the session's block (`BRIGADIER_PORT`
/// to +9) none of its other previews holds, else any the system gives.
fn port(dir: &Path, name: &str, last: Option<u16>) -> io::Result<u16> {
    let free = core::ports::free;
    if let Some(p) = last.filter(|p| free(*p)) {
        return Ok(p);
    }
    let data = dir.parent().and_then(Path::parent).unwrap_or(dir);
    let taken: Vec<u16> = (all(data, &id(dir)).into_iter())
        .filter(|(n, p)| n != name && !group(p).is_empty())
        .map(|(_, p)| p.port)
        .collect();
    let block = core::ports::of(dir).map(|first| first..first + 10);
    match block
        .into_iter()
        .flatten()
        .find(|p| !taken.contains(p) && free(*p))
    {
        Some(p) => Ok(p),
        None => Ok(TcpListener::bind(("127.0.0.1", 0))?.local_addr()?.port()),
    }
}

/// Held while one start of `name` runs in this session's worktree, whichever session starts it: in
/// the folder of the first session working there, so it goes with the sessions.
fn shared_lock(dir: &Path, name: &str) -> io::Result<File> {
    let first = (mates(dir).into_iter()).chain([dir.to_path_buf()]).min();
    let at = core::background::tmp(first.as_deref().unwrap_or(dir)).join("previews");
    fs::create_dir_all(&at)?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(at.join(format!("{name}.worktree.lock")))?;
    lock.lock()?;
    Ok(lock)
}

/// Another session's live `name` in this session's worktree ("Existing worktree").
fn sibling(dir: &Path, name: &str) -> Option<(String, Preview)> {
    (mates(dir).into_iter()).find_map(|d| {
        let p = read(&core::background::tmp(&d).join(format!("previews/{name}.json")))?;
        (!group(&p).is_empty()).then(|| (id(&d), p))
    })
}

/// The other sessions working in this session's worktree.
fn mates(dir: &Path) -> Vec<PathBuf> {
    let Some(sessions) = dir.parent() else {
        return vec![];
    };
    let cwd = |d: &Path| core::load(sessions.parent()?, &id(d)).ok().map(|s| s.cwd);
    let Some(mine) = cwd(dir) else {
        return vec![];
    };
    (fs::read_dir(sessions).into_iter().flatten().flatten())
        .map(|e| e.path())
        .filter(|d| d != dir && cwd(d).is_some_and(|c| c == mine))
        .collect()
}

/// `preview` alone: yours, live or not, and the ones other sessions run in this worktree, or with
/// `every` anywhere.
fn list(dir: &Path, every: bool) -> Value {
    let data = dir.parent().and_then(Path::parent).unwrap_or(dir);
    let me = id(dir);
    let mut others: Vec<PathBuf> = match every {
        true => (core::ids(data).into_iter())
            .map(|id| core::session_dir(data, &id))
            .filter(|d| d != dir)
            .collect(),
        false => mates(dir),
    };
    if !every {
        share::add_lead(dir, &mut others);
    }
    let mut previews = vec![];
    for (d, own) in
        std::iter::once((dir.to_path_buf(), true)).chain(others.into_iter().map(|d| (d, false)))
    {
        for (name, p) in all(data, &id(&d)) {
            let live = !group(&p).is_empty();
            if own || live {
                let owner = if own { "yours".into() } else { id(&d) };
                let mut item = json!({"name": name, "state": if live { "running" } else { "not running" },
                    "url": live.then(|| url(&p)).flatten(), "port": p.port, "owner": owner, "log": p.log, "command": p.command});
                if live && let Some((h, _)) = share::active_holder(data, &d, &name, &p) {
                    item["holder"] = h.into();
                }
                previews.push(item);
            }
        }
    }
    let lines: Vec<String> = (previews.iter())
        .map(|p| {
            let s = |k: &str| p[k].as_str().unwrap_or("").to_string();
            let at = match (s("state").as_str(), p["url"].as_str()) {
                ("running", Some(u)) => u.to_string(),
                ("running", None) => format!("nothing answers on port {} yet", p["port"]),
                _ => format!("last `{}`", s("command")),
            };
            let used = share::holder_tag(&me, p);
            format!(
                "{}: {} · {at} · {}{used} · log: {}",
                s("name"),
                s("state"),
                s("owner"),
                s("log")
            )
        })
        .collect();
    let text = if lines.is_empty() {
        share::empty_list(dir, every)
    } else {
        lines.join("\n")
    };
    json!({"ok": true, "previews": previews, "text": text})
}

/// Its group's members still alive, the leader the one it was if it's there, and what they started
/// in groups of their own: pnpm runs a script in one.
fn group(p: &Preview) -> Vec<procs::Proc> {
    let all = procs::all();
    let mut members = procs::group(&all, p.pid, p.start_us);
    for m in members.clone() {
        for d in procs::descendants(&all, m.pid) {
            if !members.iter().any(|x| x.pid == d.pid) {
                members.push(d);
            }
        }
    }
    members
}

/// TERM to its group and those its members lead, the KILL after the grace, and back once all are
/// gone. The groups are taken first: a member whose parent ends is no longer its descendant.
fn stop(p: &Preview) -> io::Result<()> {
    let mut groups = vec![(p.pid, p.start_us)];
    groups.extend(
        (group(p).into_iter()).filter_map(|m| (m.pgid == m.pid).then_some((m.pid, m.start_us))),
    );
    groups.sort();
    groups.dedup();
    let alive = || {
        let all = procs::all();
        (groups.iter()).any(|&(g, at)| !procs::group(&all, g, at).is_empty())
    };
    groups
        .iter()
        .for_each(|&(g, at)| _ = procs::term_group(g, at));
    let until = Instant::now() + GRACE;
    while alive() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(50));
    }
    groups
        .iter()
        .for_each(|&(g, at)| _ = procs::kill_group(g, at));
    let until = Instant::now() + Duration::from_secs(2);
    while alive() {
        if Instant::now() >= until {
            return Err(io::Error::other(format!("process {} didn't stop", p.pid)));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    copy::end_daemon(&p.log.with_extension("data"));
    Ok(())
}

fn answer(name: &str, p: &Preview, how: &str, owner: &str, json: bool) -> Value {
    let url = url(p);
    let mut v = json!({"ok": true, "name": name, "state": how, "url": url, "port": p.port,
        "pid": p.pid, "log": p.log, "owner": owner, "command": p.command});
    if !json {
        let at = url.unwrap_or(format!(
            "Nothing of its own answers on port {} yet.",
            p.port
        ));
        v["text"] = format!(
            "{name}: {how}. {at}\npid {}, `{}`\nlog: {}\nowner: {owner}; it stops when its task ends.",
            p.pid,
            p.command,
            p.log.display()
        )
        .into();
    }
    v
}

/// The previews session `wid` started, live or not, by name.
fn all(data: &Path, wid: &str) -> Vec<(String, Preview)> {
    let at = core::background::tmp(&core::session_dir(data, wid)).join("previews");
    (fs::read_dir(at).into_iter().flatten().flatten())
        .filter_map(|e| {
            let path = e.path();
            let name = (path.extension()? == "json").then(|| path.file_stem())??;
            Some((name.to_string_lossy().into_owned(), read(&path)?))
        })
        .collect()
}
