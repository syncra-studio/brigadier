//! Toolhelp snapshots for the list, and the creation time as microseconds since 1970. Each act
//! holds the process's handle from the start-time check on, so its pid can't be reused meanwhile.

use brigadier_frames::win::{cmdline, handle, live, open, processes, start_us, threads};
use std::collections::HashSet;
use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::System::Threading::{
    GetProcessIdOfThread, OpenThread, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
    ResumeThread, SuspendThread, THREAD_QUERY_LIMITED_INFORMATION, THREAD_SUSPEND_RESUME,
    TerminateProcess,
};

pub fn starts() -> Vec<(u32, u64)> {
    processes()
        .iter()
        .filter_map(|e| {
            let p = open(e.th32ProcessID, PROCESS_QUERY_LIMITED_INFORMATION)?;
            Some((e.th32ProcessID, start_us(&p)?))
        })
        .collect()
}

/// A pgid is frames' group: the pid of the child whose job holds the process, else 0.
pub fn ps() {
    // Not itself: ps isn't listed on the other systems either.
    let me = std::process::id();
    let groups: std::collections::HashMap<i32, i32> = (brigadier_frames::procs::all().iter())
        .map(|p| (p.pid, p.pgid))
        .collect();
    for e in processes()
        .iter()
        .filter(|e| e.th32ProcessID != 0 && e.th32ProcessID != me)
    {
        let name = String::from_utf16_lossy(
            &e.szExeFile[..e.szExeFile.iter().position(|&c| c == 0).unwrap_or(260)],
        );
        let (start, line) = open(e.th32ProcessID, PROCESS_QUERY_LIMITED_INFORMATION)
            .map_or((0, None), |p| (start_us(&p).unwrap_or(0), cmdline(&p)));
        let cmd = line
            .filter(|l| !l.is_empty())
            .unwrap_or(name)
            .replace(['\r', '\n'], " ");
        let pgid = groups.get(&(e.th32ProcessID as i32)).copied().unwrap_or(0);
        println!(
            "{} {pgid} {} {start} R {cmd}",
            e.th32ProcessID, e.th32ParentProcessID
        );
    }
}

/// Every thread of the process, each opened and proven still its own before it's touched.
fn each_thread(pid: u32, mut act: impl FnMut(u32, HANDLE)) {
    for tid in threads(pid) {
        let access = THREAD_SUSPEND_RESUME | THREAD_QUERY_LIMITED_INFORMATION;
        let Some(t) = handle(unsafe { OpenThread(access, 0, tid) }) else {
            continue;
        };
        if unsafe { GetProcessIdOfThread(t.0) } == pid {
            act(tid, t.0);
        }
    }
}

pub fn signal(pid: u32, start: u64, sig: &str) -> bool {
    let Some(p) = open(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE) else {
        return false;
    };
    if !live(&p) || start_us(&p) != Some(start) {
        return false;
    }
    match sig {
        "SIGKILL" | "SIGTERM" => unsafe { TerminateProcess(p.0, 1) != 0 },
        // Again until a pass finds no thread it hasn't frozen: threads started meanwhile.
        "SIGSTOP" => {
            let mut frozen = HashSet::new();
            loop {
                let before = frozen.len();
                each_thread(pid, |tid, t| {
                    if !frozen.contains(&tid) && unsafe { SuspendThread(t) } != u32::MAX {
                        frozen.insert(tid);
                    }
                });
                if frozen.len() == before {
                    return before > 0;
                }
            }
        }
        "SIGCONT" => {
            let mut any = false;
            each_thread(pid, |_, t| any |= unsafe { ResumeThread(t) } != u32::MAX);
            any
        }
        _ => false,
    }
}
