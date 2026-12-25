//! Process facts from the kernel. A pid is only trusted together with its start time, so a reused
//! pid is never mistaken for our child. Start times are microseconds since 1970 on macOS and
//! Windows, and since boot on Linux; `age_us` and `wall_us` read them as time on each [D193].

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
use mac as os;
#[cfg(target_os = "macos")]
pub use mac::*;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
use linux as os;
#[cfg(target_os = "linux")]
pub use linux::*;
#[cfg(unix)]
mod unix;
#[cfg(unix)]
pub use unix::*;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows as os;
#[cfg(windows)]
pub use windows::*;

type ArgsAndEnv = (Vec<String>, Vec<String>);

#[derive(Default)]
struct Pass {
    exe: HashMap<i32, Option<PathBuf>>,
    argv: HashMap<i32, Option<Vec<String>>>,
    args: HashMap<i32, Option<ArgsAndEnv>>,
    stdio: HashMap<i32, Option<[u64; 2]>>,
    canon: HashMap<PathBuf, PathBuf>,
    shared: HashMap<(PathBuf, i32, u64), bool>,
    pgids: Option<(usize, usize, HashSet<i32>)>,
}

thread_local! {
    static PASS: RefCell<Option<Pass>> = const { RefCell::new(None) };
}

/// Keeps per-process kernel lookups and canonical paths cached for one index pass on this thread.
/// Nested scopes reuse the outer one; dropping the outermost clears it so nothing survives a pass.
pub struct Scope(bool);

pub fn scope() -> Scope {
    PASS.with(|cell| {
        let mut slot = cell.borrow_mut();
        if slot.is_some() {
            Scope(false)
        } else {
            *slot = Some(Pass::default());
            Scope(true)
        }
    })
}

impl Drop for Scope {
    fn drop(&mut self) {
        if self.0 {
            PASS.with(|cell| *cell.borrow_mut() = None);
        }
    }
}

/// Drops cached lookups inside an active pass after refreshing the process snapshot mid-pass.
pub fn reset_scope() {
    PASS.with(|cell| {
        if let Some(pass) = cell.borrow_mut().as_mut() {
            *pass = Pass::default();
        }
    });
}

/// The file a process runs, cached within an active pass scope.
pub fn exe(pid: i32) -> Option<PathBuf> {
    if let Some(hit) = PASS.with(|c| c.borrow().as_ref().and_then(|p| p.exe.get(&pid).cloned())) {
        return hit;
    }
    let val = os::exe(pid);
    PASS.with(|c| {
        if let Some(p) = c.borrow_mut().as_mut() {
            p.exe.insert(pid, val.clone());
        }
    });
    val
}

/// A process's arguments without decoding its environment, cached within an active pass scope.
pub fn argv(pid: i32) -> Option<Vec<String>> {
    if let Some(hit) = PASS.with(|c| {
        let slot = c.borrow();
        let p = slot.as_ref()?;
        p.argv
            .get(&pid)
            .cloned()
            .or_else(|| p.args.get(&pid).map(|a| a.as_ref().map(|x| x.0.clone())))
    }) {
        return hit;
    }
    let val = os::argv(pid);
    PASS.with(|c| {
        if let Some(p) = c.borrow_mut().as_mut() {
            p.argv.insert(pid, val.clone());
        }
    });
    val
}

/// A process's arguments and environment, cached within an active pass scope.
pub fn args(pid: i32) -> Option<ArgsAndEnv> {
    if let Some(hit) = PASS.with(|c| c.borrow().as_ref().and_then(|p| p.args.get(&pid).cloned())) {
        return hit;
    }
    let val = os::args(pid);
    PASS.with(|c| {
        if let Some(p) = c.borrow_mut().as_mut() {
            p.args.insert(pid, val.clone());
        }
    });
    val
}

/// The pipe or socket ends a process has as stdin and stdout, cached within an active pass scope.
pub fn stdio(pid: i32) -> Option<[u64; 2]> {
    if let Some(hit) = PASS.with(|c| c.borrow().as_ref().and_then(|p| p.stdio.get(&pid).copied())) {
        return hit;
    }
    let val = os::stdio(pid);
    PASS.with(|c| {
        if let Some(p) = c.borrow_mut().as_mut() {
            p.stdio.insert(pid, val);
        }
    });
    val
}

/// Canonical path with fallback to `path`, cached within an active pass scope.
pub fn canonical(path: &Path) -> PathBuf {
    if let Some(hit) = PASS.with(|c| c.borrow().as_ref().and_then(|p| p.canon.get(path).cloned())) {
        return hit;
    }
    let val = crate::canonical(path).unwrap_or_else(|_| path.into());
    PASS.with(|c| {
        if let Some(p) = c.borrow_mut().as_mut() {
            p.canon.insert(path.to_path_buf(), val.clone());
        }
    });
    val
}

pub(crate) fn shared_cached(data: &Path, p: &Proc, compute: impl FnOnce() -> bool) -> bool {
    let key = (canonical(data), p.pid, p.start_us);
    if let Some(hit) = PASS.with(|c| {
        c.borrow()
            .as_ref()
            .and_then(|pass| pass.shared.get(&key).copied())
    }) {
        return hit;
    }
    let val = compute();
    PASS.with(|c| {
        if let Some(pass) = c.borrow_mut().as_mut() {
            pass.shared.insert(key, val);
        }
    });
    val
}

