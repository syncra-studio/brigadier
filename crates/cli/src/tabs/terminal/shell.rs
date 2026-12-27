//! `!` commands from the composer [D316, D320]: each runs in its session's folder, on its own host
//! (`term-<command id>`) over pipes, with no timeout, once the queue lets it go (`queue`): at once
//! when the agent is between turns. Its start and end are notes in the session's log, which fold
//! into its Shell row; its output stays in its own log, read on demand. However it ended, the agent
//! gets it as a turn of its own, under the command's id. The session's `commands/` folder names its
//! commands, so a sweep keeps them while the session does [repo D35].
//!
//! `shell <session> stop <command id>`, `output <command id> [<at>]` (its plain tail and whether it
//! runs; with the `at` of an earlier answer, only what changed since),
//! and `shell settle` at the daemon's start: a command whose end was never noted gets it, or a
//! waiter again; `shell wait <session> <command id>`, the waiter of one the CLI started.

use super::{lock_sweep, tail};
use crate::{arg, owner};
use brigadier_core::{self as core, Spec, TERM, adapters, session};
use brigadier_frames::log::{self, Reader};
use brigadier_frames::procs;
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

/// What the row shows of a finished command: its newest output.
const SHOWN: usize = 16 << 10;
/// What `output` answers while it runs.
const LIVE: usize = 64 << 10;

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    if arg(args, 1)? == "settle" {
        settle(data);
        return Ok(json!({"ok": true}));
    }
    // A command the CLI started, waited for here past its process; `why` it failed to start.
    if arg(args, 1)? == "wait" {
        let (sid, cmd) = (arg(args, 2)?, arg(args, 3)?);
        core::check_id(cmd)?;
        wait(data, sid, cmd, args.get(4).cloned());
        return Ok(json!({"ok": true}));
    }
    let (sid, op, cmd) = (arg(args, 1)?, arg(args, 2)?, arg(args, 3)?);
    core::check_id(cmd)?;
    let id = format!("{TERM}{cmd}");
    if !begun(data, sid, cmd) {
        return Err(io::Error::other("No such command"));
    }
    match op {
        "stop" => {
            let _ = owner::call(data, &id, json!({"op": "stop", "by": "user"}));
            Ok(json!({"ok": true}))
        }
        "output" => {
            let dir = core::session_dir(data, &id);
            // One that never started has no end of its own: its mark says it's over. Read before the
            // output, so an answer that says it's over has its last words.
            let marked =
                fs::read_to_string(mark_of(data, sid, cmd)).is_ok_and(|m| m.starts_with('!'));
            let running = marked && ended(&dir).is_none();
            let mut answer = output(&dir, args.get(4).and_then(|at| at.parse().ok()));
            (answer["ok"], answer["running"]) = (true.into(), running.into());
            Ok(answer)
        }
        _ => Err(io::Error::other(format!("unknown shell command {op}"))),
    }
}

/// The plain text of the newest `LIVE` bytes, and `at`, how many bytes were printed by then. To a
/// caller that has the text of an earlier `at`, what changed: `head`, then its own text's `kept`
/// range (UTF-16, as JavaScript slices), then `output`. Both texts are made again from the log and
/// compared, so an escape, a redrawn line or a character cut at either end comes out as it would whole.
fn output(dir: &Path, had: Option<u64>) -> Value {
    let (raw, at) = printed(dir, 2 * LIVE);
    let from = raw.len().saturating_sub(LIVE);
    let text = plain(&raw[from..]);
    let new = had.and_then(|had| at.checked_sub(had));
    if let Some(new) = new.filter(|new| *new <= LIVE as u64) {
        let had = raw.len() - new as usize;
        let old = plain(&raw[had.saturating_sub(LIVE)..had]);
        // What both tails hold, as the new one starts it: its end is the old text's, its start the new one's.
        let both = plain(&raw[from.min(had)..had]);
        let head = both.len() - same(old.chars().rev(), both.chars().rev());
        let kept = same(both.chars(), text.chars());
        if kept > head {
            let start = utf16(&old[..old.len() - (both.len() - head)]);
            let end = start + utf16(&both[head..kept]);
            return json!({"head": text[..head], "kept": [start, end], "output": text[kept..], "at": at});
        }
    }
    json!({"output": text, "at": at})
}

/// The last `most` bytes it printed, as `tail` reads them, and how many it printed in all.
fn printed(dir: &Path, most: usize) -> (Vec<u8>, u64) {
    let (mut out, mut all) = (VecDeque::new(), 0);
    let Ok(mut r) = Reader::open(&dir.join("log"), 0, 0) else {
        return (vec![], 0);
    };
    while let Ok(Some(f)) = r.next_with(|k| matches!(k, log::PTY | log::OUT | log::ERR)) {
        all += f.data.len() as u64;
        out.extend(f.data);
        out.drain(..out.len().saturating_sub(most));
    }
    (out.into(), all)
}

