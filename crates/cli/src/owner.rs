//! Each session has its own host, found at `sessions/<id>/s`. No daemon in between.

use brigadier_core::fold::Owner;
use brigadier_core::{Spec, session_dir};
use brigadier_frames::{held, lock_held, procs, take_lock, wire};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};
use std::{env, fs, io, thread};

fn host_exe() -> io::Result<PathBuf> {
    match env::var_os("BRIGADIER_HOST") {
        Some(p) => Ok(PathBuf::from(p)),
        None => Ok(brigadier_frames::beside("brigadier-host")),
    }
}

/// Starts the session's host unless one holds its lock, then waits until it answers. Two racing
/// starts both spawn; the lock lets one win and the other exits at once. A session that takes no
/// new work is refused with why.
pub fn ensure(data: &Path, spec: &Spec) -> io::Result<()> {
    let dir = session_dir(data, &spec.id);
    // Archived, or being archived, restored or deleted: no new work [D180].
    if let Some(why) = brigadier_core::session::retired(&dir) {
        return Err(io::Error::other(why));
    }
    // Its project being removed: no new work either [D172, D179].
    if brigadier_core::projects::removing(data, spec) {
        return Err(io::Error::other("This project is being removed."));
    }
    if !lock_held(&dir.join("owner.lock")) {
        spawn_host(data, &dir, true)?;
    }
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut pause = Duration::from_millis(1);
    loop {
        match wire::connect(&dir.join("s"), Duration::from_secs(2)) {
            Ok(_) if lock_held(&dir.join("owner.lock")) => {
                // Before it's asked to start anything, which takes its priority.
                brigadier_core::agent::lower(&dir);
                return Ok(());
            }
            Err(e) if Instant::now() > deadline => {
                return Err(io::Error::other(
                    silent(e, "Try again in a moment.").to_string(),
                ));
            }
            _ => {
                thread::sleep(pause);
                pause = (pause * 2).min(Duration::from_millis(15));
            }
        }
    }
}

/// Whether a systemd user manager runs here; `BRIGADIER_SYSTEMD=0` says not to use it.
pub fn user_manager() -> bool {
    cfg!(target_os = "linux")
        && env::var_os("BRIGADIER_SYSTEMD").is_none_or(|v| v != "0")
        && env::var_os("XDG_RUNTIME_DIR")
            .is_some_and(|d| Path::new(&d).join("systemd/private").exists())
}

/// The data folder's systemd units' prefix, the same from every build: FNV-1a of its path.
pub fn unit(data: &Path) -> String {
    let hash = (data.to_string_lossy().bytes()).fold(0xcbf29ce484222325u64, |h, b| {
        (h ^ b as u64).wrapping_mul(0x100000001b3)
    });
    format!("brigadier-{hash:016x}")
}

/// Starts a host in a session of its own. Under a systemd user manager it runs in a scope of its
/// own too, so stopping the daemon's unit, or the app's scope at logout, never reaches it; a scope
/// that couldn't be made falls back to a plain start (proposed).
fn spawn_host(data: &Path, dir: &Path, scoped: bool) -> io::Result<()> {
    let scoped = scoped && user_manager();
    let mut host = match scoped {
        true => {
            let id = dir.file_name().unwrap_or_default().to_string_lossy();
            let at = brigadier_frames::log::now_ms();
            let mut run = Command::new("systemd-run");
            run.args(["--user", "--scope", "--quiet", "--collect"])
                .arg(format!("--unit={}-{id}-{at}", unit(data)))
                .arg("--")
                .arg(host_exe()?);
            run
        }
        false => Command::new(host_exe()?),
    };
    {
        // Another session's agent can be who starts it: its mark and grant stay its own.
        host.arg(dir)
            .env_remove(brigadier_core::agent::SESSION)
            .env_remove(brigadier_core::agent::GRANT)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        // Its own session: no terminal, no signals from whoever started it.
        let mut child = brigadier_frames::spawn::detached(&mut host)?;
        let (data, dir, at) = (data.to_path_buf(), dir.to_path_buf(), Instant::now());
        thread::spawn(move || {
            // systemd-run fails at once when it can't make the scope, before any host holds the lock.
            let failed = child.wait().is_ok_and(|s| !s.success());
            let soon = at.elapsed() < Duration::from_secs(3);
            if scoped && failed && soon && !lock_held(&dir.join("owner.lock")) {
                let _ = spawn_host(&data, &dir, false);
            }
        });
    }
    Ok(())
}

/// Held by the app's quit from its start until the daemon, its last, is gone. The kernel frees it
/// however the quit ends.
pub(crate) const QUIT_LOCK: &str = "quit.lock";

/// Whether the app's quit runs now: no turn starts, and no daemon.
pub fn quitting(data: &Path) -> bool {
    lock_held(&data.join(QUIT_LOCK))
}

/// Whether `req` could start or carry on work: all but the stops the quit itself sends.
fn works(req: &Value) -> bool {
    matches!(req["op"].as_str(), Some("input" | "spawn"))
        && !matches!(
            req["control"]["kind"].as_str(),
            Some("interrupt" | "stop_task")
        )
}

