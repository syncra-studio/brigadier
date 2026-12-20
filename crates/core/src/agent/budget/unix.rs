//! Unix named-pipe jobserver wrapper and shared pool helpers (macOS and Linux).

use super::{HELD, INNER_WRAPPER, Status, is_brigadier_wrapper};
use brigadier_frames::{lock_held, private};
use std::ffi::{OsStr, OsString};
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::os::fd::AsRawFd;
use std::os::unix::fs::{FileTypeExt, MetadataExt, OpenOptionsExt};
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::path::{Path, PathBuf};
use std::process::{self, Command};

/// Maximum distinct single-byte tokens supported (`0x80..=0xfe`, `a..=z`, `A..=Z`, `0..=9`).
pub(super) const MAX_TOKENS: usize = 127 + 26 + 26 + 10;

pub(super) fn cores() -> usize {
    std::thread::available_parallelism()
        .map_or(4, |n| n.get())
        .clamp(1, MAX_TOKENS)
}

pub(super) fn token_byte(idx: usize) -> u8 {
    if idx < 127 {
        0x80 + idx as u8
    } else if idx < 153 {
        b'a' + (idx - 127) as u8
    } else if idx < 179 {
        b'A' + (idx - 153) as u8
    } else {
        b'0' + (idx - 179) as u8
    }
}

pub(super) fn token_index(byte: u8, total: usize) -> Option<usize> {
    let idx = match byte {
        0x80..=0xfe => (byte - 0x80) as usize,
        b'a'..=b'z' => 127 + (byte - b'a') as usize,
        b'A'..=b'Z' => 153 + (byte - b'A') as usize,
        b'0'..=b'9' => 179 + (byte - b'0') as usize,
        _ => return None,
    };
    (idx < total).then_some(idx)
}

pub(super) fn root_dir() -> PathBuf {
    PathBuf::from(format!("/tmp/brigadier-{}", unsafe { libc::getuid() }))
}

pub(super) fn dir() -> PathBuf {
    root_dir().join("budget")
}

pub(super) fn is_our_fifo(path: &Path) -> bool {
    let uid = unsafe { libc::getuid() };
    fs::symlink_metadata(path)
        .ok()
        .is_some_and(|m| m.file_type().is_fifo() && m.uid() == uid)
}

pub(super) fn open_fifo(path: &Path) -> Option<File> {
    if !is_our_fifo(path) {
        return None;
    }
    OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(path)
        .ok()
}

pub(super) fn same_file(file: &File, path: &Path) -> bool {
    let (Ok(a), Ok(b)) = (file.metadata(), fs::symlink_metadata(path)) else {
        return false;
    };
    (a.dev(), a.ino()) == (b.dev(), b.ino())
}

/// Fast path at the very top of `brigadier`'s `main`: exits if argv[1] is a Rust compiler.
pub(super) fn wrap() {
    let mut args = std::env::args_os();
    let _argv0 = args.next();
    let Some(first) = args.next() else {
        return;
    };
    if !is_rustc(&first) {
        return;
    }
    let rest: Vec<OsString> = args.collect();
    run_wrapped(first, rest);
}

fn is_rustc(arg: &OsStr) -> bool {
    let bytes = arg.as_encoded_bytes();
    let name = match bytes.iter().rposition(|&b| b == b'/') {
        Some(i) => &bytes[i + 1..],
        None => bytes,
    };
    matches!(name, b"rustc" | b"clippy-driver" | b"miri")
}

fn run_wrapped(rustc: OsString, rest: Vec<OsString>) -> ! {
    let inner = std::env::var_os(INNER_WRAPPER)
        .filter(|v| !v.is_empty() && !is_brigadier_wrapper(&v.to_string_lossy()));
    let build_cmd = || match &inner {
        Some(w) => {
            let mut c = Command::new(w);
            c.arg(&rustc).args(&rest);
            c
        }
        None => {
            let mut c = Command::new(&rustc);
            c.args(&rest);
            c
        }
    };
    // Nested rustc never waits for a second token.
    if std::env::var_os(HELD).is_some() {
        exec_direct(build_cmd());
    }
    let dir = dir();
    let lock_path = dir.join("pool.lock");
    let fifo_path = dir.join("fifo");
    if !lock_held(&lock_path) {
        exec_direct(build_cmd());
    }
    let Some(fifo) = open_fifo(&fifo_path) else {
        exec_direct(build_cmd());
    };
    let Some(byte) = acquire(&dir, &fifo, &lock_path, &fifo_path) else {
        drop(fifo);
        exec_direct(build_cmd());
    };
    let tok_lock = mark_held(&dir, byte);
    let mut cmd = build_cmd();
    cmd.env(HELD, "1").env(
        "CARGO_MAKEFLAGS",
        format!("--jobserver-auth=fifo:{}", fifo_path.display()),
    );
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            release(&fifo, byte, tok_lock);
            let _ = writeln!(std::io::stderr(), "brigadier rustc wrapper: {e}");
            process::exit(127);
        }
    };
    let status = child.wait();
    release(&fifo, byte, tok_lock);
    drop(fifo);
    match status {
        Ok(s) => process::exit(s.code().or_else(|| s.signal().map(|n| 128 + n)).unwrap_or(1)),
        Err(e) => {
            let _ = writeln!(std::io::stderr(), "brigadier rustc wrapper: {e}");
            process::exit(1);
        }
    }
}

