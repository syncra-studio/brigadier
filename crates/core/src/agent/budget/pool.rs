//! Daemon-side manager for the per-user build token pool: creates and repairs the named pipe,
//! recovers tokens leaked by killed builds, drops duplicates, and holds back tokens while
//! non-Rust tools (pnpm, vite, tsc, swiftc, clang…) burn CPU so Rust yields.

use super::cpu::sample_non_rust_cpu;
use super::queue;
use super::unix::{
    MAX_TOKENS, cores, count_waiters, dir, ensure_private_dir, is_our_fifo, open_fifo, root_dir,
    same_file, token_byte, token_index,
};
use brigadier_frames::{private, take_lock};
use std::collections::HashMap;
use std::ffi::CString;
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const TICK: Duration = Duration::from_millis(500);
/// Slower idle cadence when every token is free in the FIFO, no build waits and no check is queued:
/// a starting `rustc` takes a token straight from the FIFO without waiting for this thread.
const IDLE_TICK: Duration = Duration::from_secs(2);
const CPU_SAMPLE: Duration = Duration::from_secs(1);
/// Grace before reissuing a token missing with no live wrappers (avoids racing a brand-new
/// wrapper between its FIFO read and `t<idx>` lock).
const IDLE_LEAK_GRACE: Duration = Duration::from_secs(1);
/// Safety net for a codegen token leaked by a killed rustc while another build keeps running.
const CODEGEN_LEAK_GRACE: Duration = Duration::from_secs(60);

static SLEEP_LOCK: Mutex<()> = Mutex::new(());
static SLEEP_WAKE: Condvar = Condvar::new();

pub(super) fn wake() {
    let _g = SLEEP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    SLEEP_WAKE.notify_all();
}

pub(super) fn spawn(stop: &'static AtomicBool) {
    let _ = thread::Builder::new()
        .name("budget-pool".into())
        .spawn(move || run(stop));
}

fn run(stop: &'static AtomicBool) {
    while !stop.load(Ordering::Relaxed) {
        match Pool::try_open() {
            Ok(Some(mut pool)) => {
                while !stop.load(Ordering::Relaxed) {
                    let Some(idle) = pool.tick() else {
                        break;
                    };
                    sleep_until(stop, if idle { IDLE_TICK } else { TICK });
                }
            }
            Ok(None) => sleep_until(stop, Duration::from_secs(1)),
            Err(_) => sleep_until(stop, Duration::from_secs(2)),
        }
    }
}

fn sleep_until(stop: &AtomicBool, dur: Duration) {
    let end = Instant::now() + dur;
    let mut g = SLEEP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    while !stop.load(Ordering::Relaxed) {
        let left = end.saturating_duration_since(Instant::now());
        if left.is_zero() {
            break;
        }
        let (guard, wait) = SLEEP_WAKE
            .wait_timeout(g, left)
            .unwrap_or_else(|e| e.into_inner());
        g = guard;
        if wait.timed_out() {
            break;
        }
    }
}

struct Pool {
    dir: PathBuf,
    total: usize,
    lock: File,
    fifo: File,
    held_back: Vec<usize>,
    unseen_since: Vec<Option<Instant>>,
    cpu_prev: HashMap<(i32, u64), u64>,
    cpu_at: Option<Instant>,
    want_hold: usize,
    last_state: Option<(usize, usize, usize)>,
}

impl Pool {
    fn try_open() -> io::Result<Option<Self>> {
        let root = root_dir();
        ensure_private_dir(&root)?;
        let dir = dir();
        ensure_private_dir(&dir)?;
        ensure_private_dir(&dir.join("wait"))?;
        let Some(lock) = take_lock(&dir.join("pool.lock"))? else {
            return Ok(None);
        };
        let total = cores();
        ensure_token_files(&dir, total);
        let (fifo, created) = ensure_fifo(&dir.join("fifo"))?;
        let mut pool = Self {
            dir,
            total,
            lock,
            fifo,
            held_back: Vec::new(),
            unseen_since: vec![None; total],
            cpu_prev: HashMap::new(),
            cpu_at: None,
            want_hold: 0,
            last_state: None,
        };
        pool.initial_fill(created);
        Ok(Some(pool))
    }

    fn reset_idle(&mut self) {
        self.want_hold = 0;
        self.cpu_prev.clear();
        self.cpu_at = None;
    }

    fn initial_fill(&mut self, created: bool) {
        self.held_back.clear();
        self.unseen_since.fill(None);
        self.reset_idle();
        let mut in_fifo = if created {
            [true; MAX_TOKENS]
        } else {
            drain_fifo(&self.fifo, self.total)
        };
        if !created {
            let empty_fifo = !in_fifo[..self.total].contains(&true);
            let mut wrapper_locked = 0usize;
            let mut clean_missing = [false; MAX_TOKENS];
            for idx in 0..self.total {
                if in_fifo[idx] {
                    continue;
                }
                match check_token_file(&self.dir, idx) {
                    TokenFile::Locked => wrapper_locked += 1,
                    TokenFile::Leaked => in_fifo[idx] = true,
                    TokenFile::Clean => clean_missing[idx] = true,
                }
            }
            let now = Instant::now();
            for idx in 0..self.total {
                if !clean_missing[idx] {
                    continue;
                }
                if wrapper_locked == 0 && empty_fifo {
                    in_fifo[idx] = true;
                } else {
                    self.unseen_since[idx] = Some(now);
                }
            }
        }
        write_tokens(&self.fifo, &in_fifo[..self.total]);
        let free = in_fifo[..self.total].iter().filter(|&&x| x).count();
        self.write_state(self.total.saturating_sub(free), 0);
    }

