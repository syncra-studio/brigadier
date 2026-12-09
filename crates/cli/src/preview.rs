//! `brigadier preview`: one dev server or test app per worktree and name. A start of one that runs
//! hands it back; a restart ends the old one first. It runs here, in the agent's own shell and at
//! its level, never in the daemon, so it isn't on `brigadier`'s grant [D3023]. Started with the
//! session's mark under its agent, it's the session's; it ends as its worker's task does.

use crate::sessions::servers;
use brigadier_core::{self as core, agent::SESSION};
use brigadier_frames::{procs, spawn, take_lock};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs::{self, File, OpenOptions};
use std::io;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub const HELP: &str = "brigadier preview [--json]
brigadier preview <name> -- <command> [--json]
brigadier preview <name> --restart [-- <command>]
brigadier preview <name> [--stop]

Runs a dev server or test app as your worktree's one <name> (web, app, api…), in the background.
If it already runs, you get that one back: its URL, log and owner, never a second copy. --restart
stops it, waits till it's gone, then starts <command>, else its last; --stop stops it; with
neither and no command, it says how it is. Alone, it lists your previews and the ones other sessions
run in your worktree: name, running or not, URL, owner and log. It gets a free port of its own in $PORT, and its own
BRIGADIER_DATA; quote the command so its $PORT is the preview's:
brigadier preview web -- 'pnpm dev --port $PORT'. Its output goes to its log. It stops when your
task ends.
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
    hold_on(dir, args, None)
}

