//! `brigadier check "<cmd>"`: an identical check runs once per tree [D45]. The command runs here,
//! in the caller's own shell and at its level, like `preview` [D3023]; the daemon takes the
//! snapshot before and after it and holds the results. One is reused only for the same snapshot,
//! real folder, command, programs and environment (what Brigadier starts agents with, D152), and
//! kept only when the snapshot held still while it ran.
//! A check started while the same one runs waits for it: sharing, never a limit [D42, D43].
//! Brigadier never resets or cleans the tree.

use brigadier_core::worktrees::lost;
use brigadier_frames::{procs, spawn};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::env;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Condvar, LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

mod seen;
use seen::seen;

pub const HELP: &str = include_str!("check.txt");

/// The end of a check's output the agent gets, in lines and bytes; the whole is in its log [D23].
const TAIL_LINES: usize = 60;
const KEPT: usize = crate::agent::CAP - 2048;
/// A result is dropped a day after its run (proposed).
const DAY_MS: u64 = 24 * 3600 * 1000;
/// Under the caller's 660 s connection timeout: it asks again.
const ROUND: Duration = Duration::from_secs(500);

enum Slot {
    Running {
        pid: i32,
        start_us: u64,
        by: String,
        top: PathBuf,
        fp: String,
        what: What,
    },
    Done {
        exit: i64,
        output: String,
        /// Its whole output, in the runner's session folder: gone with that session.
        log: String,
        by: String,
        at: u64,
        head: String,
        what: What,
    },
}

/// A check's repository (the git folder its worktrees share), its folder in the checkout and its
/// command: what another worktree of that repository runs to reuse it.
type What = (PathBuf, PathBuf, String);

static CACHE: LazyLock<(Mutex<HashMap<String, Slot>>, Condvar)> =
    LazyLock::new(|| (Mutex::new(HashMap::new()), Condvar::new()));

/// The caller's side. `ask` sends one `check` call to the daemon.
pub fn run(args: &[String], ask: &mut dyn FnMut(Vec<String>) -> io::Result<Value>) -> Value {
    let words: Vec<&str> = args[1..].iter().map(String::as_str).collect();
    if words.is_empty() || words.contains(&"--help") {
        return json!({"ok": true, "text": HELP});
    }
    let cmd = words.join(" ");
    let here = match env::current_dir().and_then(brigadier_frames::canonical) {
        Ok(d) => d.to_string_lossy().into_owned(),
        Err(e) => return json!({"ok": false, "error": format!("No folder to run in: {e}")}),
    };
    if words == ["--list"] {
        return ask(vec!["check".into(), "--list".into(), here]).unwrap_or_else(
            |e| json!({"ok": false, "error": format!("Brigadier stopped answering: {e}")}),
        );
    }
    let me = std::process::id();
    let begin = |s: &str| {
        vec![
            "check".into(),
            s.into(),
            here.clone(),
            seen(&cmd),
            me.to_string(),
            cmd.clone(),
        ]
    };
    let mut reply = ask(begin("--begin"));
    while reply.as_ref().is_ok_and(|r| r["again"] == true) {
        reply = ask(begin("--begin"));
    }
    let reply = match reply {
        Ok(r) if r["ok"] == true => r,
        Ok(r) => return r,
        Err(e) => return json!({"ok": false, "error": format!("Brigadier stopped answering: {e}")}),
    };
    if let Some(exit) = reply["exit"].as_i64() {
        // Said first, so the caller knows it reads another run's output [D152].
        let log = reply["log"].as_str().filter(|l| Path::new(l).is_file());
        let whole = match log {
            Some(l) => format!("Its whole output: {l}"),
            None => {
                "Its whole output is no longer kept: its log went with the session that ran it."
                    .into()
            }
        };
        let text = format!(
            "{}\n{}\n{whole}",
            reply["said"].as_str().unwrap_or(""),
            reply["output"].as_str().unwrap_or("")
        );
        return json!({"ok": exit == 0, "text": text, "exit": exit});
    }
    // It runs on the worktree's build output: once that's copied in [D56].
    brigadier_core::worktree_setup::copied(Path::new(&here), Duration::from_secs(1800));
    let log = log_path();
    let (exit, output) = match shell(&cmd, &log) {
        Ok(ran) => ran,
        Err(e) => return json!({"ok": false, "error": format!("`{cmd}` didn't start: {e}")}),
    };
    let log = log.to_string_lossy().into_owned();
    let said = match reply["key"].as_str() {
        Some(key) => {
            let end = vec![
                "check".into(),
                "--end".into(),
                key.into(),
                me.to_string(),
                exit.to_string(),
                output.clone(),
                log.clone(),
            ];
            match ask(end) {
                Ok(r) => r["said"]
                    .as_str()
                    .unwrap_or("Not credited: Brigadier didn't say.")
                    .to_string(),
                Err(e) => format!("Not credited: Brigadier stopped answering: {e}"),
            }
        }
        None => reply["said"]
            .as_str()
            .unwrap_or("Not credited.")
            .to_string(),
    };
    let text = format!("{said}\n{output}\nIts whole output: {log}");
    json!({"ok": exit == 0, "text": text, "exit": exit})
}