    /// No Rust build runs: every token back in the pipe. It still measures while a check waits.
    fn finish_idle(&mut self, in_fifo: &mut [bool; MAX_TOKENS], queued: bool) {
        for idx in self.held_back.drain(..) {
            if idx < self.total {
                in_fifo[idx] = true;
            }
        }
        self.unseen_since.fill(None);
        match queued {
            true => self.sample(),
            false => self.reset_idle(),
        }
        write_tokens(&self.fifo, &in_fifo[..self.total]);
        self.write_state(0, 0);
    }

    /// Non-Rust CPU each second: how many tokens Rust yields, and, from the second sample on, the
    /// busy cores a waiting check reads. Rust's own tokens aren't busy to it: Rust yields to it.
    fn sample(&mut self) {
        let elapsed = match self.cpu_at {
            None => CPU_SAMPLE,
            Some(at) if at.elapsed() >= CPU_SAMPLE => at.elapsed(),
            Some(_) => return,
        };
        let measured = self.cpu_at.is_some();
        let non_rust = sample_non_rust_cpu(&mut self.cpu_prev, elapsed);
        self.cpu_at = Some(Instant::now());
        self.want_hold = (non_rust.floor().max(0.0) as usize).min(self.total.saturating_sub(1));
        if measured {
            queue::publish(&self.dir, non_rust.round() as usize, self.total);
        }
    }

    /// Returns `None` if the pool lock/fifo must be reopened, `Some(true)` when completely idle
    /// (every token is in the FIFO, no waiters, no queued checks), or `Some(false)` when active.
    fn tick(&mut self) -> Option<bool> {
        if !same_file(&self.lock, &self.dir.join("pool.lock")) {
            return None;
        }
        let fifo_path = self.dir.join("fifo");
        if !same_file(&self.fifo, &fifo_path) {
            match ensure_fifo(&fifo_path) {
                Ok((f, created)) => {
                    self.fifo = f;
                    self.initial_fill(created);
                    return Some(false);
                }
                Err(_) => return None,
            }
        }
        let waiters = count_waiters(&self.dir, true);
        let queued = queue::waiting() > 0;
        // Fast path when idle: if no tokens are held back or missing and `FIONREAD` confirms all
        // `total` bytes are sitting in the FIFO untouched, avoid draining and rewriting the pipe.
        if waiters == 0
            && !queued
            && self.held_back.is_empty()
            && !self.unseen_since.iter().any(Option::is_some)
            && fifo_bytes(&self.fifo) == Some(self.total)
        {
            self.reset_idle();
            self.write_state(0, 0);
            return Some(true);
        }
        let mut in_fifo = drain_fifo(&self.fifo, self.total);
        let mut daemon_held = [false; MAX_TOKENS];
        for &idx in &self.held_back {
            if idx < self.total {
                daemon_held[idx] = true;
                in_fifo[idx] = false;
            }
        }
        let accounted = (0..self.total)
            .filter(|&i| in_fifo[i] || daemon_held[i])
            .count();
        if accounted == self.total && waiters == 0 {
            self.finish_idle(&mut in_fifo, queued);
            return Some(!queued);
        }
        let now = Instant::now();
        let mut wrapper_locked = 0usize;
        for idx in 0..self.total {
            if in_fifo[idx] || daemon_held[idx] {
                self.unseen_since[idx] = None;
                continue;
            }
            match check_token_file(&self.dir, idx) {
                TokenFile::Locked => {
                    wrapper_locked += 1;
                    self.unseen_since[idx] = None;
                }
                TokenFile::Leaked => {
                    in_fifo[idx] = true;
                    self.unseen_since[idx] = None;
                }
                TokenFile::Clean => {
                    self.unseen_since[idx].get_or_insert(now);
                }
            }
        }
        for (in_slot, unseen) in in_fifo
            .iter_mut()
            .zip(self.unseen_since.iter_mut())
            .take(self.total)
        {
            let Some(since) = *unseen else {
                continue;
            };
            let idle_leak = wrapper_locked == 0 && since.elapsed() >= IDLE_LEAK_GRACE;
            let codegen_leak = waiters > 0 && since.elapsed() >= CODEGEN_LEAK_GRACE;
            if idle_leak || codegen_leak {
                *in_slot = true;
                *unseen = None;
            }
        }
        let still_active =
            wrapper_locked > 0 || waiters > 0 || self.unseen_since.iter().any(Option::is_some);
        if !still_active {
            self.finish_idle(&mut in_fifo, queued);
            return Some(!queued);
        }
        while self.held_back.len() > self.want_hold {
            if let Some(idx) = self.held_back.pop() {
                in_fifo[idx] = true;
            }
        }
        while self.held_back.len() < self.want_hold {
            let Some(idx) = (0..self.total).find(|&i| in_fifo[i]) else {
                break;
            };
            in_fifo[idx] = false;
            self.held_back.push(idx);
        }
        write_tokens(&self.fifo, &in_fifo[..self.total]);
        let free = in_fifo[..self.total].iter().filter(|&&x| x).count();
        self.write_state(self.total.saturating_sub(free), waiters);
        self.sample();
        Some(false)
    }