/// The bytes two texts share from where they're read.
fn same(a: impl Iterator<Item = char>, b: impl Iterator<Item = char>) -> usize {
    let both = a.zip(b).take_while(|(a, b)| a == b);
    both.map(|(c, _)| c.len_utf8()).sum()
}

fn utf16(text: &str) -> usize {
    text.encode_utf16().count()
}

/// Its file in the session's `commands/`: `!` and its line while it runs, its end's note (JSON) till
/// that is logged, then `ended` and its line on the next.
fn mark_of(data: &Path, sid: &str, cmd: &str) -> PathBuf {
    core::session_dir(data, sid).join("commands").join(cmd)
}

/// Whether `cmd` was started: an add of it again changes nothing.
pub(crate) fn begun(data: &Path, sid: &str, cmd: &str) -> bool {
    mark_of(data, sid, cmd).exists()
}

/// The line `cmd` ran, once begun.
/// shortcut: a mark ended before marks kept their line has none, so a retry across that upgrade is
/// answered gone and may run again; fine once those commands are past.
pub(crate) fn ran(data: &Path, sid: &str, cmd: &str) -> Option<String> {
    let mark = fs::read_to_string(mark_of(data, sid, cmd)).ok()?;
    let line = mark
        .strip_prefix('!')
        .or_else(|| mark.strip_prefix("ended\n"));
    line.map(String::from).or_else(|| {
        serde_json::from_str::<Value>(&mark).ok()?["line"]
            .as_str()
            .map(String::from)
    })
}

/// Runs queued command `cmd`, once: safe to ask again. Its own failure to start is its end; an
/// error means nothing ran. Call under the session's queue lock.
pub(crate) fn start(data: &Path, sid: &str, cmd: &str, line: &str) -> io::Result<()> {
    core::check_id(cmd)?;
    let started = {
        let spec = core::load(data, sid)?;
        crate::workers::bring_back(data, sid)?;
        // Archived, going or mid-rewind: no new work; then the sweep's lock, so none misses it.
        let _fence = session::fence(data, &spec)?;
        let _sweep = lock_sweep(data)?;
        let mark = mark_of(data, sid, cmd);
        if begun(data, sid, cmd) {
            return Ok(());
        }
        spawn(data, &spec, cmd, line, &mark)?
    };
    // Till it ends the agent hears with any other input that it runs [D316].
    let _ = crate::workers::told_shell(data, sid, cmd);
    let failed = match started {
        Ok(reply) if reply["ok"] == true => None,
        Ok(reply) => Some(reply["error"].as_str().unwrap_or("it didn't start").into()),
        Err(e) => Some(e.to_string()),
    };
    // The CLI is gone once it answers: its wait goes on in a process of its own.
    if crate::ALONE.load(std::sync::atomic::Ordering::Relaxed) {
        let mut waiter = std::process::Command::new(std::env::current_exe()?);
        waiter.args(["shell", "wait", sid, cmd]).args(&failed);
        let null = std::process::Stdio::null;
        waiter.stdin(null()).stdout(null()).stderr(null());
        if brigadier_frames::spawn::detached(&mut waiter).is_ok() {
            return Ok(());
        }
    }
    let (data, sid, cmd) = (data.to_path_buf(), sid.to_string(), cmd.to_string());
    thread::spawn(move || wait(&data, &sid, &cmd, failed));
    Ok(())
}

/// Its `!` commands sent to the background (no longer in the queue's `holding`) that still run:
/// the card's Background lists them with its turns' jobs, each under its command's id so its Stop
/// ends the command as the row's does [D105, D320].
pub(crate) fn backgrounded(
    data: &Path,
    sid: &str,
    holding: &Value,
    all: &[procs::Proc],
) -> Vec<Value> {
    let marks = fs::read_dir(core::session_dir(data, sid).join("commands"));
    (marks.into_iter().flatten().flatten())
        .filter_map(|entry| {
            let cmd = entry.file_name().to_string_lossy().to_string();
            let line = fs::read_to_string(entry.path()).ok()?.strip_prefix('!')?.to_string();
            if holding.as_array().is_some_and(|h| h.iter().any(|c| *c == *cmd)) {
                return None;
            }
            let f = core::fold(&core::session_dir(data, &format!("{TERM}{cmd}")), true).ok()?;
            let child = f.fold.child.filter(|c| !c.exited)?;
            let top = procs::same_in(all, child.pid, child.start_us)?;
            let mut tree = procs::descendants(all, top.pid);
            tree.push(top);
            let ports: std::collections::BTreeSet<u16> =
                tree.iter().flat_map(|p| procs::listening(p.pid)).collect();
            Some(json!({"pid": top.pid, "start_us": top.start_us, "started": procs::wall_us(top.start_us) / 1000,
                "label": line, "ports": ports, "apps": [], "command": cmd}))
        })
        .collect()
}

