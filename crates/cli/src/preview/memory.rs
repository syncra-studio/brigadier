//! Memory-pressure check for `brigadier preview` starts: when memory pressure is critical, the
//! preview still starts and reports already-running previews, their owners and their memory.

use super::Preview;
use brigadier_core as core;
use brigadier_frames::{procs, wire};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::Path;

pub(super) struct RunningCopy {
    pub(super) name: String,
    pub(super) owner: String,
    pub(super) bytes: u64,
}

/// Returns `Some(copies)` when system memory pressure is critical, listing every already-running
/// preview across all sessions with its owner and memory footprint. Returns `None` otherwise.
pub(super) fn critical_copies(dir: &Path) -> Option<Vec<RunningCopy>> {
    if !critical() {
        return None;
    }
    let data = dir.parent().and_then(Path::parent).unwrap_or(dir);
    let mine = super::id(dir);
    let all_procs = procs::all();
    let mut copies = Vec::new();
    for sid in core::ids(data) {
        for (name, p) in super::all(data, &sid) {
            let pids = live_pids(&all_procs, &p);
            if pids.is_empty() {
                continue;
            }
            let bytes = pids.into_iter().map(proc_bytes).sum();
            let owner = if sid == mine {
                "yours".into()
            } else {
                sid.clone()
            };
            copies.push(RunningCopy { name, owner, bytes });
        }
    }
    copies.sort_by_key(|c| std::cmp::Reverse(c.bytes));
    Some(copies)
}

/// Attaches the critical-memory warning and list of already-running copies to a preview start reply.
pub(super) fn attach(out: &mut Value, copies: &[RunningCopy]) {
    out["memory_pressure"] = json!("critical");
    out["running_copies"] = json!(
        copies
            .iter()
            .map(|c| json!({
                "name": c.name,
                "owner": c.owner,
                "memory_bytes": c.bytes,
                "memory": format_bytes(c.bytes),
            }))
            .collect::<Vec<_>>()
    );
    let Some(text) = out["text"].as_str() else {
        return;
    };
    let note = if copies.is_empty() {
        "\nWarning: memory pressure is critical. No other previews are running.".to_string()
    } else {
        let mut s = String::from("\nWarning: memory pressure is critical. Already running:");
        for c in copies {
            s.push_str(&format!(
                "\n- {} ({}): {}",
                c.name,
                c.owner,
                format_bytes(c.bytes)
            ));
        }
        s.push_str("\nStop or share one of them to avoid swapping.");
        s
    };
    out["text"] = format!("{text}{note}").into();
}

fn live_pids(all: &[procs::Proc], p: &Preview) -> BTreeSet<i32> {
    let mut pids = BTreeSet::new();
    let members = procs::group(all, p.pid, p.start_us);
    for m in &members {
        pids.insert(m.pid);
        for d in procs::descendants(all, m.pid) {
            pids.insert(d.pid);
        }
    }
    // Include a test copy's detached daemon and its children when running.
    let sock = p.log.with_extension("data").join("daemon.sock");
    if let Some(dpid) = wire::connect_socket(&sock)
        .ok()
        .filter(|s| wire::same_user(s).unwrap_or(false))
        .and_then(|s| wire::peer_pid(&s).ok())
        .filter(|&pid| pid > 0)
    {
        pids.insert(dpid);
        for d in procs::descendants(all, dpid) {
            pids.insert(d.pid);
        }
    }
    pids
}

fn format_bytes(bytes: u64) -> String {
    const MIB: u64 = 1 << 20;
    const GIB: u64 = 1 << 30;
    if bytes == 0 {
        "memory unknown".into()
    } else if bytes >= GIB {
        format!("{:.1} GB", bytes as f64 / GIB as f64)
    } else {
        format!("{} MB", (bytes / MIB).max(1))
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn critical() -> bool {
    let mut level: libc::c_int = 0;
    let mut size = std::mem::size_of::<libc::c_int>();
    let name = b"kern.memorystatus_vm_pressure_level\0";
    let rc = unsafe {
        libc::sysctlbyname(
            name.as_ptr().cast(),
            (&mut level as *mut libc::c_int).cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    rc == 0 && level >= 4
}

#[cfg(target_os = "linux")]
pub(crate) fn critical() -> bool {
    let Ok(text) = std::fs::read_to_string("/proc/meminfo") else {
        return false;
    };
    let kb = |key: &str| {
        text.lines()
            .find_map(|l| {
                l.strip_prefix(key)?
                    .split_ascii_whitespace()
                    .next()?
                    .parse::<u64>()
                    .ok()
            })
            .unwrap_or(0)
    };
    let (total, avail) = (kb("MemTotal:"), kb("MemAvailable:"));
    total > 0 && (avail.saturating_mul(10) < total || avail < 512 * 1024)
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub(crate) fn critical() -> bool {
    false
}

#[cfg(target_os = "macos")]
fn proc_bytes(pid: i32) -> u64 {
    procs::footprint(pid).unwrap_or(0)
}

#[cfg(target_os = "linux")]
fn proc_bytes(pid: i32) -> u64 {
    let Ok(text) = std::fs::read_to_string(format!("/proc/{pid}/status")) else {
        return 0;
    };
    text.lines()
        .find_map(|l| {
            l.strip_prefix("VmRSS:")?
                .split_ascii_whitespace()
                .next()?
                .parse::<u64>()
                .ok()
        })
        .map_or(0, |kb| kb.saturating_mul(1024))
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn proc_bytes(_pid: i32) -> u64 {
    0
}
