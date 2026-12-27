//! Windows' process facts: Toolhelp snapshots, GetProcessTimes for the start, and the named jobs
//! (crate::win) for groups and hosts. There are no process sessions, so `sid` is 0; `stopped` is a
//! process all of whose threads are suspended; a pgid is the pid of the child whose `g` job holds it.

use super::Proc;
use crate::win::{self, GROUP, HOST, Handle};
use std::collections::{BTreeSet, HashMap};
use std::io;
use std::mem::size_of;
use std::path::{Path, PathBuf};
use windows_sys::Win32::NetworkManagement::IpHelper::{
    GetExtendedTcpTable, TCP_TABLE_OWNER_PID_LISTENER,
};
use windows_sys::Win32::Networking::WinSock::{AF_INET, AF_INET6};
use windows_sys::Win32::System::ProcessStatus::{
    K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
};
use windows_sys::Win32::System::Threading::{
    PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};

/// No process's stdin and stdout can be told apart by kernel id here, so callers that would
/// prove a pipe hand-off keep what they can't prove instead [D114].
pub const STDIO_KNOWN: bool = false;

fn query(pid: u32) -> Option<Handle> {
    win::open(pid, PROCESS_QUERY_LIMITED_INFORMATION)
}

/// When a process started, one that has ended too while someone still holds it open.
pub(super) fn started(pid: i32) -> Option<u64> {
    win::start_us(&query(u32::try_from(pid).ok()?)?)
}

/// Each process in a live group job, by the group's pid: the innermost (latest-started) job's.
fn pgids() -> HashMap<u32, (i32, u64)> {
    let mut of: HashMap<u32, (i32, u64)> = HashMap::new();
    for (leader, start) in win::jobs(GROUP) {
        let Some(job) = win::open_job(GROUP, leader, start) else {
            continue;
        };
        for pid in win::members(&job) {
            let e = of.entry(pid).or_insert((leader as i32, start));
            if start > e.1 {
                *e = (leader as i32, start);
            }
        }
    }
    of
}

/// The innermost (latest-started) live group job holding `p`, or 0.
fn pgid_of(p: &Handle) -> i32 {
    use windows_sys::Win32::System::JobObjects::IsProcessInJob;
    let mut best: Option<(i32, u64)> = None;
    for (leader, start) in win::jobs(GROUP) {
        let Some(job) = win::open_job(GROUP, leader, start) else {
            continue;
        };
        let mut inside = 0;
        if unsafe { IsProcessInJob(p.0, job.0, &mut inside) } != 0
            && inside != 0
            && best.is_none_or(|b| start > b.1)
        {
            best = Some((leader as i32, start));
        }
    }
    best.map_or(0, |b| b.0)
}

