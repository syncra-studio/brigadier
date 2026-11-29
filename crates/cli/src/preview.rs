//! `brigadier preview`: one dev server or test app per session's worktree and name. A start of one
//! that runs hands it back; a restart ends the old one first. It runs here, in the agent's own shell
//! and at its level, never in the daemon, so it isn't on `brigadier`'s grant [D3023]. Started with
//! the session's mark under its agent, it's the session's: a worker's end ends it [D105].

use crate::sessions::servers;
use brigadier_core::{self as core, agent::SESSION};
use brigadier_frames::{procs, spawn};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs::{self, File, OpenOptions};
use std::io;
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub const HELP: &str = "brigadier preview <name> -- <command> [--json]
brigadier preview <name> --restart -- <command>
brigadier preview <name> [--stop]

Runs a dev server or test app as your worktree's one <name> (web, app, api…), in the background.
If it already runs, you get that one back: its URL, log and owner, never a second copy. --restart
stops it, waits till it's gone, then starts <command>; --stop stops it; with neither and no
command, it says how it is. It gets a free port of its own in $PORT; quote the command so its
$PORT is the preview's: brigadier preview web -- 'pnpm dev --port $PORT'. Its output goes to its
log. It stops when your task ends, as the rest you leave running does.";

/// A start this young that doesn't answer yet is still starting, so it's handed back.
const STARTING: Duration = Duration::from_secs(60);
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
}

/// The call with what follows `preview`.
pub fn run(args: &[String]) -> Value {
    match go(args) {
        Ok(v) => v,
        Err(e) => json!({"ok": false, "error": e.to_string()}),
    }
}

fn go(args: &[String]) -> io::Result<Value> {
    let (flags, command) = match args.iter().position(|a| a == "--") {
        Some(i) => (&args[..i], args[i + 1..].join(" ")),
        None => (args, String::new()),
    };
    let has = |f: &str| flags.iter().any(|a| a == f);
    if has("--help") {
        return Ok(json!({"ok": true, "text": HELP}));
    }
    let name = flags.first().filter(|n| !n.starts_with('-'));
    let valid = |n: &&String| {
        n.len() <= 40
            && n.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    };
    let Some(name) = name.filter(valid) else {
        return Err(io::Error::other(
            "Name it: `brigadier preview <name> -- <command>`, a name of letters, digits, - and _.",
        ));
    };
    if let Some(odd) = flags[1..]
        .iter()
        .find(|f| !matches!(f.as_str(), "--restart" | "--stop" | "--json"))
    {
        return Err(io::Error::other(format!(
            "`{odd}` isn't an option of `brigadier preview`. `brigadier preview --help` shows its options."
        )));
    }
    let dir = std::env::var_os(SESSION).map(PathBuf::from);
    let Some(dir) = dir.filter(|d| d.join("session.json").exists()) else {
        return Err(io::Error::other(
            "`brigadier preview` runs only in a session's shell.",
        ));
    };
    let at = core::background::tmp(&dir).join("previews");
    fs::create_dir_all(&at)?;
    // One start of a name at a time: a second waits, then finds the first.
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(at.join(format!("{name}.lock")))?;
    lock.lock()?;
    let path = at.join(format!("{name}.json"));
    let was: Option<Preview> = fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok());
    let live = was.as_ref().filter(|p| !group(p).is_empty());
    let owner = dir
        .file_name()
        .map_or(String::new(), |n| n.to_string_lossy().into_owned());
    let reply = |p: &Preview, how: &str| answer(name, p, how, &owner, has("--json"));
    if let Some(p) = live.filter(|_| !has("--restart") && !has("--stop")) {
        let young = procs::age_us(p.start_us) < STARTING.as_micros() as u64;
        if young || url(p).is_some() {
            return Ok(reply(p, "already running, so you have that one"));
        }
        if command.is_empty() {
            return Ok(reply(p, "running, not answering; --restart replaces it"));
        }
    }
    // A restart with no command runs the last one again.
    let command = match (command.is_empty(), &was) {
        (true, Some(p)) if has("--restart") => p.command.clone(),
        _ => command,
    };
    if let Some(p) = live {
        stop(p)?;
    }
    if has("--stop") || command.is_empty() {
        let how = if live.is_some() {
            "stopped"
        } else {
            "not running"
        };
        let _ = fs::remove_file(&path);
        return Ok(
            json!({"ok": true, "text": format!("{name}: {how}."), "name": name, "state": how}),
        );
    }
    let port = match was.as_ref().map(|p| p.port) {
        Some(p) if TcpListener::bind(("127.0.0.1", p)).is_ok() => p,
        _ => TcpListener::bind(("127.0.0.1", 0))?.local_addr()?.port(),
    };
    let log = at.join(format!("{name}.log"));
    let out = File::create(&log)?;
    let (shell, flag) = if cfg!(windows) {
        ("cmd", "/C")
    } else {
        ("/bin/sh", "-c")
    };
    let mut cmd = Command::new(shell);
    cmd.args([flag, &command]).env("PORT", port.to_string());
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
    };
    core::write_atomic(&path, &serde_json::to_vec(&p)?)?;
    let until = Instant::now() + UP;
    let ended = |child: &mut std::process::Child| {
        child.try_wait().is_ok_and(|w| w.is_some()) && group(&p).is_empty()
    };
    while url(&p).is_none() && !ended(&mut child) && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(200));
    }
    if ended(&mut child) {
        let _ = fs::remove_file(&path);
        return Err(io::Error::other(format!(
            "{name} ended as it started; its log: {}",
            p.log.display()
        )));
    }
    Ok(reply(
        &p,
        if live.is_some() {
            "restarted"
        } else {
            "started"
        },
    ))
}

/// Its group's members still alive, the leader the one it was if it's there.
fn group(p: &Preview) -> Vec<procs::Proc> {
    procs::group(&procs::all(), p.pid, p.start_us)
}

/// TERM to its group, the KILL after the grace, and back once all are gone.
fn stop(p: &Preview) -> io::Result<()> {
    procs::term_group(p.pid, p.start_us);
    let until = Instant::now() + GRACE;
    while !group(p).is_empty() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(50));
    }
    procs::kill_group(p.pid, p.start_us);
    let until = Instant::now() + Duration::from_secs(2);
    while !group(p).is_empty() {
        if Instant::now() >= until {
            return Err(io::Error::other(format!("process {} didn't stop", p.pid)));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Ok(())
}

/// Where it answers: the first local address its log printed that does, else its port's.
fn url(p: &Preview) -> Option<String> {
    let log = fs::read(&p.log).unwrap_or_default();
    let printed = servers::addresses(&String::from_utf8_lossy(&log));
    let own = format!("http://localhost:{}", p.port);
    (printed.into_iter().chain([own])).find(|u| servers::answers(servers::origin(u)))
}

fn answer(name: &str, p: &Preview, how: &str, owner: &str, json: bool) -> Value {
    let url = url(p);
    let mut v = json!({"ok": true, "name": name, "state": how, "url": url, "port": p.port,
        "pid": p.pid, "log": p.log, "owner": owner, "command": p.command});
    if !json {
        let at = url.unwrap_or(format!("not answering yet on port {}", p.port));
        v["text"] = format!("{name}: {how}. {at}\npid {}, `{}`\nlog: {}\nowner: {owner}; it stops when this task ends.", p.pid, p.command, p.log.display()).into();
    }
    v
}
