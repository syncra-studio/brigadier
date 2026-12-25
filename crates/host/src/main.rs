//! One small host per session. It locks `sessions/<id>/`, holds the agent child through
//! the shared runner, and answers on `sessions/<id>/s`. It has no provider code and speaks the
//! frozen protocol, so clients can be replaced or killed at any time without touching it.
//!
//! A watchdog (this binary with `--watchdog`) outlives a killed host just long enough to stop the
//! child groups it was told about, so nothing runs unsupervised.
//!
//! An app update replaces this binary on disk. A host that holds no process then re-execs itself
//! onto the new one (same pid); one with work keeps its old build until the work ends [D60].
//!
//! On Windows the host's own job, ended by the kernel when its last handle goes with the host,
//! stands in for the watchdog. There is no exec: an idle host on an old build exits, and the next
//! use of the session starts one from `bin/current`, the file naming the build.

mod proxy;

use brigadier_frames::runner::{Groups, Runner};
use brigadier_frames::{procs, take_lock, wire};
use serde_json::{Value, json};
#[cfg(unix)]
use std::fs::File;
use std::io;
#[cfg(unix)]
use std::io::{BufRead, Write};
#[cfg(unix)]
use std::os::fd::{AsRawFd, FromRawFd};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
#[cfg(unix)]
use std::sync::Mutex;
use std::time::Duration;
use std::{env, fs, process, thread};

fn main() -> io::Result<()> {
    #[cfg(windows)]
    brigadier_frames::win::private_handles();
    let args: Vec<String> = env::args().skip(1).collect();
    #[cfg(unix)]
    if args.first().map(String::as_str) == Some("--watchdog") {
        return watchdog();
    }
    let dir = PathBuf::from(
        args.first()
            .ok_or_else(|| io::Error::other("usage: brigadier-host <session dir>"))?,
    );
    // Noted first, so an update landing while this host starts still counts as a change.
    let exe = env::current_exe()?;
    #[cfg(unix)]
    let watch_exe = current_link(&exe).unwrap_or_else(|| exe.clone());
    let born = stamp(&exe);
    // A host moving to a new build hands its session lock through exec, still held, so no other
    // host can take the session in between.
    let lock = match args.get(1).and_then(|a| a.strip_prefix("--lock-fd=")) {
        #[cfg(unix)]
        Some(fd) => adopt(fd.parse().map_err(io::Error::other)?)?,
        _ => match take_lock(&dir.join("owner.lock"))? {
            Some(lock) => lock,
            None => return Ok(()),
        },
    };
    // What the session starts and leaves, a double fork's grandchild too, is adopted here rather
    // than by init, so it stays in view; frames' forks reaps it (proposed).
    #[cfg(target_os = "linux")]
    unsafe {
        libc::prctl(libc::PR_SET_CHILD_SUBREAPER, 1)
    };
    // Everything the session starts sits in this job, so nothing outlives the host [D157].
    #[cfg(windows)]
    let _job = brigadier_frames::win::own_job(brigadier_frames::win::HOST, true)?;
    let me = procs::info(process::id() as i32).map_or(0, |p| p.start_us);
    fs::write(
        dir.join("owner.json"),
        json!({"pid": process::id(), "start_us": me, "build": wire::build()}).to_string(),
    )?;

    #[cfg(windows)]
    let watch = |_: &Groups| {};
    #[cfg(unix)]
    let dog = Arc::new(Mutex::new(Some(spawn_watchdog(&exe)?)));
    #[cfg(unix)]
    let watch = {
        let dog = dog.clone();
        move |groups: &Groups| {
            let line: Vec<String> = groups.iter().map(|(g, s)| format!("{g}:{s}")).collect();
            if let Some(d) = dog.lock().unwrap().as_mut()
                && let Some(pipe) = d.stdin.as_mut()
            {
                let _ = writeln!(pipe, "{}", line.join(" "));
            }
        }
    };

    let runner = Runner::open(&dir, Box::new(watch))?;
    #[cfg(unix)]
    note_signals(runner.clone())?;
    let listener = wire::bind(&dir.join("s"))?;
    // The MCP proxy's port survives a move: its listener goes through exec as the lock does.
    let proxy_fd = args
        .iter()
        .find_map(|a| a.strip_prefix("--proxy-fd=")?.parse().ok());
    let proxy = {
        let runner = runner.clone();
        proxy::start(&dir, proxy_fd, Box::new(move |v| drop(runner.note(v))))?
    };
    #[cfg(windows)]
    let _ = proxy;
    #[cfg(windows)]
    {
        let runner = runner.clone();
        thread::spawn(move || {
            loop {
                thread::sleep(Duration::from_secs(1));
                let now = stamp(&exe);
                if now.is_none() || now == born {
                    continue;
                }
                // Nothing can start from here on; the session lock goes with the process.
                if let Some(_op) = runner.retire() {
                    process::exit(0);
                }
            }
        });
    }
    #[cfg(unix)]
    {
        let (runner, fd) = (runner.clone(), lock.as_raw_fd());
        thread::spawn(move || {
            let mut born = born;
            let mut busy = false;
            loop {
                if busy {
                    thread::sleep(Duration::from_secs(1));
                } else {
                    wait_for_change(&watch_exe);
                }
                let now = stamp(&watch_exe);
                if now.is_none() || now == born {
                    // Gone for a moment, mid-update: looked at each second till it's back.
                    busy = now.is_none();
                    continue;
                }
                // Spawns wait on this guard, so nothing can start (or inherit the lock) from here on.
                let Some(_op) = runner.retire() else {
                    busy = true;
                    continue;
                };
                busy = false;
                // Nothing runs: an empty list and EOF let the watchdog exit at once, and it's reaped.
                if let Some(mut d) = dog.lock().unwrap().take() {
                    if let Some(mut pipe) = d.stdin.take() {
                        let _ = writeln!(pipe);
                    }
                    let _ = d.wait();
                }
                unsafe { libc::fcntl(fd, libc::F_SETFD, 0) };
                proxy::keep(proxy);
                let error = Command::new(&watch_exe)
                    .arg(&dir)
                    .arg(format!("--lock-fd={fd}"))
                    .arg(format!("--proxy-fd={proxy}"))
                    .exec();
                // Still the old image: carry on as it, with a fresh watchdog, until the file changes again.
                unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) };
                proxy::unkeep(proxy);
                let _ = runner.note(&json!({"event": "move_failed", "error": error.to_string()}));
                match spawn_watchdog(&exe) {
                    Ok(d) => *dog.lock().unwrap() = Some(d),
                    Err(_) => process::exit(1),
                }
                born = now;
            }
        });
    }
    let handler = move |req: &Value| match req["op"].as_str() {
        // Leaves only when nothing runs, so a session is never left unsupervised by a request.
        Some("exit") => match runner.retire() {
            Some(op) => {
                std::mem::forget(op);
                thread::spawn(|| {
                    thread::sleep(Duration::from_millis(50));
                    process::exit(0)
                });
                json!({"ok": true})
            }
            None => json!({"ok": false, "error": "busy"}),
        },
        _ => runner.handle(req),
    };
    wire::serve(listener, Arc::new(handler));
    drop(lock);
    Ok(())
}

