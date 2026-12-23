//! Linux's sources: `/proc`. A start is the kernel's own since boot, which no clock step or VM
//! pause moves, in microseconds plus this boot's tag, the same numbers brigadier-procs gives
//! [D172 D193].

use super::Proc;
use std::collections::BTreeSet;
use std::fs;
use std::path::PathBuf;
use std::sync::OnceLock;

/// Clock ticks a second, and this boot's tag: its `boot_id` hashed into the start's unused low
/// digits (0-9999 at 100 ticks), so a record from an earlier boot also needs the same pid, tick and
/// tag to match: 1 in 10,000 on top of the pid and tick (proposed, D194).
fn clock() -> Option<(u64, u64)> {
    static CLOCK: OnceLock<Option<(u64, u64)>> = OnceLock::new();
    *CLOCK.get_or_init(|| {
        let tick = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
        let unit = (tick > 0).then(|| (1_000_000 / tick as u64).max(1))?;
        let id = fs::read("/proc/sys/kernel/random/boot_id").unwrap_or_default();
        let hash = (id.trim_ascii().iter()).fold(0xcbf29ce484222325u64, |h, b| {
            (h ^ *b as u64).wrapping_mul(0x100000001b3)
        });
        Some((tick as u64, hash % unit))
    })
}

fn now_us(clock: libc::clockid_t) -> u64 {
    let mut t = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    unsafe { libc::clock_gettime(clock, &mut t) };
    t.tv_sec as u64 * 1_000_000 + t.tv_nsec as u64 / 1000
}

/// How long ago the process that started at `start_us` began, on the time since boot.
pub fn age_us(start_us: u64) -> u64 {
    let tag = clock().map_or(0, |c| c.1);
    now_us(libc::CLOCK_BOOTTIME).saturating_sub(start_us.saturating_sub(tag))
}

/// When it began by the wall clock, to set beside the agent's event times, which were logged by
/// the clock of their moment: its since-boot start plus the wall clock's lead over the time since
/// boot as this process last saw it by then, so a step after it began doesn't move it. One begun
/// after a step this process hasn't looked past yet gets the lead from before: an estimate across
/// a step (D193).
pub fn wall_us(start_us: u64) -> u64 {
    use std::sync::Mutex;
    // Each lead this process saw, by the time since boot it saw it at: one a step, from its first look.
    static LEADS: Mutex<Vec<(u64, i64)>> = Mutex::new(Vec::new());
    let boot = now_us(libc::CLOCK_BOOTTIME);
    let lead = now_us(libc::CLOCK_REALTIME) as i64 - boot as i64;
    let mut leads = LEADS.lock().unwrap_or_else(|e| e.into_inner());
    // Read apart, the two clocks differ by microseconds; a step is a second or more.
    if leads.last().is_none_or(|l| l.1.abs_diff(lead) > 100_000) {
        leads.push((boot, lead));
    }
    let born = start_us.saturating_sub(clock().map_or(0, |c| c.1));
    let then = (leads.iter().rev().find(|l| l.0 <= born)).or(leads.first());
    (born as i64 + then.map_or(lead, |l| l.1)).max(0) as u64
}

/// `/proc/<pid>/stat`'s fields after the name, which may hold spaces and parentheses: state is
/// the first, then ppid, pgrp, session, and the start in ticks is the 20th.
pub fn info(pid: i32) -> Option<Proc> {
    let text = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let rest = text.get(text.rfind(')')? + 1..)?;
    let mut fields = rest.split_ascii_whitespace();
    let state = fields.next()?;
    let ppid = fields.next()?.parse::<i32>().ok()?;
    let pgid = fields.next()?.parse::<i32>().ok()?;
    let sid = fields.next()?.parse::<i32>().ok()?;
    let start_ticks = fields.nth(15)?.parse::<u64>().ok()?;
    let (tick, tag) = clock()?;
    Some(Proc {
        pid,
        ppid,
        pgid,
        sid,
        start_us: start_ticks * 1_000_000 / tick + tag,
        stopped: matches!(state, "T" | "t"),
        zombie: matches!(state, "Z" | "X"),
    })
}

fn words(pid: i32, file: &str) -> Option<Vec<String>> {
    let bytes = fs::read(format!("/proc/{pid}/{file}")).ok()?;
    Some(
        (bytes.split(|b| *b == 0))
            .filter(|w| !w.is_empty())
            .map(|w| String::from_utf8_lossy(w).into_owned())
            .collect(),
    )
}

/// A process's arguments, without reading its environment.
pub(super) fn argv(pid: i32) -> Option<Vec<String>> {
    words(pid, "cmdline")
}

