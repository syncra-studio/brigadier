//! The data folder's running daemon, found and stopped for a newer build's.

use super::{HANDSHAKE_TIMEOUT, PROTOCOL_VERSION, awake::Awake, install};
use brigadier_core::awake_mode;
use brigadier_frames::{lock_held, procs, wire};
use serde_json::Value;
use std::io::{self, Write};
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

/// An app update starts its daemon while the old one still runs. Stops the running one if its build
/// number is lower, and says whether it did. A daemon from before build numbers (no `build` in its
/// hello or refusal) counts as older. A refusal alone is never a reason, and a daemon that doesn't
/// answer or is the same build (Intel's aside) or newer stays, so two app copies never replace
/// each other's.
pub(super) fn replace_older(data: &Path, awake: &mut Awake) -> io::Result<bool> {
    let Some((pid, build)) = answering(data)? else {
        return Ok(false);
    };
    if !install::outdated(pid, build) {
        install::stays(data, pid, build);
        return Ok(false);
    }
    // The old one may hold the Mac awake: hold first, until this one's first pass decides.
    if awake_mode(data) != "off" || brigadier_core::overnight::any_night(data) {
        awake.hold_confirmed();
    }
    stop(data, pid);
    Ok(true)
}

/// The pid and build (none before build numbers) of the daemon answering on the socket, if one does.
pub(super) fn answering(data: &Path) -> io::Result<Option<(i32, Option<u64>)>> {
    // A daemon starting up doesn't answer, an elevated one's user can't be told: leave either be.
    let Ok(mut stream) = wire::connect_socket(&data.join("daemon.sock")) else {
        return Ok(None);
    };
    if !wire::same_user(&stream).unwrap_or(false) {
        return Ok(None);
    }
    // The kernel names the listener, whatever version it is.
    let pid = wire::peer_pid(&stream).unwrap_or(0);
    if pid <= 0 {
        return Ok(None);
    }
    stream.set_read_timeout(Some(HANDSHAKE_TIMEOUT))?;
    stream.write_all(&PROTOCOL_VERSION.to_be_bytes())?;
    let Some(first) = wire::read_frame(&mut stream)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
    else {
        return Ok(None);
    };
    Ok(Some((pid, first["build"].as_u64())))
}

/// Stops the daemon `pid`, harder if it doesn't let go of its lock.
pub(super) fn stop(data: &Path, pid: i32) {
    let lock = data.join("daemon.lock");
    let start = procs::info(pid).map_or(0, |p| p.start_us);
    for kill in [false, true] {
        match kill {
            true => procs::kill_checked(pid, start),
            false => procs::term_checked(pid, start),
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        while lock_held(&lock) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        if !lock_held(&lock) {
            break;
        }
    }
}