/// Marks and notes the command, then starts it on its host: the start's own failure is its row's.
fn spawn(
    data: &Path,
    spec: &Spec,
    cmd: &str,
    line: &str,
    mark: &Path,
) -> io::Result<io::Result<Value>> {
    fs::create_dir_all(mark.parent().unwrap())?;
    owner::ensure(data, spec)?;
    let note = json!({"event": "shell", "phase": "start", "id": cmd, "command": line});
    owner::call(data, &spec.id, json!({"op": "note", "data": note}))?;
    fs::write(mark, format!("!{line}"))?;
    let shell = core::adapters::setup::shell();
    let run = Spec {
        id: format!("{TERM}{cmd}"),
        backend: "shell".into(),
        mode: "pipe".into(),
        cwd: spec.cwd.clone(),
        created: log::now_ms(),
        ..Default::default()
    };
    let mut env = adapters::base_env(&run, Path::new(&shell), &[]);
    env.push(("SHELL".into(), shell.clone()));
    env.extend(core::ports::env(&spec.dir));
    // Over pipes Python holds its output back; a dev server's address should show as printed.
    env.push(("PYTHONUNBUFFERED".into(), "1".into()));
    env.push((
        "LOGNAME".into(),
        std::env::var("LOGNAME").unwrap_or_default(),
    ));
    let env: serde_json::Map<String, Value> = env.into_iter().map(|(k, v)| (k, v.into())).collect();
    Ok(core::create(data, &run).and_then(|run| {
        owner::ensure(data, &run)?;
        let req = json!({"op": "spawn", "argv": core::adapters::setup::shell_argv(Some(line)), "env": env, "cwd": run.cwd, "pty": false, "backend": "shell"});
        owner::call(data, &run.id, req)
    }))
}

/// How it ended, from its log: (exit code, signal, start and end times), once it has.
pub(super) fn ended(dir: &Path) -> Option<(Value, Value, u64, u64)> {
    let mut r = Reader::open(&dir.join("log"), 0, 0).ok()?;
    let (mut from, mut out) = (0, None);
    while let Ok(Some(f)) = r.next_with(|k| matches!(k, log::SPAWNED | log::EXITED)) {
        let v: Value = serde_json::from_slice(&f.data).unwrap_or_default();
        if f.kind == log::SPAWNED {
            from = f.ts;
        } else if f.kind == log::EXITED {
            out = Some((v["code"].clone(), v["signal"].clone(), from, f.ts));
        }
    }
    out
}

/// Waits for the command to end (`failed`: it never started), then notes it. Its host gone without
/// an end (the Mac restarted) ends it too. While its session is archived its end waits.
fn wait(data: &Path, sid: &str, cmd: &str, failed: Option<String>) {
    let (id, dir) = (
        format!("{TERM}{cmd}"),
        core::session_dir(data, &format!("{TERM}{cmd}")),
    );
    while failed.is_none()
        && ended(&dir).is_none()
        && owner::state(data, &id) != core::fold::Owner::Dead
    {
        thread::sleep(Duration::from_millis(300));
    }
    while end(data, sid, cmd, failed.as_deref()).is_err() && begun(data, sid, cmd) {
        thread::sleep(Duration::from_secs(2));
    }
}

/// How it ended, kept in its mark from its log before a sweep can remove that. Call under the
/// sweep's lock, once it's over.
pub(super) fn over(data: &Path, sid: &str, cmd: &str, failed: Option<&str>) -> io::Result<Value> {
    let mark = mark_of(data, sid, cmd);
    let was = fs::read_to_string(&mark)?;
    if let Some(line) = was.strip_prefix('!') {
        let dir = core::session_dir(data, &format!("{TERM}{cmd}"));
        let output = plain(&tail(&dir, SHOWN));
        let mut note = json!({"event": "shell", "phase": "end", "id": cmd, "output": output});
        let mut began = Value::Null;
        match (failed, ended(&dir)) {
            (Some(why), _) => (note["progress"], note["error"]) = ("failed".into(), why.into()),
            (None, Some((code, signal, from, to))) => {
                note["progress"] = (if signal.is_null() {
                    "done"
                } else {
                    "cancelled"
                })
                .into();
                (note["exitCode"], note["ms"]) = (code, to.saturating_sub(from).into());
                began = from.into();
            }
            (None, None) => {
                (note["progress"], note["error"]) = ("failed".into(), "its host ended".into())
            }
        }
        let report = super::notes::report(data, cmd, line, &note);
        let kept = json!({"line": line, "note": note, "report": report, "from": began});
        core::write_atomic(&mark, kept.to_string().as_bytes())?;
        return Ok(kept);
    }
    Ok(serde_json::from_str(&was).unwrap_or_default())
}