    fn write_state(&mut self, out: usize, waiting: usize) {
        let next = (out, self.total, waiting);
        if self.last_state == Some(next) {
            return;
        }
        let path = self.dir.join("state");
        let tmp = self.dir.join(format!("state.{}.tmp", std::process::id()));
        if fs::write(&tmp, format!("{out} {} {waiting}\n", self.total))
            .and_then(|()| fs::rename(&tmp, &path))
            .is_ok()
        {
            self.last_state = Some(next);
        } else {
            let _ = fs::remove_file(&tmp);
        }
    }
}

impl Drop for Pool {
    fn drop(&mut self) {
        // Return any tokens held back for non-Rust CPU so a successor daemon starts whole.
        if !self.held_back.is_empty() {
            let bytes: Vec<u8> = self.held_back.drain(..).map(token_byte).collect();
            unsafe {
                libc::write(self.fifo.as_raw_fd(), bytes.as_ptr().cast(), bytes.len());
            }
        }
    }
}

enum TokenFile {
    Locked,
    Leaked,
    Clean,
}

fn check_token_file(dir: &Path, idx: usize) -> TokenFile {
    let Ok(file) = OpenOptions::new()
        .read(true)
        .write(true)
        .open(dir.join(format!("t{idx}")))
    else {
        return TokenFile::Clean;
    };
    match file.try_lock() {
        Err(TryLockError::WouldBlock) => return TokenFile::Locked,
        Err(_) => return TokenFile::Clean,
        Ok(()) => {}
    }
    let mut b = 0u8;
    let n = unsafe { libc::pread(file.as_raw_fd(), (&mut b as *mut u8).cast(), 1, 0) };
    if n == 1 && b == b'1' {
        let zero = b'0';
        unsafe { libc::pwrite(file.as_raw_fd(), (&zero as *const u8).cast(), 1, 0) };
        return TokenFile::Leaked;
    }
    TokenFile::Clean
}

fn ensure_token_files(dir: &Path, total: usize) {
    for idx in 0..total {
        let path = dir.join(format!("t{idx}"));
        let mut opts = OpenOptions::new();
        opts.read(true).write(true).create(true).truncate(false);
        private(&mut opts);
        if let Ok(file) = opts.open(&path)
            && file.metadata().is_ok_and(|m| m.len() == 0)
            && file.try_lock().is_ok()
        {
            let zero = b'0';
            unsafe { libc::pwrite(file.as_raw_fd(), (&zero as *const u8).cast(), 1, 0) };
        }
    }
}

fn ensure_fifo(path: &Path) -> io::Result<(File, bool)> {
    let mut created = false;
    if !is_our_fifo(path) {
        let _ = fs::remove_file(path);
        let c = CString::new(path.as_os_str().as_bytes())
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "invalid fifo path"))?;
        if unsafe { libc::mkfifo(c.as_ptr(), 0o600 as libc::mode_t) } != 0 {
            let err = io::Error::last_os_error();
            if err.kind() != io::ErrorKind::AlreadyExists {
                return Err(err);
            }
        } else {
            created = true;
        }
    }
    let file = open_fifo(path).ok_or_else(|| io::Error::other("could not open budget fifo"))?;
    Ok((file, created))
}

fn fifo_bytes(fifo: &File) -> Option<usize> {
    let mut avail: libc::c_int = 0;
    let rc = unsafe { libc::ioctl(fifo.as_raw_fd(), libc::FIONREAD, &mut avail) };
    (rc == 0 && avail >= 0).then_some(avail as usize)
}

fn drain_fifo(fifo: &File, total: usize) -> [bool; MAX_TOKENS] {
    let mut present = [false; MAX_TOKENS];
    let mut buf = [0u8; 512];
    let fd = fifo.as_raw_fd();
    loop {
        let n = unsafe { libc::read(fd, buf.as_mut_ptr().cast(), buf.len()) };
        if n > 0 {
            for &b in &buf[..n as usize] {
                if let Some(idx) = token_index(b, total) {
                    present[idx] = true;
                }
            }
        } else {
            break;
        }
    }
    present
}

fn write_tokens(fifo: &File, present: &[bool]) {
    let mut bytes = [0u8; MAX_TOKENS];
    let mut len = 0;
    for (idx, &yes) in present.iter().enumerate() {
        if yes {
            bytes[len] = token_byte(idx);
            len += 1;
        }
    }
    if len > 0 {
        unsafe { libc::write(fifo.as_raw_fd(), bytes.as_ptr().cast(), len) };
    }
}
