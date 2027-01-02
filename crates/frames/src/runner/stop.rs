//! Stopping a session's work: every process group it started, whatever holds the input lock.

use super::{Groups, Runner};
use crate::{log, procs};
use serde_json::{Value, json};
use std::io;
#[cfg(windows)]
use std::io::Write;
use std::sync::atomic::Ordering;
use std::thread;
use std::time::{Duration, Instant};

impl Runner {
    /// Advances a handoff's guard past only its own stop, what the replaced child still wrote as it
    /// stopped (a Windows stop gives it seconds), and its exit.
    pub(super) fn handoff_len(&self, len: u64, pid: i32, stops: u64) -> io::Result<u64> {
        let log = self.log.lock().unwrap();
        let mut reader = log::Reader::open(&self.dir.join("log"), len, 0)?;
        // What the idle child wrote before and as it stopped is its own, never a change.
        let mut next = || loop {
            match reader.frame() {
                Ok(Some(f)) if matches!(f.kind, log::OUT | log::ERR | log::PTY) => {}
                f => break f,
            }
        };
        let stopped = next()?.is_some_and(|f| {
            f.kind == log::STOPPED
                && serde_json::from_slice::<Value>(&f.data).is_ok_and(|v| v["by"] == "handoff")
        });
        let exited = next()?.is_some_and(|f| {
            f.kind == log::EXITED
                && serde_json::from_slice::<Value>(&f.data).is_ok_and(|v| v["pid"] == pid)
        });
        if !stopped
            || !exited
            || reader.pos != log.len
            || self.stops.load(Ordering::SeqCst) != stops
        {
            return Err(io::Error::other("changed"));
        }
        Ok(log.len)
    }

    /// Windows' TERM: Ctrl-C on the child's terminal, which the console turns into its
    /// CTRL_C_EVENT, or its input closed for a child on pipes. No CTRL_BREAK: the host shares no
    /// console with the child.
    #[cfg(windows)]
    fn polite(&self) {
        let mut slot = self.child.lock().unwrap();
        if let Some(c) = slot.as_mut().filter(|c| !c.exited) {
            match c.pty {
                // On a thread of its own: a backed-up input never keeps the stop from its kill.
                true => {
                    if let Some(mut i) = c.input.as_ref().and_then(|i| i.try_clone().ok()) {
                        thread::spawn(move || i.write_all(b"\x03"));
                    }
                }
                false => drop(c.input.take()),
            }
        }
    }

    /// Stops every process group this session started: TERM (and CONT, so a stopped one can act on
    /// it), then KILL after `grace_ms`. Never waits on the input lock, so a stuck write can't block it.
    /// `from`: the session whose stop it is, when not the user's (a lead's) [C76]. `work`: what a
    /// hand-off's stop ends, kept here as its successor may never start.
    pub fn stop(&self, by: &str, from: Option<&str>, grace_ms: u64, work: &Value) -> Value {
        let started = Instant::now();
        self.stops.fetch_add(1, Ordering::SeqCst);
        let mut note = json!({"by": by});
        if let Some(from) = from {
            note["from"] = from.into();
        }
        if work.is_array() {
            note["stopped"] = work.clone();
        }
        let _ = self.append(log::STOPPED, note.to_string().as_bytes(), true);
        let groups = self.groups();
        // What its tools ran that left its jobs goes back first, while their shells still run;
        // a look that may have left one out is tried once more, both by 4 s, so the kill's 4 s
        // still fit in its caller's 10 (owner.rs) [D179].
        #[cfg(windows)]
        let by = Some(Instant::now() + Duration::from_secs(4));
        #[cfg(windows)]
        let placed = self.placed(by) || self.placed(by);
        #[cfg(not(windows))]
        let placed = true;
        #[cfg(windows)]
        self.polite();
        let left = match self.browsers.get() {
            Some(browsers) => self.stop_sign_in(browsers, grace_ms),
            None => self.stop_groups(groups, grace_ms),
        };
        let mut done = json!({"ok": left == 0 && placed, "left": left, "ms": started.elapsed().as_millis() as u64});
        // Never a clean Stop while what a tool left may still run outside its jobs.
        if !placed {
            done["unplaced"] = true.into();
        }
        done
    }

    fn stop_groups(&self, groups: Groups, grace_ms: u64) -> usize {
        let live = |groups: &Groups| {
            let all = procs::all();
            groups
                .iter()
                .map(|&(g, s)| procs::group(&all, g, s).len())
                .sum::<usize>()
        };
        for &(g, s) in &groups {
            procs::term_group(g, s);
        }
        let mut left = live(&groups);
        let deadline = Instant::now() + Duration::from_millis(grace_ms);
        while left > 0 && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(25));
            left = live(&groups);
        }
        if left > 0 {
            for &(g, s) in &groups {
                procs::kill_group(g, s);
            }
            let deadline = Instant::now() + Duration::from_secs(2);
            while left > 0 && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(25));
                left = live(&groups);
            }
        }
        let all = procs::all();
        self.groups
            .lock()
            .unwrap()
            .retain(|&(g, s)| !procs::group(&all, g, s).is_empty());
        (self.watch)(&self.groups.lock().unwrap());
        left
    }

    /// A cold browser can inherit the sign-in's group. Stop the CLI and helpers individually,
    /// then forget the group so neither the watchdog nor the next Stop takes the browser too.
    pub(super) fn stop_sign_in(&self, browsers: &[String], grace_ms: u64) -> usize {
        let mut groups = self.groups.lock().unwrap();
        let live = || {
            let all = procs::all();
            groups
                .iter()
                .flat_map(|&(g, s)| sign_in_tasks(procs::group(&all, g, s), g, browsers))
                .collect::<Vec<_>>()
        };
        let mut tasks = live();
        let grace = Instant::now() + Duration::from_millis(grace_ms);
        let deadline = grace + Duration::from_secs(2);
        for p in &tasks {
            procs::term_checked(p.pid, p.start_us);
        }
        while !tasks.is_empty() && Instant::now() < deadline {
            if Instant::now() >= grace {
                for p in &tasks {
                    procs::kill_checked(p.pid, p.start_us);
                }
            }
            thread::sleep(Duration::from_millis(25));
            tasks = live();
        }
        if tasks.is_empty() {
            groups.clear();
            (self.watch)(&groups);
        }
        tasks.len()
    }

    /// Puts back what this session's tools left outside its jobs, by `by`, its detached work going
    /// to the sightings [D97 D100 D184]. False when it may have left one out.
    #[cfg(windows)]
    pub(super) fn placed(&self, by: Option<Instant>) -> bool {
        let (detached, complete) = crate::place::place(&self.dir, 0, by);
        self.forks.sighted(detached);
        complete
    }
}

/// Preserve the whole browser tree, including its rendering and utility processes.
fn sign_in_tasks(
    mut members: Vec<procs::Proc>,
    leader: i32,
    browsers: &[String],
) -> Vec<procs::Proc> {
    let mut keep = std::collections::HashSet::new();
    for p in &members {
        if p.pid == leader || keep.contains(&p.pid) {
            continue;
        }
        let Some(exe) = procs::exe(p.pid) else {
            continue;
        };
        let path = exe.to_string_lossy();
        let name = procs::program_name(&path).trim_end_matches("-bin");
        if browsers
            .iter()
            .any(|b| name.eq_ignore_ascii_case(b) || path.eq_ignore_ascii_case(b))
        {
            keep.insert(p.pid);
            keep.extend(procs::descendants(&members, p.pid).iter().map(|c| c.pid));
        }
    }
    members.retain(|p| !p.zombie && !keep.contains(&p.pid));
    members
}