/// Notes its end in the session's log, then queues it for the agent, each once; its host goes, its
/// log stays. Safe to ask again.
/// The app's quit: `sid`'s `!` commands still running (D90).
pub(crate) fn running(data: &Path, sid: &str) -> Vec<String> {
    (super::agent::commands(data, sid).into_iter())
        .filter(|c| fs::read_to_string(mark_of(data, sid, c)).is_ok_and(|m| m.starts_with('!')))
        .collect()
}

/// The app's quit, once they're stopped: each is noted ended now, so no waiter starts `sid`'s
/// host again after to note it (D90).
pub(crate) fn end_now(data: &Path, sid: &str, cmds: &[String]) {
    for cmd in cmds {
        if let Err(e) = end(data, sid, cmd, None) {
            eprintln!("brigadier quit: command {cmd} of session {sid}: {e}");
        }
    }
}

fn end(data: &Path, sid: &str, cmd: &str, failed: Option<&str>) -> io::Result<()> {
    // One waiter at a time (the CLI's and the daemon's, started meanwhile): the next finds it ended.
    let dir = core::session_dir(data, &format!("{TERM}{cmd}"));
    fs::create_dir_all(&dir)?;
    let one = (fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true))
    .open(dir.join("end.lock"))?;
    one.lock()?;
    let kept = {
        let _sweep = lock_sweep(data)?;
        over(data, sid, cmd, failed)?
    };
    if kept["note"].is_object() {
        owner::ensure(data, &core::load(data, sid)?)?;
        owner::call(data, sid, json!({"op": "note", "data": kept["note"]}))?;
        crate::queue::ended(data, sid, cmd, &kept)?;
        let line = kept["line"].as_str().unwrap_or_default();
        // Under the queue's lock, so an add asking what ran never reads it half written; in place, as
        // its birth orders the commands.
        // shortcut: a crash mid-write leaves it empty, so a lost reply's retry is answered gone and may
        // run again; write it whole once the list orders by something else.
        let _queue = crate::queue::hold(&core::session_dir(data, sid))?.0;
        fs::write(mark_of(data, sid, cmd), format!("ended\n{line}"))?;
    }
    let _ = owner::release(data, &format!("{TERM}{cmd}"));
    Ok(())
}

/// Each command whose end was never noted: noted now if it's over, else waited for again.
fn settle(data: &Path) {
    for sid in core::ids(data) {
        let dir = core::session_dir(data, &sid).join("commands");
        for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
            let cmd = entry.file_name().to_string_lossy().to_string();
            if fs::read_to_string(entry.path())
                .is_ok_and(|m| m == "ended" || m.starts_with("ended\n"))
                || core::check_id(&cmd).is_err()
            {
                continue;
            }
            let (data, sid) = (data.to_path_buf(), sid.clone());
            thread::spawn(move || wait(&data, &sid, &cmd, None));
        }
    }
}

/// Output as plain text: colours and other escapes gone, a line redrawn with `\r` (a progress
/// bar) or backspaces only as it was last drawn.
pub(crate) fn plain(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        // A backspace takes back what it steps over (a shell redrawing its line).
        if c == '\x08' {
            if !out.ends_with('\n') {
                out.pop();
            }
            continue;
        }
        if c != '\x1b' {
            out.push(c);
            continue;
        }
        match chars.next() {
            // CSI: parameters, then one final byte.
            Some('[') => while chars.next().is_some_and(|c| !('@'..='~').contains(&c)) {},
            // OSC: up to BEL or ESC \.
            Some(']') => {
                while let Some(c) = chars.next() {
                    if c == '\x07' || (c == '\x1b' && chars.next_if_eq(&'\\').is_some()) {
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    let lines = out.split('\n').map(|l| l.trim_end_matches('\r'));
    lines
        .map(|l| l.rsplit('\r').next().unwrap_or(""))
        .collect::<Vec<_>>()
        .join("\n")
}