/// A TERM, INT, HUP or QUIT sent to the host is logged with its sender's pid and command, then the host
/// dies of it as before: a death no Stop of Brigadier's logged names who sent it (proposed).
#[cfg(unix)]
fn note_signals(runner: Arc<Runner>) -> io::Result<()> {
    use std::sync::atomic::{AtomicI32, Ordering::SeqCst};
    static PIPE: AtomicI32 = AtomicI32::new(-1);
    // Only what's safe in a handler: the signal and its sender, together in one write.
    extern "C" fn on(sig: libc::c_int, info: *mut libc::siginfo_t, _: *mut libc::c_void) {
        #[cfg(target_os = "linux")]
        let from = unsafe { (*info).si_pid() };
        #[cfg(not(target_os = "linux"))]
        let from = unsafe { (*info).si_pid };
        let mut b = [0u8; 5];
        b[0] = sig as u8;
        b[1..].copy_from_slice(&from.to_ne_bytes());
        unsafe { libc::write(PIPE.load(SeqCst), b.as_ptr().cast(), b.len()) };
    }
    let mut fds = [0; 2];
    if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    for fd in fds {
        unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) };
    }
    PIPE.store(fds[1], SeqCst);
    for sig in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP, libc::SIGQUIT] {
        let mut act: libc::sigaction = unsafe { std::mem::zeroed() };
        act.sa_sigaction = on as *const () as usize;
        act.sa_flags = libc::SA_SIGINFO | libc::SA_RESTART;
        if unsafe { libc::sigaction(sig, &act, std::ptr::null_mut()) } != 0 {
            return Err(io::Error::last_os_error());
        }
    }
    thread::spawn(move || {
        let mut b = [0u8; 5];
        let n = loop {
            let n = unsafe { libc::read(fds[0], b.as_mut_ptr().cast(), b.len()) };
            if n >= 0 || io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
                break n;
            }
        };
        if n != 5 {
            return;
        }
        let (sig, from) = (b[0], i32::from_ne_bytes([b[1], b[2], b[3], b[4]]));
        let ps = Command::new("ps")
            .args(["-o", "command=", "-p", &from.to_string()])
            .output();
        let command = ps
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string());
        let command = command.filter(|c| !c.is_empty());
        let _ = runner
            .note(&json!({"event": "signal", "signal": sig, "from": from, "command": command}));
        unsafe {
            libc::signal(sig.into(), libc::SIG_DFL);
            libc::raise(sig.into());
        }
    });
    Ok(())
}

