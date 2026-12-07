//! One `adb shell` kept open per emulator for input, as Claude desktop and Orca do: each command a
//! line on it, its end and status read back by a marker, not an adb process each. One that dies or
//! hangs is opened again at the next command.

use super::{adb_exe, quote};
use crate::sim::lock;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

struct Shell {
    child: Child,
    stdin: ChildStdin,
    lines: Receiver<String>,
    n: u64,
}

impl Drop for Shell {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

type ShellHandle = Arc<Mutex<Option<Shell>>>;

static SHELLS: Mutex<Option<HashMap<String, ShellHandle>>> = Mutex::new(None);

fn open(serial: &str) -> Result<Shell, String> {
    let mut c = brigadier_frames::spawn::windowless(adb_exe()?);
    c.args(["-s", serial, "shell"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = c.spawn().map_err(|e| format!("Couldn't run adb: {e}"))?;
    let (Some(stdin), Some(out)) = (child.stdin.take(), child.stdout.take()) else {
        let _ = child.kill();
        return Err("Couldn't run adb shell.".into());
    };
    let (tx, lines) = channel();
    std::thread::spawn(move || {
        for l in BufReader::new(out).lines().map_while(Result::ok) {
            if tx.send(l).is_err() {
                return;
            }
        }
    });
    Ok(Shell {
        child,
        stdin,
        lines,
        n: 0,
    })
}

/// `adb -s <serial> shell <args>` on the emulator's kept shell, each argument as itself; its output.
pub(in crate::sim) fn run(serial: &str, args: &[&str], secs: u64) -> Result<String, String> {
    let line: Vec<String> = args.iter().map(|a| quote(a)).collect();
    let one = lock(&SHELLS)
        .get_or_insert_default()
        .entry(serial.to_string())
        .or_default()
        .clone();
    let mut kept = lock(&one);
    // A shell that died takes the write: the command goes again on a new one.
    for again in [false, true] {
        if again
            || kept
                .as_mut()
                .is_none_or(|s| !matches!(s.child.try_wait(), Ok(None)))
        {
            *kept = Some(open(serial)?);
        }
        let sh = kept.as_mut().expect("opened");
        sh.n += 1;
        let mark = format!("brigadier-done-{}", sh.n);
        let cmd = format!("{} </dev/null 2>&1; echo {mark} $?\n", line.join(" "));
        if sh
            .stdin
            .write_all(cmd.as_bytes())
            .and_then(|()| sh.stdin.flush())
            .is_err()
        {
            continue;
        }
        let until = Instant::now() + Duration::from_secs(secs);
        let mut out = vec![];
        loop {
            let left = until.saturating_duration_since(Instant::now());
            match sh.lines.recv_timeout(left) {
                Ok(l) => match l.strip_prefix(&mark) {
                    Some(status) if status.trim() == "0" => return Ok(out.join("\n")),
                    Some(_) => {
                        let said = out.iter().rev().find(|l: &&String| !l.trim().is_empty());
                        let said = said.map_or("it failed", |l| l.trim());
                        return Err(format!("adb shell {}: {said}", args.first().unwrap_or(&"")));
                    }
                    None => out.push(l),
                },
                Err(RecvTimeoutError::Timeout) => {
                    *kept = None;
                    return Err(format!(
                        "`adb shell {}` timed out.",
                        args.first().unwrap_or(&"")
                    ));
                }
                // Gone before it answered: sent or not, it isn't sent again.
                Err(RecvTimeoutError::Disconnected) => {
                    *kept = None;
                    return Err("adb shell ended: is the emulator still running?".into());
                }
            }
        }
    }
    *kept = None;
    Err("adb shell didn't start.".into())
}