pub fn call(data: &Path, id: &str, mut req: Value) -> io::Result<Value> {
    // "busy" passes by itself: a queued message stays queued.
    if works(&req) && quitting(data) {
        return Ok(json!({"ok": false, "result": "refused", "error": "busy",
                         "message": "Brigadier is quitting. Try again once it's open again.", "logged": false}));
    }
    // A spawn may first wait out a handoff: a stop, then the last child's final drain.
    let timeout = match req["op"].as_str() {
        Some("stop") => 10,
        Some("spawn") => 20,
        _ => 3,
    };
    let dir = session_dir(data, id);
    let timeout = Duration::from_secs(timeout);
    let deadline = Instant::now() + timeout;
    let idempotent = matches!(req["op"].as_str(), Some("ping" | "stop" | "exit"));
    let dropped = |e: &io::Error| {
        matches!(
            e.kind(),
            io::ErrorKind::UnexpectedEof
                | io::ErrorKind::ConnectionReset
                | io::ErrorKind::BrokenPipe
        )
    };
    // A frozen host still reads what it was sent once it runs again.
    let next = if req["op"] == "ping" {
        "Try again in a moment."
    } else {
        "It may still act on this, so check before trying again."
    };
    loop {
        let mut conn = match wire::connect(&dir.join("s"), timeout) {
            Ok(conn) => conn,
            // An idle host keeps its lock through an upgrade, but replaces its listening socket
            // and closes in-flight handshakes as it execs.
            Err(e)
                if (matches!(
                    e.kind(),
                    io::ErrorKind::ConnectionRefused | io::ErrorKind::NotFound
                ) || dropped(&e))
                    && Instant::now() < deadline
                    && lock_held(&dir.join("owner.lock")) =>
            {
                thread::sleep(Duration::from_millis(20));
                continue;
            }
            Err(e) => return Err(silent(e, "Try again in a moment.")),
        };
        if matches!(req["op"].as_str(), Some("input" | "spawn"))
            && brigadier_core::answer::is(&req["parts"])
        {
            let ping = match conn.call(&json!({"op": "ping"})) {
                Ok(ping) => ping,
                Err(e)
                    if dropped(&e)
                        && Instant::now() < deadline
                        && lock_held(&dir.join("owner.lock")) =>
                {
                    thread::sleep(Duration::from_millis(20));
                    continue;
                }
                Err(e) => return Err(silent(e, "Try again in a moment.")),
            };
            if let Err(why) = crate::answers::guard(&dir, &mut req, &ping) {
                return Ok(
                    json!({"ok": false, "result": "refused", "error": "answer_refused",
                                 "message": why.to_string(), "logged": false}),
                );
            }
        }
        match conn.call(&req) {
            Ok(v) => return Ok(v),
            Err(e)
                if idempotent
                    && dropped(&e)
                    && Instant::now() < deadline
                    && lock_held(&dir.join("owner.lock")) =>
            {
                thread::sleep(Duration::from_millis(20));
            }
            Err(e) => return Err(silent(e, next)),
        }
    }
}

/// A host that gave no answer, in plain words and what to do `next`, its kind kept; a host's own refusal as it is.
fn silent(e: io::Error, next: &str) -> io::Error {
    match e.kind() {
        io::ErrorKind::Other => e,
        kind => io::Error::new(
            kind,
            format!("Brigadier on your computer isn't responding. {next}"),
        ),
    }
}

/// The host's ping, none when no host holds the session: a refusal, or a host holding it that
/// didn't answer, is the error it is. Before any input, so a control's failure here is unsent.
pub fn ping(data: &Path, id: &str) -> io::Result<Option<Value>> {
    match call(data, id, json!({"op": "ping"})) {
        Err(_) if !held(&session_dir(data, id).join("owner.lock"))? => Ok(None),
        ping => ping.map(Some),
    }
}

/// After a call to its host `failed`: the session's lock, proof no host owns it, held till dropped
/// so none starts meanwhile. A host that holds it, or a lock that can't be taken, is an error.
pub fn unowned(data: &Path, id: &str, failed: &io::Error) -> io::Result<fs::File> {
    let refused = || io::Error::other(failed.to_string());
    take_lock(&session_dir(data, id).join("owner.lock"))?.ok_or_else(refused)
}

fn owner_info(data: &Path, id: &str) -> Option<Value> {
    serde_json::from_slice(&fs::read(session_dir(data, id).join("owner.json")).ok()?).ok()
}

pub fn state(data: &Path, id: &str) -> Owner {
    state_in(data, id, &[])
}

/// `state`, the host read from `all` when it's there (`procs::same_in`) [D200].
pub fn state_in(data: &Path, id: &str, all: &[procs::Proc]) -> Owner {
    if !lock_held(&session_dir(data, id).join("owner.lock")) {
        return Owner::Dead;
    }
    let info = owner_info(data, id).unwrap_or_default();
    let pid = info["pid"].as_i64().unwrap_or(0) as i32;
    match procs::same_in(all, pid, info["start_us"].as_u64().unwrap_or(0)) {
        Some(p) if p.stopped => Owner::Frozen,
        _ => Owner::Alive,
    }
}

pub fn pid(data: &Path, id: &str) -> Option<i32> {
    (state(data, id) != Owner::Dead)
        .then(|| owner_info(data, id)?["pid"].as_i64().map(|p| p as i32))
        .flatten()
}

/// Asks the host to exit, retrying while a just-stopped child is still being reaped. Fails if the
/// host still holds the session, so nothing deletes a folder a live host owns.
pub fn release(data: &Path, id: &str) -> io::Result<()> {
    let lock = session_dir(data, id).join("owner.lock");
    let deadline = Instant::now() + Duration::from_secs(5);
    while lock_held(&lock) {
        if Instant::now() >= deadline {
            return Err(io::Error::other(
                "the host did not exit; stop it before deleting",
            ));
        }
        let _ = call(data, id, json!({"op": "exit"}));
        thread::sleep(Duration::from_millis(100));
    }
    Ok(())
}