/// Walks every live process in a single `NtQuerySystemInformation(SystemProcessInformation)` call,
/// passing `(pid, ppid, start_us, stopped)`. Stops early when `visit` returns `false`.
fn walk_system_procs(mut visit: impl FnMut(u32, u32, u64, bool) -> bool) {
    use windows_sys::Wdk::System::SystemInformation::{
        NtQuerySystemInformation, SystemProcessInformation,
    };
    use windows_sys::Win32::System::WindowsProgramming::{
        SYSTEM_PROCESS_INFORMATION as P, SYSTEM_THREAD_INFORMATION as T,
    };
    // KTHREAD_STATE's Waiting, for KWAIT_REASON's Executive or Suspended; the list grew, for the
    // mismatch.
    const WAITING: u32 = 5;
    const EXECUTIVE: u32 = 0;
    const SUSPENDED: u32 = 5;
    const LENGTH_MISMATCH: i32 = 0xC000_0004_u32 as i32;
    // u64s, so every entry the kernel lays out is aligned.
    let mut buf = vec![0u64; 1 << 17];
    loop {
        let mut len = 0;
        let bytes = (buf.len() * 8) as u32;
        let at = buf.as_mut_ptr().cast();
        let status =
            unsafe { NtQuerySystemInformation(SystemProcessInformation, at, bytes, &mut len) };
        if status >= 0 {
            break;
        }
        if status != LENGTH_MISMATCH || buf.len() >= 1 << 24 {
            return;
        }
        let more = (len as usize / 8 + 1).max(buf.len() * 2);
        buf.resize(more, 0);
    }
    let (base, mut at) = (buf.as_ptr().cast::<u8>(), 0);
    loop {
        let p = unsafe { &*base.add(at).cast::<P>() };
        let pid = p.UniqueProcessId as usize as u32;
        if pid != 0 && p.NumberOfThreads > 0 {
            // CreateTime sits at Reserved1[24..32] (100 ns ticks since 1601); Reserved2 is InheritedFromUniqueProcessId.
            let ticks = u64::from_le_bytes(p.Reserved1[24..32].try_into().unwrap());
            if let Some(start_us) = ticks.checked_sub(116_444_736_000_000_000).map(|t| t / 10) {
                let first = unsafe { base.add(at + size_of::<P>()).cast::<T>() };
                let threads =
                    unsafe { std::slice::from_raw_parts(first, p.NumberOfThreads as usize) };
                // A thread in a kernel wait, as a pipe's read, takes its suspension only once it returns.
                let held = |t: &T| t.ThreadState == WAITING && t.WaitReason == SUSPENDED;
                let kernel = |t: &T| t.ThreadState == WAITING && t.WaitReason == EXECUTIVE;
                let stopped =
                    threads.iter().any(held) && threads.iter().all(|t| held(t) || kernel(t));
                let ppid = p.Reserved2 as usize as u32;
                if !visit(pid, ppid, start_us, stopped) {
                    return;
                }
            }
        }
        if p.NextEntryOffset == 0 {
            return;
        }
        at += p.NextEntryOffset as usize;
    }
}

pub fn info(pid: i32) -> Option<Proc> {
    let pid = u32::try_from(pid).ok().filter(|p| *p != 0)?;
    let p = query(pid)?;
    if !win::live(&p) {
        return None;
    }
    let start_us = win::start_us(&p)?;
    let ppid = win::parent(&p)?;
    let mut stopped = false;
    walk_system_procs(|p_pid, _, _, p_stopped| {
        if p_pid == pid {
            stopped = p_stopped;
            return false;
        }
        true
    });
    Some(Proc {
        pid: pid as i32,
        ppid: ppid as i32,
        pgid: pgid_of(&p),
        sid: 0,
        start_us,
        stopped,
        zombie: false,
    })
}

/// A process's arguments, split as its C runtime would, without reading its environment.
pub(super) fn argv(pid: i32) -> Option<Vec<String>> {
    let pid = u32::try_from(pid).ok()?;
    let line = win::cmdline(&query(pid)?)?;
    Some(
        win::split(&line)
            .into_iter()
            .map(|a| a.replace('\\', "/"))
            .collect(),
    )
}

/// A process's arguments, split as its C runtime would, and its environment.
pub(super) fn args(pid: i32) -> Option<(Vec<String>, Vec<String>)> {
    let u = u32::try_from(pid).ok()?;
    Some((argv(pid)?, win::environ(u).unwrap_or_default()))
}

/// The session hosts whose jobs hold `pid`, nearest (latest-started) first: each one's pid, start
/// and the session folder it was started for. A child can't leave its host's job unless it broke
/// away, and can't join one, so this can't be faked the way a parent pid could.
pub fn hosts_above(pid: i32) -> Option<Vec<(i32, u64, String)>> {
    let me = u32::try_from(pid).ok()?;
    let mut found = vec![];
    for (host, start) in win::jobs(HOST).into_iter().filter(|(h, _)| *h != me) {
        let Some(job) = win::open_job(HOST, host, start) else {
            // An elevated host's job is closed to a medium daemon: a caller whose environment
            // can't be read either may be in it, so it can't be placed.
            win::environ(me)?;
            continue;
        };
        if !win::members(&job).contains(&me) {
            continue;
        }
        if !query(host).is_some_and(|p| win::live(&p) && win::start_us(&p) == Some(start)) {
            continue;
        }
        let (argv, _) = args(host as i32)?;
        found.push((host as i32, start, argv.get(1)?.clone()));
    }
    found.sort_by_key(|h| std::cmp::Reverse(h.1));
    Some(found)
}