/// A new log for a check's whole output, in the caller's session folder, else the system's temp.
fn log_path() -> PathBuf {
    let dir = env::var_os(brigadier_core::agent::SESSION).map(PathBuf::from);
    let dir = dir.map_or_else(env::temp_dir, |d| brigadier_core::background::tmp(&d));
    let _ = std::fs::create_dir_all(&dir);
    dir.join(format!("check-{}-{}.log", now_ms(), std::process::id()))
}

/// Runs `cmd` in the caller's shell, its whole output to `log`: its exit and its output's end.
fn shell(cmd: &str, log: &Path) -> io::Result<(i64, String)> {
    let (shell, flag) = if cfg!(windows) {
        ("cmd", "/C")
    } else {
        ("/bin/sh", "-c")
    };
    // Made before it starts: a log that can't be written never leaves a check running untold.
    let mut out = std::fs::File::create(log)?;
    let (mut read, write) = io::pipe()?;
    // The login shell's PATH after the caller's own, so `cargo` in `~/.cargo/bin` is found.
    let mut path = env::var_os("PATH").unwrap_or_default();
    let login = brigadier_core::adapters::setup::login().path;
    if !login.is_empty() {
        path = env::join_paths(env::split_paths(&path).chain(env::split_paths(&login)))
            .unwrap_or(path);
    }
    let mut child = Command::new(shell)
        .args([flag, cmd])
        .env("PATH", path)
        .stdin(Stdio::null())
        .stdout(write.try_clone()?)
        .stderr(write)
        .spawn()?;
    let (mut kept, mut buf) = (Vec::new(), [0u8; 8192]);
    // Read to its end whatever the log does, so the check is always waited for.
    while let Ok(n @ 1..) = read.read(&mut buf) {
        let _ = out.write_all(&buf[..n]);
        kept.extend_from_slice(&buf[..n]);
        if kept.len() > 2 * KEPT {
            kept.drain(..kept.len() - KEPT);
        }
    }
    let status = child.wait()?;
    // A signal's death reads as the shell's 128 + its number.
    #[cfg(unix)]
    let code = std::os::unix::process::ExitStatusExt::signal(&status).map(|s| 128 + s);
    #[cfg(not(unix))]
    let code = None;
    Ok((status.code().or(code).unwrap_or(1) as i64, tail(&kept)))
}

/// Its last `TAIL_LINES` lines, at most `KEPT` bytes, saying when earlier ones were cut.
fn tail(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(&bytes[bytes.len().saturating_sub(KEPT)..]);
    let text = text.trim_end_matches('\n');
    let mut from = (text.rmatch_indices('\n').nth(TAIL_LINES - 1)).map_or(0, |(i, _)| i + 1);
    if from == 0 && bytes.len() > KEPT {
        from = text.find('\n').map_or(0, |i| i + 1);
    }
    match from > 0 {
        true => format!("…(earlier output cut)\n{}", &text[from..]),
        false => text.to_string(),
    }
}