/// A process's arguments and the environment it was started with, from the kernel. Only the
/// same user's processes answer, as on macOS: `environ` is the owner's alone.
pub(super) fn args(pid: i32) -> Option<(Vec<String>, Vec<String>)> {
    Some((words(pid, "cmdline")?, words(pid, "environ")?))
}

/// A process's parent and short name, for every user's processes.
pub(super) fn short(pid: i32) -> Option<(i32, Vec<u8>)> {
    let text = fs::read(format!("/proc/{pid}/stat")).ok()?;
    let open = text.iter().position(|b| *b == b'(')?;
    let close = text.iter().rposition(|b| *b == b')')?;
    let name = text.get(open + 1..close)?.to_vec();
    let rest = String::from_utf8_lossy(text.get(close + 1..)?).into_owned();
    Some((rest.split_whitespace().nth(1)?.parse().ok()?, name))
}

/// The file a process runs.
pub(super) fn exe(pid: i32) -> Option<PathBuf> {
    fs::read_link(format!("/proc/{pid}/exe")).ok()
}

/// The folder a process works in. Only the same user's processes answer.
pub fn cwd(pid: i32) -> Option<PathBuf> {
    fs::read_link(format!("/proc/{pid}/cwd")).ok()
}

/// The kernel's id of each socket, pipe or the like a process holds open, by fd: `socket:[id]`.
fn fd_link(pid: i32, fd: &str) -> Option<String> {
    let link = fs::read_link(format!("/proc/{pid}/fd/{fd}")).ok()?;
    link.to_str().map(str::to_owned)
}

fn inode(link: &str, kind: &str) -> Option<u64> {
    link.strip_prefix(kind)?
        .strip_prefix(":[")?
        .strip_suffix(']')?
        .parse()
        .ok()
}

/// The TCP ports a process listens on, one it holds on IPv4 and IPv6 once. Only the same user's
/// processes answer.
pub fn listening(pid: i32) -> BTreeSet<u16> {
    let socks: BTreeSet<u64> = (fs::read_dir(format!("/proc/{pid}/fd"))
        .into_iter()
        .flatten())
    .filter_map(|e| fd_link(pid, e.ok()?.file_name().to_str()?))
    .filter_map(|l| inode(&l, "socket"))
    .collect();
    let mut ports = BTreeSet::new();
    if socks.is_empty() {
        return ports;
    }
    for table in ["tcp", "tcp6"] {
        let text = fs::read_to_string(format!("/proc/{pid}/net/{table}")).unwrap_or_default();
        for line in text.lines().skip(1) {
            // sl local rem st tx:rx tr:when retrnsmt uid timeout inode
            let mut f = line.split_ascii_whitespace();
            let (Some(local), Some("0A"), Some(ino)) = (f.nth(1), f.nth(1), f.nth(5)) else {
                continue;
            };
            let port = local
                .rsplit(':')
                .next()
                .and_then(|p| u16::from_str_radix(p, 16).ok());
            if let (Some(port), Ok(ino)) = (port, ino.parse::<u64>())
                && socks.contains(&ino)
            {
                ports.insert(port);
            }
        }
    }
    ports
}

/// The pipe or socket ends a process has as its stdin and stdout, by the kernel's own ids: the same
/// in another one it passed them on to. None when either is neither.
pub(super) fn stdio(pid: i32) -> Option<[u64; 2]> {
    let end = |fd| {
        let link = fd_link(pid, fd)?;
        inode(&link, "pipe").or_else(|| inode(&link, "socket"))
    };
    Some([end("0")?, end("1")?])
}

pub fn all() -> Vec<Proc> {
    (fs::read_dir("/proc").into_iter().flatten())
        .filter_map(|e| e.ok()?.file_name().to_str()?.parse::<i32>().ok())
        .filter_map(info)
        .filter(|p| !p.zombie)
        .collect()
}

/// A process's children now, from each of its threads' `children`; every process's record only
/// where the kernel keeps no such list.
pub fn children(pid: i32) -> Vec<i32> {
    let Ok(tasks) = fs::read_dir(format!("/proc/{pid}/task")) else {
        return vec![];
    };
    let mut found: Vec<i32> = vec![];
    for task in tasks.flatten() {
        let dir = task.path();
        match fs::read_to_string(dir.join("children")) {
            Ok(text) => found.extend(
                text.split_ascii_whitespace()
                    .filter_map(|p| p.parse::<i32>().ok()),
            ),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && !dir.exists() => continue,
            Err(_) => {
                let all = all();
                return all
                    .iter()
                    .filter(|p| p.ppid == pid)
                    .map(|p| p.pid)
                    .collect();
            }
        }
    }
    found
}