/// The file a process runs.
pub(super) fn exe(pid: i32) -> Option<PathBuf> {
    let p = query(u32::try_from(pid).ok()?)?;
    let mut buf = vec![0u16; 32768];
    let mut len = buf.len() as u32;
    if unsafe { QueryFullProcessImageNameW(p.0, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len) }
        == 0
    {
        return None;
    }
    Some(PathBuf::from(String::from_utf16_lossy(
        &buf[..len as usize],
    )))
}

/// The folder a process works in, from its own memory: the same user's processes only. Resolved as
/// `canonical` resolves a stored path, so a junction or another case names the same folder.
pub fn cwd(pid: i32) -> Option<PathBuf> {
    crate::canonical(win::cwd(u32::try_from(pid).ok()?)?).ok()
}

/// The TCP ports a process listens on, one it holds on IPv4 and IPv6 once.
pub fn listening(pid: i32) -> BTreeSet<u16> {
    let own = listeners().into_iter().filter(|l| l.1 == pid);
    own.map(|l| l.0).collect()
}

/// Every TCP port listened on, on any address, with its process.
pub fn listeners() -> Vec<(u16, i32)> {
    let mut found = vec![];
    // MIB_TCPROW_OWNER_PID and MIB_TCP6ROW_OWNER_PID in u32 words: (size, local port, owner).
    for (family, words, port, owner) in [(AF_INET, 6, 2, 5), (AF_INET6, 14, 5, 13)] {
        let mut size = 0u32;
        let null = std::ptr::null_mut();
        let class = TCP_TABLE_OWNER_PID_LISTENER;
        unsafe { GetExtendedTcpTable(null, &mut size, 0, family as u32, class, 0) };
        let mut buf = vec![0u32; size as usize / 4 + 64];
        size = (buf.len() * 4) as u32;
        let at = buf.as_mut_ptr().cast();
        if unsafe { GetExtendedTcpTable(at, &mut size, 0, family as u32, class, 0) } != 0 {
            continue;
        }
        let n = buf[0] as usize;
        for row in buf[1..].chunks_exact(words).take(n) {
            found.push((u16::from_be(row[port] as u16), row[owner] as i32));
        }
    }
    found
}

/// Not known here: see STDIO_KNOWN.
pub(super) fn stdio(_pid: i32) -> Option<[u64; 2]> {
    None
}

pub fn all() -> Vec<Proc> {
    let groups = pgids();
    let mut out = Vec::new();
    walk_system_procs(|pid, ppid, start_us, stopped| {
        out.push(Proc {
            pid: pid as i32,
            ppid: ppid as i32,
            pgid: groups.get(&pid).map_or(0, |g| g.0),
            sid: 0,
            start_us,
            stopped,
            zombie: false,
        });
        true
    });
    out
}

/// A process's children now: those naming it as parent that started after it did, since a dead
/// parent's pid can be reused and Windows never reparents.
pub fn children(pid: i32) -> Vec<i32> {
    let Some(p) = u32::try_from(pid).ok().filter(|&p| p != 0).and_then(query) else {
        return vec![];
    };
    if !win::live(&p) {
        return vec![];
    }
    let Some(start) = win::start_us(&p) else {
        return vec![];
    };
    let mut out = Vec::new();
    walk_system_procs(|child, ppid, child_start, _| {
        if ppid as i32 == pid && child as i32 != pid && child_start >= start {
            out.push(child as i32);
        }
        true
    });
    out
}

/// Ends every process of the group's job; how many there were. The job's own name carries the
/// leader's start, so a reused pid names no job [D97 D100].
pub fn kill_group(pgid: i32, not_before_us: u64) -> usize {
    let Some(job) = u32::try_from(pgid)
        .ok()
        .and_then(|g| win::open_job(GROUP, g, not_before_us))
    else {
        return 0;
    };
    let n = win::members(&job).len();
    win::terminate(&job);
    n
}