/// The watchdog sits in its own process group, so stopping the agent's groups never hits it.
#[cfg(unix)]
fn spawn_watchdog(exe: &Path) -> io::Result<Child> {
    procs::spawn(
        Command::new(exe)
            .process_group(0)
            .arg("--watchdog")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null()),
    )
}

/// Takes over the session lock a moving host passed through exec, still held.
#[cfg(unix)]
fn adopt(fd: i32) -> io::Result<File> {
    if unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) } < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { File::from_raw_fd(fd) })
}

/// The `bin/current/brigadier-host` symlink beside this build's folder, when run from an installed
/// build. Linux's `/proc/self/exe` resolves symlinks to the old build's path, so watching and
/// exec'ing through `current` ensures idle hosts migrate when `bin/current` moves.
#[cfg(unix)]
fn current_link(exe: &Path) -> Option<PathBuf> {
    let name = exe.file_name()?;
    let link = exe.parent()?.parent()?.join("current");
    (fs::symlink_metadata(&link).ok()?.file_type().is_symlink())
        .then(|| link.join(name))
        .filter(|p| p.is_file())
}

/// Waits for `watch_exe` or its containing folders (e.g. `bin/current`) to change via kqueue,
/// with a 60s safety fallback so idle hosts wake once a minute instead of once a second.
#[cfg(target_os = "macos")]
fn wait_for_change(watch_exe: &Path) {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    struct Fd(libc::c_int);
    impl Drop for Fd {
        fn drop(&mut self) {
            if self.0 >= 0 {
                unsafe { libc::close(self.0) };
            }
        }
    }

    let kq = Fd(unsafe { libc::kqueue() });
    if kq.0 < 0 {
        thread::sleep(Duration::from_secs(1));
        return;
    }
    unsafe { libc::fcntl(kq.0, libc::F_SETFD, libc::FD_CLOEXEC) };
    let mut watched = Vec::new();
    let mut changes = Vec::new();
    let candidates = [
        Some(watch_exe),
        watch_exe.parent(),
        watch_exe.parent().and_then(Path::parent),
    ];
    for path in candidates.into_iter().flatten() {
        let Ok(cpath) = CString::new(path.as_os_str().as_bytes()) else {
            continue;
        };
        let fd = unsafe { libc::open(cpath.as_ptr(), libc::O_EVTONLY | libc::O_CLOEXEC) };
        if fd < 0 {
            continue;
        }
        watched.push(Fd(fd));
        changes.push(libc::kevent {
            ident: fd as usize,
            filter: libc::EVFILT_VNODE,
            flags: libc::EV_ADD | libc::EV_CLEAR | libc::EV_ENABLE,
            fflags: libc::NOTE_WRITE
                | libc::NOTE_RENAME
                | libc::NOTE_DELETE
                | libc::NOTE_ATTRIB
                | libc::NOTE_LINK,
            data: 0,
            udata: std::ptr::null_mut(),
        });
    }
    if changes.is_empty() {
        thread::sleep(Duration::from_secs(1));
        return;
    }
    let mut out: libc::kevent = unsafe { std::mem::zeroed() };
    let timeout = libc::timespec {
        tv_sec: 60,
        tv_nsec: 0,
    };
    let n = unsafe {
        libc::kevent(
            kq.0,
            changes.as_ptr(),
            changes.len() as libc::c_int,
            &mut out,
            1,
            &timeout,
        )
    };
    if n < 0 {
        thread::sleep(Duration::from_secs(1));
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn wait_for_change(_watch_exe: &Path) {
    thread::sleep(Duration::from_secs(1));
}

/// The executable file's identity: an update that replaces it changes this.
#[cfg(unix)]
fn stamp(exe: &Path) -> Option<(u64, i64, i64)> {
    use std::os::unix::fs::MetadataExt;
    fs::metadata(exe)
        .ok()
        .map(|m| (m.ino(), m.mtime(), m.mtime_nsec()))
}

/// The build `bin/current` names, beside this build's own folder; None when run from elsewhere.
#[cfg(windows)]
fn stamp(exe: &Path) -> Option<String> {
    fs::read_to_string(exe.parent()?.parent()?.join("current")).ok()
}

/// Reads the latest group list from the host. When the host is gone (EOF), stops those groups:
/// TERM, then KILL a second later. Start times guard against recycled ids.
#[cfg(unix)]
fn watchdog() -> io::Result<()> {
    let mut last = String::new();
    for line in io::stdin().lock().lines() {
        last = line?;
    }
    let groups: Vec<(i32, u64)> = last
        .split_whitespace()
        .filter_map(|g| g.split_once(':'))
        .filter_map(|(g, s)| Some((g.parse().ok()?, s.parse().ok()?)))
        .collect();
    if groups.is_empty() {
        return Ok(());
    }
    for sig in [libc::SIGTERM, libc::SIGKILL] {
        for &(g, s) in &groups {
            procs::signal_group(g, s, sig);
            procs::signal_group(g, s, libc::SIGCONT);
        }
        thread::sleep(Duration::from_secs(1));
    }
    Ok(())
}
