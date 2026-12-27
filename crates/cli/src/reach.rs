//! How a `brigadier` command finds the daemon: a session's agent waits through a restart.

use brigadier_frames::{procs, wire};
use serde_json::{Value, json};
use std::path::Path;
use std::time::Duration;
use std::{env, process};

/// How long a session's agent waits for a daemon an update, a restart or a crash took away
/// (proposed): the next one is up in seconds.
const BACK: Duration = Duration::from_secs(30);

/// Whether the daemon went away under this connection, rather than not answering in time.
pub fn cut(e: &std::io::Error) -> bool {
    use std::io::ErrorKind::{BrokenPipe, ConnectionAborted, ConnectionReset, UnexpectedEof};
    matches!(
        e.kind(),
        BrokenPipe | ConnectionAborted | ConnectionReset | UnexpectedEof
    )
}

/// The daemon and who it says is calling, else what `agent_call` returns.
pub fn reach(data: &Path) -> Result<(wire::Conn, Value), Option<Value>> {
    use std::io::ErrorKind::{ConnectionRefused, NotFound, PermissionDenied};
    let started = std::time::Instant::now();
    loop {
        let asked = wire::connect_daemon(&data.join("daemon.sock"), Duration::from_secs(5))
            .and_then(|mut conn| Ok((conn.call(&json!({"id": 1, "op": "who"}))?, conn)));
        let e = match asked {
            Ok((who, conn)) => return Ok((conn, who)),
            Err(e) => e,
        };
        // Only a daemon that isn't there at all lets this run here: one that refuses or doesn't
        // answer holds the state, and a run here would read and change another.
        let gone = matches!(e.kind(), NotFound | ConnectionRefused);
        let refused = match gone || e.kind() == PermissionDenied {
            true => no_daemon(data, !gone),
            false => Some(
                json!({"ok": false, "error": format!("Brigadier is running but this shell can't reach it: {e}")}),
            ),
        };
        let back = (gone && refused.is_some() || cut(&e)) && !brigadier::owner::quitting(data);
        if !back || started.elapsed() > BACK {
            return Err(refused);
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

/// The refusal for a command that starts a program here, without the daemon, when a sandbox blocks
/// the socket: it would block the program too.
pub fn blocked(data: &Path) -> Option<Value> {
    let asked = wire::connect_daemon(&data.join("daemon.sock"), Duration::from_secs(5));
    let e = asked.err()?;
    (e.kind() == std::io::ErrorKind::PermissionDenied).then(|| no_daemon(data, true))?
}

/// With no daemon to ask, only a caller the kernel shows outside every session of this data
/// folder runs here; a session's agent, or a walk that can't finish, is refused. Paths only: no
/// session file is read. A sandbox that blocks the socket (Codex's) is named, so the agent asks
/// to run it outside, and that one approval covers every `brigadier` call [D2026].
fn no_daemon(data: &Path, blocked: bool) -> Option<Value> {
    if blocked {
        return Some(
            json!({"ok": false, "error": "Your shell's sandbox blocks Brigadier's socket. Run this `brigadier` command outside the sandbox (ask for that if you must); one approval covers every `brigadier` command that runs nothing else."}),
        );
    }
    let sessions = data.join("sessions");
    let ours = |dir: &str| Path::new(dir).parent().is_some_and(|p| p == sessions);
    let marked = env::var(brigadier_core::agent::SESSION).is_ok_and(|m| ours(&m));
    match procs::hosts_above(process::id() as i32) {
        Some(hosts) if !marked && !hosts.iter().any(|h| ours(&h.2)) => None,
        _ => Some(
            json!({"ok": false, "error": "Brigadier isn't running, so `brigadier` can't answer now."}),
        ),
    }
}