/// The call, its command on `path` when given: the daemon's own starts take the login shell's, as
/// one started from the Finder has only the system's.
pub(crate) fn hold_on(dir: &Path, args: &[String], login: Option<&str>) -> io::Result<Value> {
    let (flags, command) = match args.iter().position(|a| a == "--") {
        Some(i) => (&args[..i], args[i + 1..].join(" ")),
        None => (args, String::new()),
    };
    let has = |f: &str| flags.iter().any(|a| a == f);
    if has("--help") {
        return Ok(json!({"ok": true, "text": HELP}));
    }
    // Alone: this worktree's previews, yours and other sessions', each how it is [D23].
    if command.is_empty() && flags.iter().all(|f| f == "--json") {
        return Ok(list(dir));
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
    // The short link: no space for a build or a socket path to break on.
    let at = core::background::temp(dir).join("previews");
    fs::create_dir_all(&at)?;
    // One start of a name at a time: a second waits, then finds the first.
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
        return Ok(reply(p, "already running, so you have that one"));
    }
    // A restart with no command runs the last one again.
    let command = match (command.is_empty(), &was) {
        (true, Some(p)) if has("--restart") => p.command.clone(),
        _ => command,
    };
    if !has("--stop")
        && let Some(why) = core::adapters::guard::device::drives(&command)
    {
        return Err(io::Error::other(why));
    }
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
    // Its own data folder: an app it runs never shares the session's, nor another preview's. The
    // session's mark even when the daemon starts it, so archive and delete find it [mockup-rebuild D8].
    cmd.args([flag, &command])
        .env(SESSION, dir)
        .env("PORT", port.to_string())
        .env("BRIGADIER_DATA", at.join(format!("{name}.data")))
        // An agent's test copy of Brigadier never takes the front (app/main/main.ts); a command
        // starting with BRIGADIER_BEHIND=0 shows it there.
        .env("BRIGADIER_BEHIND", "1");
    if let Some(login) = login {
        cmd.env("PATH", login);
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
    };
    core::write_atomic(&path, &serde_json::to_vec(&p)?)?;
    let until = Instant::now() + UP;
    let mut ended =
        |p: &Preview| child.try_wait().is_ok_and(|w| w.is_some()) && group(p).is_empty();
    while url(&p).is_none() && !ended(&p) && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(200));
    }
    if ended(&p) {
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

fn read(path: &Path) -> Option<Preview> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

fn id(dir: &Path) -> String {
    (dir.file_name()).map_or(String::new(), |n| n.to_string_lossy().into_owned())
}

/// Another session's live `name` in this session's worktree ("Existing worktree").
// shortcut: two sessions of one worktree starting one name at the same moment may both start it; a
// lock in the worktree's own folder would close that, if it's ever seen.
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

/// `preview` alone: yours, live or not, and the ones other sessions run in this worktree.
fn list(dir: &Path) -> Value {
    let data = dir.parent().and_then(Path::parent).unwrap_or(dir);
    let mut previews = vec![];
    for (d, own) in
        std::iter::once((dir.to_path_buf(), true)).chain(mates(dir).into_iter().map(|d| (d, false)))
    {
        for (name, p) in all(data, &id(&d)) {
            let live = !group(&p).is_empty();
            if own || live {
                let owner = if own { "yours".into() } else { id(&d) };
                previews.push(json!({"name": name, "state": if live { "running" } else { "not running" },
                    "url": live.then(|| url(&p)).flatten(), "port": p.port, "owner": owner, "log": p.log, "command": p.command}));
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
            format!(
                "{}: {} · {at} · {} · log: {}",
                s("name"),
                s("state"),
                s("owner"),
                s("log")
            )
        })
        .collect();
    let text = match lines.is_empty() {
        true => "No previews in this worktree. Start one: `brigadier preview <name> -- <command>`."
            .into(),
        false => lines.join("\n"),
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
    Ok(())
}

/// Whether session folder `dir`'s `name` runs now.
pub(crate) fn running(dir: &Path, name: &str) -> bool {
    let path = core::background::temp(dir).join(format!("previews/{name}.json"));
    read(&path).is_some_and(|p| !group(&p).is_empty())
}

/// Ends the session's previews as its task ends, each one not being started or stopped now.
pub(crate) fn end_all(dir: &Path) {
    let at = core::background::tmp(dir).join("previews");
    let Ok(all) = fs::read_dir(&at) else {
        return;
    };
    for path in all.flatten().map(|e| e.path()) {
        let Some(name) = (path.extension().is_some_and(|x| x == "json"))
            .then(|| path.file_stem())
            .flatten()
        else {
            continue;
        };
        let lock = at.join(name).with_extension("lock");
        let Ok(Some(_held)) = take_lock(&lock) else {
            continue;
        };
        if let Some(p) = read(&path)
            && let Err(e) = stop(&p)
        {
            eprintln!("brigadierd: a preview of {}: {e}", dir.display());
            continue;
        }
        let _ = fs::remove_file(&path);
    }
}

/// Where it answers: its port, else the first local address its log printed, either only while a
/// process of its own listens there.
fn url(p: &Preview) -> Option<String> {
    let log = fs::read(&p.log).unwrap_or_default();
    let printed = servers::addresses(&String::from_utf8_lossy(&log));
    let own = format!("http://localhost:{}", p.port);
    ([own].into_iter().chain(printed)).find(|u| {
        let origin = servers::origin(u);
        servers::answers(origin) && listens(p, port_of(origin))
    })
}

/// The port an origin is on: its own, else its scheme's.
fn port_of(origin: &str) -> u16 {
    (origin.rsplit_once(':'))
        .and_then(|(_, n)| n.parse::<u16>().ok())
        .unwrap_or(if origin.starts_with("https") { 443 } else { 80 })
}

/// Whether its group listens on `port`, and nothing else does: another server may hold the same
/// port on the other loopback, and a page there isn't its.
fn listens(p: &Preview, port: u16) -> bool {
    // shortcut: Windows has no lsof; there its own port alone is trusted.
    if cfg!(windows) {
        return port == p.port;
    }
    let tcp = format!("-iTCP:{port}");
    let out = Command::new("lsof")
        .args(["-nP", "-t", "-a", &tcp, "-sTCP:LISTEN"])
        .output();
    let text = out.map_or(String::new(), |o| String::from_utf8_lossy(&o.stdout).into());
    let group = group(p);
    let pids: Vec<i32> = (text.lines().filter_map(|l| l.trim().parse().ok())).collect();
    !pids.is_empty() && (pids.iter()).all(|pid| group.iter().any(|g| g.pid == *pid))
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

/// The port of a page on this computer: localhost, 127.0.0.1 or [::1], by http or https.
fn local_port(url: &str) -> Option<u16> {
    let (scheme, rest) = url.split_once("://")?;
    let https = match scheme.to_ascii_lowercase().as_str() {
        "http" => false,
        "https" => true,
        _ => return None,
    };
    let authority = rest.split(['/', '?', '#']).next()?;
    let at = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    let (host, port) = match at.rsplit_once(':') {
        Some((h, p)) if !p.contains(']') => (h, Some(p)),
        _ => (at, None),
    };
    if !matches!(
        host.to_ascii_lowercase().as_str(),
        "localhost" | "127.0.0.1" | "[::1]"
    ) {
        return None;
    }
    port.map_or(Some(if https { 443 } else { 80 }), |p| p.parse().ok())
}

/// Whether `url` is a page of one of session `wid`'s own live previews: on this computer, on its
/// own port or one its log printed, one of its own processes listening there.
pub(crate) fn serves(data: &Path, wid: &str, url: &str) -> bool {
    let Some(port) = local_port(url) else {
        return false;
    };
    all(data, wid).iter().any(|(_, p)| {
        let log = fs::read(&p.log).unwrap_or_default();
        let printed = servers::addresses(&String::from_utf8_lossy(&log));
        let on = p.port == port || printed.iter().any(|u| port_of(servers::origin(u)) == port);
        on && listens(p, port)
    })
}

/// What a mockup worker hears of a variant page none of its own previews serves: only those
/// servers are held while its tab is open.
pub(crate) fn unheld(data: &Path, wid: &str, url: Option<&str>) -> &'static str {
    match url.is_some_and(|u| !serves(data, wid, u)) {
        true => {
            " Its page isn't on a server you started with `brigadier preview`, so Brigadier doesn't keep it up while the user looks: serve it with `brigadier preview <name> -- <cmd>` and report it again."
        }
        false => "",
    }
}