fn exec_direct(mut cmd: Command) -> ! {
    let err = cmd.exec();
    let _ = writeln!(std::io::stderr(), "brigadier rustc wrapper: {err}");
    process::exit(127);
}

fn try_read_byte(fd: libc::c_int) -> Result<Option<u8>, ()> {
    let mut byte = 0u8;
    let n = unsafe { libc::read(fd, (&mut byte as *mut u8).cast(), 1) };
    if n == 1 {
        return Ok(Some(byte));
    }
    if n < 0 {
        let err = std::io::Error::last_os_error().raw_os_error();
        if matches!(err, Some(libc::EAGAIN | libc::EWOULDBLOCK | libc::EINTR)) {
            return Ok(None);
        }
    }
    Err(())
}

/// Acquires one token byte from `fifo`, returning `None` if the daemon or pipe disappears so the
/// caller falls back to running `rustc` immediately without blocking.
fn acquire(dir: &Path, fifo: &File, lock_path: &Path, fifo_path: &Path) -> Option<u8> {
    let fd = fifo.as_raw_fd();
    match try_read_byte(fd) {
        Ok(Some(b)) => return Some(b),
        Ok(None) => {}
        Err(()) => return None,
    }
    let _wait = WaitGuard::enter(dir);
    let mut pfd = libc::pollfd {
        fd,
        events: libc::POLLIN,
        revents: 0,
    };
    loop {
        pfd.revents = 0;
        let rc = unsafe { libc::poll(&mut pfd, 1, 1000) };
        if rc < 0 {
            if std::io::Error::last_os_error().raw_os_error() == Some(libc::EINTR) {
                continue;
            }
            return None;
        }
        if rc == 0 {
            if !lock_held(lock_path) || !same_file(fifo, fifo_path) {
                return None;
            }
            continue;
        }
        if pfd.revents & (libc::POLLERR | libc::POLLHUP | libc::POLLNVAL) != 0 {
            return None;
        }
        match try_read_byte(fd) {
            Ok(Some(b)) => return Some(b),
            Ok(None) => continue,
            Err(()) => return None,
        }
    }
}

/// Marks `t<idx>` as held by this live wrapper (`'1'` under an exclusive flock). If the wrapper is
/// killed before returning its token, the kernel releases the flock while `'1'` remains on disk so
/// the daemon immediately detects and reissues the leaked token.
fn mark_held(dir: &Path, byte: u8) -> Option<File> {
    let idx = token_index(byte, cores())?;
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .open(dir.join(format!("t{idx}")))
        .ok()?;
    if file.try_lock().is_err() {
        return None;
    }
    let one = b'1';
    unsafe { libc::pwrite(file.as_raw_fd(), (&one as *const u8).cast(), 1, 0) };
    Some(file)
}

fn release(fifo: &File, byte: u8, tok_lock: Option<File>) {
    unsafe {
        libc::write(fifo.as_raw_fd(), (&byte as *const u8).cast(), 1);
    }
    if let Some(file) = tok_lock {
        let zero = b'0';
        unsafe { libc::pwrite(file.as_raw_fd(), (&zero as *const u8).cast(), 1, 0) };
        drop(file);
    }
}

struct WaitGuard {
    path: PathBuf,
    _file: File,
}

impl WaitGuard {
    fn enter(dir: &Path) -> Option<Self> {
        let path = dir.join("wait").join(format!("w.{}", process::id()));
        let mut opts = OpenOptions::new();
        opts.read(true).write(true).create(true).truncate(false);
        private(&mut opts);
        let file = opts.open(&path).ok()?;
        let _ = file.try_lock();
        Some(Self { path, _file: file })
    }
}

impl Drop for WaitGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

/// Counts live waiting wrappers in `dir/wait`, optionally unlinking dead entries (daemon only).
pub(super) fn count_waiters(dir: &Path, clean: bool) -> usize {
    let Ok(entries) = fs::read_dir(dir.join("wait")) else {
        return 0;
    };
    let mut live = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(pid) = path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| n.strip_prefix("w."))
            .and_then(|s| s.parse::<i32>().ok())
        else {
            continue;
        };
        if lock_held(&path) {
            live += 1;
        } else if clean {
            let stale = unsafe { libc::kill(pid, 0) != 0 }
                || fs::metadata(&path)
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| t.elapsed().ok())
                    .is_some_and(|age| age > std::time::Duration::from_secs(5));
            if stale {
                let _ = fs::remove_file(&path);
            }
        }
    }
    live
}

/// Live pool counts for `brigadier sessions`.
pub(super) fn status() -> Option<Status> {
    let dir = dir();
    if !lock_held(&dir.join("pool.lock")) {
        return None;
    }
    let total = cores();
    let (mut out, mut state_total) = (0usize, total);
    if let Ok(text) = fs::read_to_string(dir.join("state")) {
        let mut parts = text.split_ascii_whitespace();
        if let (Some(o), Some(t)) = (
            parts.next().and_then(|s| s.parse().ok()),
            parts.next().and_then(|s| s.parse().ok()),
        ) {
            (out, state_total) = (o, t);
        }
    }
    let held_now = (0..state_total)
        .filter(|i| lock_held(&dir.join(format!("t{i}"))))
        .count();
    let waiting_now = count_waiters(&dir, false);
    Some(Status {
        out: out.max(held_now).min(state_total),
        total: state_total,
        waiting: waiting_now,
    })
}
