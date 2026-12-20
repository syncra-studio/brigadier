//! Measures active non-Rust CPU usage (in cores) across this user's processes so the daemon holds
//! back that many tokens from the Rust pool while pnpm, vite, tsc, swiftc, clang or other tools
//! run. Excludes `rustc` and its direct children (linkers) to avoid double-counting.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

/// Per-process CPU floor (in cores) so idle desktop apps never steal cores from a lone Rust build.
const NON_RUST_PROC_FLOOR: f64 = 0.35;

fn is_rust_comm(comm: &[u8]) -> bool {
    matches!(comm, b"rustc" | b"clippy-driver" | b"miri" | b"rustdoc")
}

/// Returns `(non_rust_cores, any_rustc_alive)` over `elapsed` since the previous snapshot.
pub(super) fn sample_non_rust_cpu(
    prev: &mut HashMap<(i32, u64), u64>,
    elapsed: Duration,
) -> (f64, bool) {
    let procs = sample_procs();
    let rust_pids: HashSet<i32> = procs.iter().filter(|p| p.4).map(|p| p.0).collect();
    let me = std::process::id() as i32;
    let elapsed_ns = elapsed.as_nanos().max(1) as f64;
    let mut next = HashMap::with_capacity(procs.len());
    let mut non_rust = 0.0f64;
    for &(pid, ppid, start, cpu_ns, is_rust) in &procs {
        if pid == me || is_rust || rust_pids.contains(&ppid) {
            continue;
        }
        next.insert((pid, start), cpu_ns);
        if let Some(&old) = prev.get(&(pid, start)) {
            let cores_used = cpu_ns.saturating_sub(old) as f64 / elapsed_ns;
            if cores_used >= NON_RUST_PROC_FLOOR {
                non_rust += cores_used;
            }
        }
    }
    *prev = next;
    (non_rust, !rust_pids.is_empty())
}

#[cfg(target_os = "macos")]
fn sample_procs() -> Vec<(i32, i32, u64, u64, bool)> {
    use std::mem::{MaybeUninit, size_of};
    #[allow(deprecated)]
    fn timebase() -> (u64, u64) {
        static TB: std::sync::OnceLock<(u64, u64)> = std::sync::OnceLock::new();
        *TB.get_or_init(|| {
            let mut info = libc::mach_timebase_info { numer: 1, denom: 1 };
            unsafe { libc::mach_timebase_info(&mut info) };
            (info.numer.max(1) as u64, info.denom.max(1) as u64)
        })
    }
    let (numer, denom) = timebase();
    let n = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
    let mut pids = vec![0i32; n.max(0) as usize + 64];
    let bytes = (pids.len() * size_of::<i32>()) as i32;
    let n = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), bytes) };
    pids.truncate(n.max(0) as usize);
    let short_size = size_of::<libc::proc_bsdshortinfo>() as i32;
    let mut out = Vec::with_capacity(pids.len());
    for pid in pids.into_iter().filter(|&p| p > 0) {
        let mut ru = MaybeUninit::<libc::rusage_info_v4>::zeroed();
        if unsafe { libc::proc_pid_rusage(pid, libc::RUSAGE_INFO_V4, ru.as_mut_ptr().cast()) } != 0
        {
            continue;
        }
        let ru = unsafe { ru.assume_init() };
        let mut short = MaybeUninit::<libc::proc_bsdshortinfo>::zeroed();
        let got = unsafe {
            libc::proc_pidinfo(
                pid,
                libc::PROC_PIDT_SHORTBSDINFO,
                0,
                short.as_mut_ptr().cast(),
                short_size,
            )
        };
        if got != short_size {
            continue;
        }
        let short = unsafe { short.assume_init() };
        let comm: Vec<u8> = short
            .pbsi_comm
            .iter()
            .take_while(|&&c| c != 0)
            .map(|&c| c as u8)
            .collect();
        let cpu_ticks = ru.ri_user_time.saturating_add(ru.ri_system_time);
        let cpu_ns = (cpu_ticks as u128 * numer as u128 / denom as u128) as u64;
        out.push((
            pid,
            short.pbsi_ppid as i32,
            ru.ri_proc_start_abstime,
            cpu_ns,
            is_rust_comm(&comm),
        ));
    }
    out
}

#[cfg(target_os = "linux")]
fn sample_procs() -> Vec<(i32, i32, u64, u64, bool)> {
    use std::fs;
    use std::os::unix::fs::MetadataExt;
    static TCK: std::sync::OnceLock<u64> = std::sync::OnceLock::new();
    let tck = *TCK.get_or_init(|| {
        let t = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
        if t > 0 { t as u64 } else { 100 }
    });
    let uid = unsafe { libc::getuid() };
    let Ok(entries) = fs::read_dir("/proc") else {
        return vec![];
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let Some(pid) = entry
            .file_name()
            .to_str()
            .and_then(|s| s.parse::<i32>().ok())
        else {
            continue;
        };
        let path = entry.path();
        if fs::metadata(&path).ok().is_none_or(|m| m.uid() != uid) {
            continue;
        }
        let Ok(bytes) = fs::read(path.join("stat")) else {
            continue;
        };
        let (Some(open), Some(close)) = (
            bytes.iter().position(|&b| b == b'('),
            bytes.iter().rposition(|&b| b == b')'),
        ) else {
            continue;
        };
        let is_rust = is_rust_comm(&bytes[open + 1..close]);
        let rest = String::from_utf8_lossy(&bytes[close + 1..]);
        let mut fields = rest.split_ascii_whitespace();
        let Some(_) = fields.next() else { continue }; // state
        let Some(ppid) = fields.next().and_then(|s| s.parse::<i32>().ok()) else {
            continue;
        };
        let Some(utime) = fields.nth(9).and_then(|s| s.parse::<u64>().ok()) else {
            continue;
        };
        let Some(stime) = fields.next().and_then(|s| s.parse::<u64>().ok()) else {
            continue;
        };
        let Some(start) = fields.nth(6).and_then(|s| s.parse::<u64>().ok()) else {
            continue;
        };
        let cpu_ns = (utime.saturating_add(stime) as u128 * 1_000_000_000 / tck as u128) as u64;
        out.push((pid, ppid, start, cpu_ns, is_rust));
    }
    out
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn sample_procs() -> Vec<(i32, i32, u64, u64, bool)> {
    vec![]
}