fn hex<'a>(parts: impl IntoIterator<Item = &'a [u8]>) -> String {
    let mut hash = Sha256::new();
    for part in parts {
        hash.update(part);
    }
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// The daemon's side, for the session `me`: `--begin <dir> <env> <pid> <cmd>` and
/// `--end <key> <pid> <exit> <output>`.
pub fn daemon(
    me: &str,
    args: &[String],
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Value {
    let a = |i: usize| args.get(i).map_or("", String::as_str);
    let pid = a(4).parse::<i32>().unwrap_or(0);
    match a(1) {
        "--begin" => begin(me, Path::new(a(2)), a(3), pid, a(5), rows, here),
        "--end" => end(
            me,
            a(2),
            a(3).parse().unwrap_or(0),
            a(4).parse().unwrap_or(1),
            a(5),
            a(6),
        ),
        "--list" => list(Path::new(a(2))),
        _ => {
            json!({"ok": false, "error": "`brigadier check \"<command>\"` runs a check; `brigadier help checks` says how."})
        }
    }
}

fn begin(
    me: &str,
    dir: &Path,
    seen: &str,
    pid: i32,
    cmd: &str,
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Value {
    let not = |why: &str| json!({"ok": true, "said": format!("Not credited: {why}. It ran here and isn't kept.")});
    let Some((top, _, repo)) = top_and_head(dir) else {
        return not("this folder isn't in a git checkout");
    };
    let fp = match lost::fingerprint(&top) {
        Ok(Some(fp)) => fp,
        Ok(None) => {
            return not(
                "the tree has uncommitted edits or untracked files, so no snapshot names it",
            );
        }
        Err(e) => return not(&format!("its snapshot couldn't be taken ({e})")),
    };
    // Proposed: one repository's checkouts share by the folder's place in them, so a reviewer's
    // worktree at the author's snapshot reuses the author's run; another clone never does [D45, D149].
    let place = dir.strip_prefix(&top).unwrap_or(dir);
    let key = hex([
        fp.as_bytes(),
        b"\0",
        repo.as_os_str().as_encoded_bytes(),
        b"\0",
        place.as_os_str().as_encoded_bytes(),
        b"\0",
        seen.as_bytes(),
        b"\0",
        cmd.as_bytes(),
    ]);
    let (lock, ready) = &*CACHE;
    let mut cache = lock.lock().unwrap();
    let (started, mut waited) = (Instant::now(), false);
    loop {
        cache.retain(
            |_, s| !matches!(s, Slot::Done { at, .. } if now_ms().saturating_sub(*at) > DAY_MS),
        );
        let alive = |s: Option<&Slot>| matches!(s, Some(Slot::Running { pid, start_us, .. }) if procs::same(*pid, *start_us).is_some());
        // One that waited takes its snapshot again: the tree may have moved meanwhile.
        if waited && !alive(cache.get(&key)) {
            return json!({"ok": true, "again": true});
        }
        let running = match cache.get(&key) {
            Some(Slot::Done {
                exit,
                output,
                log,
                by,
                at,
                head,
                ..
            }) => {
                let mins = now_ms().saturating_sub(*at) / 60_000;
                // Named by its title too, so the caller knows whose run it reads [D152].
                let title = (rows().into_iter())
                    .find(|r| r["id"] == by.as_str())
                    .and_then(|r| {
                        r["title"]
                            .as_str()
                            .map(|t| format!(" (\u{201c}{t}\u{201d})"))
                    })
                    .unwrap_or_default();
                let who = match by == me {
                    true => "you".to_string(),
                    false => format!("session {by}{title}"),
                };
                let said = format!(
                    "Reused, not run again: {who} ran it {mins} min ago at this snapshot (HEAD {}), in this folder of this repository, and it exited {exit}. The end of its output:",
                    &head[..head.len().min(10)]
                );
                return json!({"ok": true, "exit": exit, "output": output, "log": log, "said": said});
            }
            other => alive(other),
        };
        if !running {
            // Never started, or its runner is gone: this caller runs it.
            let Some(start_us) = procs::info(pid).map(|p| p.start_us) else {
                return not("the caller couldn't be found");
            };
            let (by, fp) = (me.to_string(), fp.clone());
            let what = (repo.clone(), place.to_path_buf(), cmd.to_string());
            cache.insert(
                key.clone(),
                Slot::Running {
                    pid,
                    start_us,
                    by,
                    top: top.clone(),
                    fp,
                    what,
                },
            );
            return json!({"ok": true, "key": key});
        }
        if !here() || started.elapsed() > ROUND {
            return json!({"ok": true, "again": true});
        }
        cache = ready.wait_timeout(cache, Duration::from_secs(1)).unwrap().0;
        waited = true;
    }
}

fn end(me: &str, key: &str, pid: i32, exit: i64, output: &str, log: &str) -> Value {
    let (lock, ready) = &*CACHE;
    let ours = |s: Option<&Slot>| matches!(s, Some(Slot::Running { pid: p, by, .. }) if *p == pid && by == me);
    // Held as running till its last snapshot is taken, so no identical one starts meanwhile.
    let found = match lock.lock().unwrap().get(key) {
        s @ Some(Slot::Running { top, fp, what, .. }) if ours(s) => {
            Some((top.clone(), fp.clone(), what.clone()))
        }
        _ => None,
    };
    let Some((top, fp, what)) = found else {
        return json!({"ok": true, "said": "Not credited: this run wasn't the one Brigadier was waiting for."});
    };
    let held = lost::fingerprint(&top).ok().flatten() == Some(fp);
    let head = top_and_head(&top).map(|(_, h, _)| h).filter(|_| held);
    let mut cache = lock.lock().unwrap();
    let said = match (ours(cache.get(key)), head) {
        // A command not found says nothing of the tree: never kept, so the next run tries again.
        (true, Some(_)) if exit == 127 => {
            cache.remove(key);
            "Not credited: exit 127, a command wasn't found; nothing is kept.".to_string()
        }
        (true, Some(head)) => {
            let head10 = &head[..head.len().min(10)];
            // A failure is kept too, so it isn't run again, but it's no credit.
            let said = match exit {
                0 => format!(
                    "Credited: kept for this snapshot (HEAD {head10}); the same check here is reused, not run again."
                ),
                _ => format!(
                    "Failed (exit {exit}), kept for this snapshot (HEAD {head10}): the same check here gives this failure again until the tree changes."
                ),
            };
            let (by, at, output) = (me.to_string(), now_ms(), output.to_string());
            cache.insert(
                key.to_string(),
                Slot::Done {
                    exit,
                    output,
                    log: log.into(),
                    by,
                    at,
                    head,
                    what,
                },
            );
            said
        }
        (true, None) => {
            cache.remove(key);
            "Not credited: the tree changed while it ran, so its result isn't kept.".to_string()
        }
        (false, _) => {
            "Not credited: this run wasn't the one Brigadier was waiting for.".to_string()
        }
    };
    ready.notify_all();
    json!({"ok": true, "said": said})
}

/// `check --list`: the checks kept for `dir`'s commit, for a lead or reviewer before it reports [D23].
fn list(dir: &Path) -> Value {
    let Some((_, head, _)) = top_and_head(dir) else {
        return json!({"ok": false, "error": "This folder isn't in a git checkout, so no check is kept for it."});
    };
    let head10 = &head[..head.len().min(10)];
    let kept = kept_at(dir, &head);
    let text = match kept.is_empty() {
        true => format!(
            "No check is kept for HEAD {head10} in this repository. Results are kept a day, for a clean tree only."
        ),
        false => format!(
            "Kept for HEAD {head10} in this repository:\n- {}",
            kept.join("\n- ")
        ),
    };
    json!({"ok": true, "head": head, "kept": kept, "text": text})
}

/// The checks kept for `dir`'s repository at commit `head`, each by its command, its folder in the
/// checkout and its exit: for a reviewer's brief [D45, D149].
pub fn kept_at(dir: &Path, head: &str) -> Vec<String> {
    let Some((_, _, repo)) = top_and_head(dir) else {
        return vec![];
    };
    let cache = CACHE.0.lock().unwrap();
    let mut lines: Vec<String> = (cache.values())
        .filter_map(|s| match s {
            Slot::Done {
                head: h,
                what: (r, place, cmd),
                exit,
                ..
            } if *r == repo && h == head => {
                let at = match place.as_os_str().is_empty() {
                    true => "its top folder".to_string(),
                    false => format!("`{}`", place.display()),
                };
                // The command as it was, not a shell line: each CLI's shell quotes it its own way.
                Some(format!("`{cmd}` in {at}, which exited {exit}"))
            }
            _ => None,
        })
        .collect();
    lines.sort();
    lines.dedup();
    lines
}

/// The exits of the checks `by` ran in `dir`'s repository, kept for its HEAD now, that ended in
/// `from..=to`: a `brigadier check … | tail`'s own, which its line's exit isn't [D45].
pub fn kept_by(dir: &Path, by: &str, from: u64, to: u64) -> Vec<i64> {
    let Some((_, head, repo)) = top_and_head(dir) else {
        return vec![];
    };
    let cache = CACHE.0.lock().unwrap();
    (cache.values())
        .filter_map(|s| match s {
            Slot::Done {
                head: h,
                what: (r, ..),
                exit,
                by: b,
                at,
                ..
            } if *r == repo && *h == head && b == by && (from..=to).contains(at) => Some(*exit),
            _ => None,
        })
        .collect()
}

/// The checkout's top folder, its HEAD and its repository (the git folder its worktrees share), for
/// a folder in it.
fn top_and_head(dir: &Path) -> Option<(PathBuf, String, PathBuf)> {
    let out = spawn::windowless("git")
        .arg("-C")
        .arg(dir)
        .args([
            "rev-parse",
            "--path-format=absolute",
            "--show-toplevel",
            "--git-common-dir",
            "HEAD",
        ])
        .stdin(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success())?;
    let text = String::from_utf8(out.stdout).ok()?;
    let mut lines = text.lines();
    let top = brigadier_frames::canonical(lines.next()?).ok()?;
    let repo = brigadier_frames::canonical(lines.next()?).ok()?;
    Some((top, lines.next()?.to_string(), repo))
}