#[derive(Clone, Copy, Debug)]
pub struct Proc {
    pub pid: i32,
    pub ppid: i32,
    pub pgid: i32,
    pub sid: i32,
    pub start_us: u64,
    pub stopped: bool,
    pub zombie: bool,
}

/// How long ago the process that started at `start_us` began.
#[cfg(not(target_os = "linux"))]
pub fn age_us(start_us: u64) -> u64 {
    (crate::log::now_ms() * 1000).saturating_sub(start_us)
}

/// When the process that started at `start_us` began, by the wall clock.
#[cfg(not(target_os = "linux"))]
pub fn wall_us(start_us: u64) -> u64 {
    start_us
}

/// A program's name from its path, as `ps` shows it; on Windows without its `.exe`.
pub fn program_name(path: &str) -> &str {
    let seps: &[char] = if cfg!(windows) { &['/', '\\'] } else { &['/'] };
    let name = path.rsplit(seps).next().unwrap_or(path);
    match cfg!(windows) && name.to_ascii_lowercase().ends_with(".exe") {
        true => &name[..name.len() - 4],
        false => name,
    }
}

/// The process, if `pid` is still the one that started at `start_us`.
pub fn same(pid: i32, start_us: u64) -> Option<Proc> {
    info(pid).filter(|p| p.start_us == start_us && !p.zombie)
}

/// `same`, read from a snapshot already taken when it's there, so one gone since reads alive till
/// the next: on Windows each `info` reads every process and job of the system (proposed) [D200].
pub fn same_in(all: &[Proc], pid: i32, start_us: u64) -> Option<Proc> {
    let found = all.iter().find(|p| (p.pid, p.start_us) == (pid, start_us));
    found
        .filter(|p| !p.zombie)
        .copied()
        .or_else(|| same(pid, start_us))
}

/// Whether any process in `all` has process group `pgid`, using a pass-scoped index when inside
/// `scope()` so multi-session passes build the set once per snapshot instead of once per session.
pub fn has_pgid(all: &[Proc], pgid: i32) -> bool {
    let key = (all.as_ptr() as usize, all.len());
    PASS.with(|cell| {
        let mut slot = cell.borrow_mut();
        if let Some(pass) = slot.as_mut() {
            let needs_build = !matches!(&pass.pgids, Some((p, l, _)) if (*p, *l) == key);
            if needs_build {
                pass.pgids = Some((key.0, key.1, all.iter().map(|p| p.pgid).collect()));
            }
            pass.pgids
                .as_ref()
                .is_some_and(|(_, _, set)| set.contains(&pgid))
        } else {
            all.iter().any(|p| p.pgid == pgid)
        }
    })
}

/// Live members of a process group that started no earlier than its leader did. The start check
/// keeps a recycled group id from making us signal a stranger, and so does the leader check: a
/// live leader that isn't ours means the id now names someone else's group.
/// shortcut: a stranger group whose own leader has also exited still passes; record member pids
/// as well if that ever shows up.
pub fn group(procs: &[Proc], pgid: i32, not_before_us: u64) -> Vec<Proc> {
    if procs
        .iter()
        .any(|p| p.pid == pgid && p.start_us != not_before_us)
    {
        return vec![];
    }
    procs
        .iter()
        .filter(|p| p.pgid == pgid && p.start_us >= not_before_us)
        .copied()
        .collect()
}

pub fn descendants(procs: &[Proc], pid: i32) -> Vec<Proc> {
    let mut found = vec![];
    let mut frontier = vec![pid];
    // Windows never reparents, and MSYS's fork leaves a parent that's gone: such an orphan is still
    // in its group's job, every member of which descends from the job's leader.
    if cfg!(windows) && procs.iter().any(|p| p.pid == pid && p.pgid == pid) {
        let orphan = |p: &Proc| {
            !procs
                .iter()
                .any(|q| q.pid == p.ppid && q.start_us <= p.start_us)
        };
        for p in procs
            .iter()
            .filter(|p| p.pgid == pid && p.pid != pid && orphan(p))
        {
            found.push(*p);
            frontier.push(p.pid);
        }
    }
    // Each once: a reused pid can name a process's own descendant as its parent.
    let mut seen: std::collections::HashSet<i32> = frontier.iter().copied().collect();
    while let Some(parent) = frontier.pop() {
        #[cfg(unix)]
        let since = 0;
        // As in `children`: what started before its parent is an earlier, dead owner's of that pid.
        #[cfg(windows)]
        let since = (procs.iter().find(|p| p.pid == parent).map(|p| p.start_us))
            .or_else(|| os::started(parent))
            .unwrap_or(0);
        for p in (procs.iter()).filter(|p| p.ppid == parent && p.start_us >= since) {
            if seen.insert(p.pid) {
                found.push(*p);
                frontier.push(p.pid);
            }
        }
    }
    found
}

/// Why nothing can run in `dir`: it is gone (deleted, moved, its drive out), so the user is told
/// at once, never left waiting on a child that can't start.
pub fn gone(dir: &str) -> Option<String> {
    (!Path::new(dir).is_dir())
        .then(|| format!("This folder is gone. Remove the project, or put it back. ({dir})"))
}
