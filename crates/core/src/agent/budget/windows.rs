//! Windows build pool: a named semaphore with one count per core is the jobserver, passed to
//! `rustc` as `--jobserver-auth=<name>` (how GNU make and Cargo's `jobserver` crate share one on
//! Windows). Each wrapped `rustc` also owns a named slot mutex while it holds its count, so a
//! killed build's count comes back: whoever next finds that mutex abandoned returns the count.

use super::{HELD, Status};
use std::ffi::OsString;
use std::io::Write;
use std::path::Path;
use std::process::{self, Command};
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use windows_sys::Win32::Foundation::{
    CloseHandle, HANDLE, WAIT_ABANDONED, WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows_sys::Win32::System::Threading::{
    CreateMutexW, CreateSemaphoreW, MUTEX_MODIFY_STATE, OpenMutexW, OpenSemaphoreW, ReleaseMutex,
    ReleaseSemaphore, SEMAPHORE_MODIFY_STATE, SYNCHRONIZATION_SYNCHRONIZE, WaitForSingleObject,
};

const SEM: &str = "brigadier-budget";
/// Owned by the daemon while it runs the pool.
const POOL: &str = "brigadier-budget-pool";

fn slot_name(i: usize) -> String {
    format!("brigadier-budget-t{i}")
}

fn wide(name: &str) -> Vec<u16> {
    name.encode_utf16().chain([0]).collect()
}

fn cores() -> usize {
    std::thread::available_parallelism()
        .map_or(4, |n| n.get())
        .clamp(1, 1024)
}

fn open_sem() -> Option<HANDLE> {
    let access = SYNCHRONIZATION_SYNCHRONIZE | SEMAPHORE_MODIFY_STATE;
    let h = unsafe { OpenSemaphoreW(access, 0, wide(SEM).as_ptr()) };
    (!h.is_null()).then_some(h)
}

fn open_mutex(name: &str) -> Option<HANDLE> {
    let access = SYNCHRONIZATION_SYNCHRONIZE | MUTEX_MODIFY_STATE;
    let h = unsafe { OpenMutexW(access, 0, wide(name).as_ptr()) };
    (!h.is_null()).then_some(h)
}

/// Takes slot `m` if free. One its holder died with gives that holder's count back.
fn take(m: HANDLE, sem: HANDLE) -> bool {
    match unsafe { WaitForSingleObject(m, 0) } {
        WAIT_OBJECT_0 => true,
        WAIT_ABANDONED => {
            unsafe { ReleaseSemaphore(sem, 1, null_mut()) };
            true
        }
        _ => false,
    }
}

/// Whether the daemon still owns the pool; a dead one's mutex is let go at once.
fn daemon_alive(pool: HANDLE) -> bool {
    if unsafe { WaitForSingleObject(pool, 0) } == WAIT_TIMEOUT {
        return true;
    }
    unsafe { ReleaseMutex(pool) };
    false
}

pub(super) fn wrapper_path() -> String {
    let exe = brigadier_frames::beside("brigadier");
    if exe.is_file() {
        exe.display().to_string()
    } else {
        "brigadier".into()
    }
}

fn is_rustc(arg: &OsString) -> bool {
    let Some(name) = Path::new(arg).file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let name = name.to_ascii_lowercase();
    let name = name.strip_suffix(".exe").unwrap_or(&name);
    matches!(name, "rustc" | "clippy-driver" | "miri")
}

/// Fast path at the very top of `brigadier`'s `main`: Cargo runs `brigadier.exe rustc …`, or
/// `brigadier.exe <workspace wrapper>.exe rustc …`. Returns at once for every other command.
pub(super) fn wrap() {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    let wrapped = match args.as_slice() {
        [first, ..] if is_rustc(first) => true,
        [first, second, ..] => {
            let first = Path::new(first);
            is_rustc(second)
                && first
                    .extension()
                    .is_some_and(|e| e.eq_ignore_ascii_case("exe"))
                && first.is_file()
        }
        _ => false,
    };
    if !wrapped {
        return;
    }
    let inner = super::inner::resolve();
    let mut cmd = Command::new(inner.as_ref().unwrap_or(&args[0]));
    cmd.args(&args[usize::from(inner.is_none())..]);
    // A nested rustc never waits twice; with no daemon or semaphore it runs at once.
    let held = std::env::var_os(HELD).is_none().then(Held::take).flatten();
    if held.is_some() {
        cmd.env(HELD, "1")
            .env("CARGO_MAKEFLAGS", format!("--jobserver-auth={SEM}"));
    }
    let status = cmd.status();
    drop(held);
    match status {
        Ok(s) => process::exit(s.code().unwrap_or(1)),
        Err(e) => {
            let _ = writeln!(std::io::stderr(), "brigadier rustc wrapper: {e}");
            process::exit(127);
        }
    }
}

struct Held {
    sem: HANDLE,
    slot: Option<HANDLE>,
}

impl Held {
    fn take() -> Option<Self> {
        let sem = open_sem()?;
        let pool = open_mutex(POOL)?;
        loop {
            match unsafe { WaitForSingleObject(sem, 1000) } {
                WAIT_OBJECT_0 => break,
                WAIT_TIMEOUT if daemon_alive(pool) => {}
                _ => return None,
            }
        }
        let slots: Vec<HANDLE> = (0..cores())
            .filter_map(|i| open_mutex(&slot_name(i)))
            .collect();
        // Still runs with its count if no slot frees up; only a kill would then leak it.
        let slot = (0..20).find_map(|_| {
            let got = slots.iter().copied().find(|&m| take(m, sem));
            if got.is_none() {
                std::thread::sleep(Duration::from_millis(1));
            }
            got
        });
        Some(Self { sem, slot })
    }
}

impl Drop for Held {
    /// Frees the slot before the count, so a kill in between never returns a count twice.
    fn drop(&mut self) {
        if let Some(m) = self.slot {
            unsafe { ReleaseMutex(m) };
        }
        unsafe { ReleaseSemaphore(self.sem, 1, null_mut()) };
    }
}

pub(super) fn spawn(stop: &'static AtomicBool) {
    let _ = std::thread::Builder::new()
        .name("budget-pool".into())
        .spawn(move || run(stop));
}

fn run(stop: &AtomicBool) {
    let tick = Duration::from_millis(500);
    let total = cores();
    let pool = unsafe { CreateMutexW(null(), 0, wide(POOL).as_ptr()) };
    let sem = unsafe { CreateSemaphoreW(null(), total as i32, total as i32, wide(SEM).as_ptr()) };
    // Held open for the daemon's life, so a slot a killed build abandons stays to be found.
    let slots: Vec<HANDLE> = (0..total)
        .map(|i| unsafe { CreateMutexW(null(), 0, wide(&slot_name(i)).as_ptr()) })
        .collect();
    if pool.is_null() || sem.is_null() || slots.iter().any(|m| m.is_null()) {
        return;
    }
    // One daemon runs the pool; another waits its turn.
    while !matches!(
        unsafe { WaitForSingleObject(pool, 0) },
        WAIT_OBJECT_0 | WAIT_ABANDONED
    ) {
        if stop.load(Ordering::Relaxed) {
            return;
        }
        std::thread::sleep(tick);
    }
    let mut was_idle = false;
    while !stop.load(Ordering::Relaxed) {
        let free = slots
            .iter()
            .filter(|&&m| take(m, sem) && unsafe { ReleaseMutex(m) } != 0)
            .count();
        // Counts a killed rustc's own threads held come back once nothing has built for a tick.
        let idle = free == total;
        if idle && was_idle {
            while unsafe { ReleaseSemaphore(sem, 1, null_mut()) } != 0 {}
        }
        was_idle = idle;
        std::thread::sleep(tick);
    }
    unsafe { ReleaseMutex(pool) };
}

/// Live counts for `brigadier sessions`: builds holding a slot (not their extra threads).
pub(super) fn status() -> Option<Status> {
    let sem = open_sem()?;
    let pool = open_mutex(POOL)?;
    let alive = daemon_alive(pool);
    let total = cores();
    let mut out = 0;
    for m in (0..total).filter_map(|i| open_mutex(&slot_name(i))) {
        if take(m, sem) {
            unsafe { ReleaseMutex(m) };
        } else {
            out += 1;
        }
        unsafe { CloseHandle(m) };
    }
    unsafe {
        CloseHandle(pool);
        CloseHandle(sem);
    }
    alive.then_some(Status {
        out,
        total,
        waiting: 0,
        checks: 0,
    })
}