/// Windows has no TERM to send a group: the polite stop is the runner's own (Ctrl-C on its
/// terminal, or its input closed). Counts the group's live members.
pub fn term_group(pgid: i32, not_before_us: u64) -> usize {
    u32::try_from(pgid)
        .ok()
        .and_then(|g| win::open_job(GROUP, g, not_before_us))
        .map_or(0, |job| win::members(&job).len())
}

/// Starts a child this process waits on itself, with no console window of its own.
pub fn spawn(command: &mut std::process::Command) -> io::Result<std::process::Child> {
    use std::os::windows::process::CommandExt;
    command
        .creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW)
        .spawn()
}

/// Whether a process with this pid is running now, whoever's it is.
pub fn alive(pid: i32) -> bool {
    u32::try_from(pid)
        .ok()
        .and_then(query)
        .is_some_and(|p| win::live(&p))
}

/// Windows has no TERM for one process: a selected one is only ever ended outright.
pub fn term_checked(_pid: i32, _start_us: u64) {}

/// Ends the process if it's still the one that started at `start_us`, through the one handle that
/// was checked, so a pid reused in between is never hit [D97 D100].
pub fn kill_checked(pid: i32, start_us: u64) {
    use windows_sys::Win32::System::Threading::{PROCESS_TERMINATE, TerminateProcess};
    let Some(p) = u32::try_from(pid)
        .ok()
        .and_then(|pid| win::open(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE))
    else {
        return;
    };
    if win::live(&p) && win::start_us(&p) == Some(start_us) {
        unsafe { TerminateProcess(p.0, 1) };
    }
}

/// Private bytes, the figure Task Manager shows as Memory.
pub fn footprint(pid: i32) -> Option<u64> {
    let p = query(u32::try_from(pid).ok()?)?;
    let mut c = PROCESS_MEMORY_COUNTERS_EX {
        cb: size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32,
        ..Default::default()
    };
    let at = (&mut c as *mut PROCESS_MEMORY_COUNTERS_EX).cast::<PROCESS_MEMORY_COUNTERS>();
    (unsafe { K32GetProcessMemoryInfo(p.0, at, c.cb) } != 0).then_some(c.PrivateUsage as u64)
}

/// The extensions a bare name may run with, PATHEXT's or Windows' own default.
pub fn pathext() -> Vec<String> {
    std::env::var("PATHEXT")
        .unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into())
        .split(';')
        .filter(|e| !e.is_empty())
        .map(|e| e.to_ascii_lowercase())
        .collect()
}

/// The file `program` names: a path against `cwd`, a bare name along `path`, each tried as given
/// and with PATHEXT's extensions, as CreateProcess and cmd find it.
pub fn find(program: &str, path: Option<&str>, cwd: &str) -> Option<PathBuf> {
    let exts = pathext();
    let try_in = |dir: &Path| {
        let base = dir.join(program);
        let has = base.extension().is_some_and(|e| {
            exts.contains(&format!(".{}", e.to_string_lossy().to_ascii_lowercase()))
        });
        (has.then(|| base.clone()).into_iter())
            .chain(
                exts.iter()
                    .map(|e| PathBuf::from(format!("{}{e}", base.display()))),
            )
            .find(|p| p.is_file())
    };
    if program.contains(['/', '\\']) {
        return try_in(Path::new(cwd));
    }
    let dirs = path.map_or_else(|| std::env::var("PATH").unwrap_or_default(), String::from);
    dirs.split(';')
        .filter(|d| !d.is_empty())
        .find_map(|d| try_in(Path::new(d)))
}

/// Fails as CreateProcess would for a program that isn't there.
pub fn runnable(program: &str, path: Option<&str>, cwd: &str) -> io::Result<()> {
    find(program, path, cwd)
        .map(|_| ())
        .ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))
}
