//! Starting the agent child behind its gate, logging its group, and pumping its output into the log.

use super::term::size;
use super::{Child, Runner, crash_at, fail};
#[cfg(unix)]
use super::{GATE, GATE_FD};
use crate::spawn::{kill_tree, spawn_pipes, spawn_pty};
use crate::{log, procs, wire};
use serde_json::{Value, json};
use std::borrow::Cow;
use std::fs::File;
#[cfg(unix)]
use std::io;
use std::io::{Read, Write};
#[cfg(unix)]
use std::os::fd::AsRawFd;
#[cfg(unix)]
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::process::Command;
use std::sync::atomic::Ordering;
use std::sync::{Arc, mpsc};
use std::thread;
use std::time::{Duration, Instant};

impl Runner {
    pub(super) fn spawn(self: &Arc<Self>, req: &Value) -> Value {
        let _op = self.op.lock().unwrap();
        // Refused before anything is logged: no turn opens to wait on a child that can't start.
        let cwd = req["cwd"].as_str().unwrap_or("/");
        if let Some(why) = procs::gone(cwd) {
            return json!({"ok": false, "result": "refused", "error": why});
        }
        // A switch [D51] or a restart: only if nothing reached the log since the caller judged it
        // idle. The idle child goes first, its exit and output logged.
        if let Some(len) = req["if_len"].as_u64()
            && self.log.lock().unwrap().len != len
        {
            return fail("changed");
        }
        let replace = (self.child.lock().unwrap())
            .as_ref()
            .filter(|c| req["replace"] == true && !c.exited)
            .map(|c| c.pid);
        let stops = self.stops.load(Ordering::SeqCst) + replace.is_some() as u64;
        // A stop that left work running (or, on Windows, maybe outside its jobs) gets no successor.
        if replace.is_some()
            && self.stop("handoff", None, 2000, &req["switch"]["stopped"])["ok"] != true
        {
            return json!({"ok": false, "error": "stop_failed", "message": "The agent's work didn't fully stop, so nothing replaced it. Stop the chat, then try again."});
        }
        if !self.wait_free(replace.is_some()) {
            return fail("busy");
        }
        let mut req = Cow::Borrowed(req);
        if let Some(pid) = replace
            && let Some(len) = req["if_len"].as_u64()
        {
            match self.handoff_len(len, pid, stops) {
                Ok(len) => req.to_mut()["if_len"] = len.into(),
                Err(e) => return fail(e),
            }
        }
        let req = req.as_ref();
        let cid = req["cid"].as_str();
        let pty = req["pty"].as_bool().unwrap_or(false);
        let browsers = (pty && self.dir.parent().is_some_and(|p| p.ends_with("setup")))
            .then(|| serde_json::from_value::<Vec<String>>(req["browsers"].clone()).ok())
            .flatten();
        let argv: Vec<&str> = req["argv"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        let Some((program, args)) = argv.split_first() else {
            return fail("empty argv");
        };
        // The child waits at a gate until its group is logged and the watchdog knows it, so no work
        // ever runs untracked: if this host dies first, the gate reads EOF and nothing runs [D60].
        #[cfg(unix)]
        let (gate, mut go) = match io::pipe() {
            Ok(p) => p,
            Err(e) => return fail(format!("spawn failed: {e}")),
        };
        #[cfg(unix)]
        let mut command = {
            let gate_fd = gate.as_raw_fd();
            let mut command = Command::new("/bin/sh");
            command.args(["-c", GATE, *program]);
            unsafe {
                command.pre_exec(move || {
                    // dup2 is a no-op for a pipe already at 3, so close-on-exec is cleared either way.
                    if libc::dup2(gate_fd, GATE_FD) < 0
                        || libc::fcntl(GATE_FD, libc::F_SETFD, 0) < 0
                    {
                        return Err(io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
            command
        };
        // Windows' gate is the child starting suspended in its job; it runs its own argv, never
        // through a shell, so an argument reaches it as given.
        #[cfg(windows)]
        let mut command = Command::new(*program);
        command.args(args).env_clear().current_dir(cwd);
        for (k, v) in req["env"].as_object().into_iter().flatten() {
            command.env(k, v.as_str().unwrap_or(""));
        }
        let spawned = procs::runnable(program, req["env"]["PATH"].as_str(), cwd).and_then(|()| {
            if pty {
                spawn_pty(
                    &mut command,
                    size(&req["cols"], 120),
                    size(&req["rows"], 40),
                    #[cfg(unix)]
                    browsers.is_none(),
                )
            } else {
                spawn_pipes(&mut command, req["keep_stdin"].as_bool().unwrap_or(false))
            }
        });
        // Started, gated, before its input is logged: a start that fails is refused with nothing
        // logged, so no turn opens to wait on it [D476].
        let (mut child, input, outputs) = match spawned {
            Ok(s) => s,
            Err(e) => {
                return json!({"ok": false, "cid": cid, "result": "refused", "error": format!("The agent couldn't start: {e}")});
            }
        };
        if let Some(reply) = self.intent(req) {
            kill_tree(child.id());
            let _ = child.wait();
            return reply;
        }
        // Drill hook: die between starting the child and logging its group.
        crash_at("after_fork:", cid.unwrap_or(""));
        let pid = child.id() as i32;
        let start_us = procs::info(pid).map_or(0, |p| p.start_us);
        let mut record = json!({"pid": pid, "pgid": pid, "start_us": start_us, "argv": super::redact::argv(&argv), "backend": req["backend"], "cli_version": req["cli_version"],
                            "mode": if pty { "pty" } else { "pipe" }, "cid": cid, "owner_build": wire::build(),
                            "cwd": crate::canonical(cwd).unwrap_or_else(|_| cwd.into()), "temp_dir": req["env"]["TMPDIR"],
                            "dir": crate::canonical(&self.dir).unwrap_or_else(|_| self.dir.clone())});
        if pty {
            record["cols"] = size(&req["cols"], 120).into();
            record["rows"] = size(&req["rows"], 40).into();
        }
        let spawn = match self.append(log::SPAWNED, record.to_string().as_bytes(), true) {
            Ok(seq) => seq,
            Err(e) => {
                kill_tree(pid as u32);
                let _ = child.wait();
                return json!({"ok": false, "cid": cid, "result": "logged", "error": e.to_string()});
            }
        };
        if let Some(names) = browsers {
            let _ = self.browsers.set(names);
        }
        (self.groups.lock().unwrap()).push((pid, start_us));
        (self.watch)(&self.groups.lock().unwrap());
        // A stop that ran while this spawn was under way couldn't see this group: honour it now.
        if self.stops.load(Ordering::SeqCst) != stops {
            procs::kill_group(pid, start_us);
            let status = child.wait().ok();
            let exited = json!({"pid": pid, "code": status.and_then(|s| s.code()), "signal": status.and_then(signal)});
            let _ = self.append(log::EXITED, exited.to_string().as_bytes(), false);
            return json!({"ok": false, "cid": cid, "result": "logged", "error": "stopped while starting"});
        }
        self.forks.follow(pid);
        // Open the gate. A child that already died is seen by the wait below.
        #[cfg(unix)]
        let _ = go.write_all(b"\n");
        #[cfg(windows)]
        let _ = child.go();
        let (done, pumped) = mpsc::channel();
        let pumps = outputs.len();
        // Windows hands the child's pipes to whatever it starts that inherits handles: once the
        // child is gone, a process left running mustn't keep the pumps, and the host, busy.
        #[cfg(windows)]
        let cancel: Vec<File> = (outputs.iter())
            .filter_map(|(_, s)| s.try_clone().ok())
            .collect();
        self.pumping.fetch_add(pumps, Ordering::SeqCst);
        for (kind, stream) in outputs {
            let (me, done) = (self.clone(), done.clone());
            thread::spawn(move || {
                me.pump(kind, stream);
                me.pumping.fetch_sub(1, Ordering::SeqCst);
                let _ = done.send(());
            });
        }
        let mut input = input;
        let wrote = match (input.as_mut(), req["input"].as_str()) {
            (Some(f), Some(bytes)) => f.write_all(bytes.as_bytes()).and_then(|_| f.flush()),
            _ => Ok(()),
        };
        *self.child.lock().unwrap() = Some(Child {
            pid,
            input,
            spawn,
            pty,
            exited: false,
        });
        let me = self.clone();
        thread::spawn(move || {
            let status = child.wait().ok();
            if let Some(browsers) = me.browsers.get() {
                me.stop_sign_in(browsers, 0);
            }
            if let Some(c) = me.child.lock().unwrap().as_mut().filter(|c| c.pid == pid) {
                c.exited = true;
            }
            // Log the exit after the output it produced: wait for the pipes to end, but not for long,
            // since a background job may hold them open.
            let deadline = Instant::now() + Duration::from_secs(2);
            let mut left = pumps;
            while left > 0
                && (pumped.recv_timeout(deadline.saturating_duration_since(Instant::now()))).is_ok()
            {
                left -= 1;
            }
            // Again until each pump ends, as one between reads has nothing to cancel yet; never
            // so long that the exit goes unlogged.
            #[cfg(windows)]
            let until = Instant::now() + Duration::from_secs(3);
            #[cfg(windows)]
            while left > 0 && Instant::now() < until {
                use std::os::windows::io::AsRawHandle;
                for f in &cancel {
                    let h = f.as_raw_handle();
                    unsafe { windows_sys::Win32::System::IO::CancelIoEx(h, std::ptr::null()) };
                }
                if pumped.recv_timeout(Duration::from_millis(100)).is_ok() {
                    left -= 1;
                }
            }
            let code = status.and_then(|s| s.code());
            let signal = status.and_then(signal);
            let exited = json!({"pid": pid, "code": code, "signal": signal}).to_string();
            while me.append(log::EXITED, exited.as_bytes(), false).is_err() {
                thread::sleep(Duration::from_millis(500));
            }
            let mut slot = me.child.lock().unwrap();
            if slot.as_ref().is_some_and(|c| c.pid == pid) {
                *slot = None;
            }
            drop(slot);
        });
        // A first message the child never took stays logged, not delivered, like a later one.
        if let Err(e) = wrote {
            return json!({"ok": true, "cid": cid, "result": "logged", "error": e.to_string(), "pid": pid});
        }
        let result = if cid.is_some() {
            self.written(req, cid)
        } else {
            "spawned"
        };
        json!({"ok": true, "cid": cid, "result": result, "pid": pid, "spawn": spawn})
    }

    /// Copies a child stream into the log. When the disk is full it holds the bytes and retries,
    /// so the child blocks on a full pipe rather than its output being lost.
    fn pump(&self, kind: u8, mut stream: File) {
        let mut buf = vec![0u8; 64 << 10];
        let mut scrubber = (kind == log::OUT).then(super::redact::OutScrubber::default);
        loop {
            let n = match stream.read(&mut buf) {
                Ok(0) | Err(_) => return,
                Ok(n) => n,
            };
            let bytes = match scrubber.as_mut() {
                Some(s) => s.scrub(&buf[..n]),
                None => Cow::Borrowed(&buf[..n]),
            };
            if bytes.is_empty() {
                continue;
            }
            while self.append(kind, &bytes, false).is_err() {
                thread::sleep(Duration::from_millis(500));
            }
        }
    }
}

#[cfg(unix)]
fn signal(s: std::process::ExitStatus) -> Option<i32> {
    s.signal()
}

/// Windows has no signals: an exit is only ever a code.
#[cfg(windows)]
fn signal(_: std::process::ExitStatus) -> Option<i32> {
    None
}
