//! Unix named-pipe jobserver wrapper and shared pool helpers (macOS and Linux).

use super::{HELD, Status};
use brigadier_frames::{lock_held, private};
use std::ffi::{OsStr, OsString};
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, Write};
use std::os::fd::AsRawFd;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::path::{Path, PathBuf};
use std::process::{self, Command};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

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

pub(super) fn ensure_private_dir(path: &Path) -> io::Result<()> {
    let uid = unsafe { libc::getuid() };
    let _ = fs::DirBuilder::new().mode(0o700).create(path);
    let own = || {
        fs::symlink_metadata(path)
            .ok()
            .filter(|m| m.is_dir() && m.uid() == uid)
    };
    if own().is_some_and(|m| m.mode() & 0o077 != 0) {
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o700));
    }
    if own().is_some_and(|m| m.mode() & 0o077 == 0) {
        Ok(())
    } else {
        Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "budget folder is not owned exclusively by current user",
        ))
    }
}

/// Explicit wrapper entry point (`brigadier-rustc-<hash>` symlink to our CLI binary) so Cargo
/// workspace wrappers (`build.rustc-workspace-wrapper`) are forwarded intact instead of being
/// parsed as `brigadier` CLI subcommands.
pub(super) fn wrapper_path() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let beside = brigadier_frames::beside("brigadier");
    if !beside.is_file() {
        return "brigadier".into();
    }
    let exe = fs::canonicalize(&beside).unwrap_or(beside);
    let root = root_dir();
    let budget_dir = dir();
    if ensure_private_dir(&root).is_ok() && ensure_private_dir(&budget_dir).is_ok() {
        let hash = crc32fast::hash(exe.as_os_str().as_bytes());
        let link = budget_dir.join(format!("brigadier-rustc-{hash:08x}"));
        if fs::read_link(&link).ok().as_deref() == Some(exe.as_path()) {
            return link.display().to_string();
        }
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp = budget_dir.join(format!(
            "brigadier-rustc-{hash:08x}.{}.{seq}.tmp",
            process::id()
        ));
        let _ = fs::remove_file(&tmp);
        if std::os::unix::fs::symlink(&exe, &tmp).is_ok() && fs::rename(&tmp, &link).is_ok() {
            return link.display().to_string();
        }
        let _ = fs::remove_file(&tmp);
    }
    exe.display().to_string()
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

/// Fast path at the very top of `brigadier`'s `main`: exits when invoked via the `brigadier-rustc`
/// entry point (forwarding Cargo's executable and arguments intact, including workspace wrappers)
/// or directly with a Rust compiler as `argv[1]`.
pub(super) fn wrap() {
    let mut args = std::env::args_os();
    let Some(argv0) = args.next() else {
        return;
    };
    let Some(first) = args.next() else {
        return;
    };
    if !is_wrapper_argv0(&argv0) && !is_rustc(&first) {
        return;
    }
    let rest: Vec<OsString> = args.collect();
    run_wrapped(first, rest);
}

fn basename(arg: &OsStr) -> &[u8] {
    let bytes = arg.as_encoded_bytes();
    match bytes.iter().rposition(|&b| b == b'/') {
        Some(i) => &bytes[i + 1..],
        None => bytes,
    }
}

fn is_wrapper_argv0(arg: &OsStr) -> bool {
    basename(arg).starts_with(b"brigadier-rustc")
}

fn is_rustc(arg: &OsStr) -> bool {
    matches!(basename(arg), b"rustc" | b"clippy-driver" | b"miri")
}

fn run_wrapped(rustc: OsString, rest: Vec<OsString>) -> ! {
    let inner = super::inner::resolve();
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
    let Some((byte, tok_lock)) = acquire_owned(&dir, &fifo, &lock_path, &fifo_path) else {
        drop(fifo);
        exec_direct(build_cmd());
    };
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
        Ok(s) => process::exit(
            s.code()
                .or_else(|| s.signal().map(|n| 128 + n))
                .unwrap_or(1),
        ),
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
        let err = io::Error::last_os_error().kind();
        if matches!(err, io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted) {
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

enum Mark {
    Locked(File),
    Busy,
    Unavailable,
}

/// Acquires a token and records ownership in `t<idx>` before returning. Discards any duplicate
/// byte whose `t<idx>` is already held by another live wrapper and acquires a fresh token.
fn acquire_owned(
    dir: &Path,
    fifo: &File,
    lock_path: &Path,
    fifo_path: &Path,
) -> Option<(u8, File)> {
    for _ in 0..4 {
        let byte = acquire(dir, fifo, lock_path, fifo_path)?;
        match mark_held(dir, byte) {
            Mark::Locked(tok_lock) => return Some((byte, tok_lock)),
            Mark::Busy => continue,
            Mark::Unavailable => {
                unsafe { libc::write(fifo.as_raw_fd(), (&byte as *const u8).cast(), 1) };
                return None;
            }
        }
    }
    None
}

/// Marks `t<idx>` as held by this live wrapper (`'1'` under an exclusive flock). Retries briefly
/// if the daemon's `check_token_file` holds a transient flock. If the wrapper is killed before
/// returning its token, the kernel releases the flock while `'1'` remains on disk so the daemon
/// detects and reissues the leaked token.
fn mark_held(dir: &Path, byte: u8) -> Mark {
    let Some(idx) = token_index(byte, cores()) else {
        return Mark::Unavailable;
    };
    let Ok(file) = OpenOptions::new()
        .read(true)
        .write(true)
        .open(dir.join(format!("t{idx}")))
    else {
        return Mark::Unavailable;
    };
    for attempt in 0..20 {
        match file.try_lock() {
            Ok(()) => {
                let one = b'1';
                unsafe { libc::pwrite(file.as_raw_fd(), (&one as *const u8).cast(), 1, 0) };
                return Mark::Locked(file);
            }
            Err(TryLockError::WouldBlock) => {
                if attempt < 4 {
                    std::thread::yield_now();
                } else {
                    std::thread::sleep(Duration::from_millis(1));
                }
            }
            Err(_) => return Mark::Unavailable,
        }
    }
    Mark::Busy
}

/// Clears and unlocks `t<idx>` BEFORE returning `byte` to the FIFO so any waiting wrapper that
/// wakes up on `byte` can immediately record ownership without racing the old lock.
fn release(fifo: &File, byte: u8, tok_lock: File) {
    let zero = b'0';
    unsafe { libc::pwrite(tok_lock.as_raw_fd(), (&zero as *const u8).cast(), 1, 0) };
    drop(tok_lock);
    unsafe {
        libc::write(fifo.as_raw_fd(), (&byte as *const u8).cast(), 1);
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
        checks: super::queue::waiting(),
    })
}
