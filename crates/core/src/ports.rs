//! Each session's ten ports, `BRIGADIER_PORT` to +9, so parallel sessions' dev servers don't
//! meet on one (as Conductor's CONDUCTOR_PORT): chosen once, on first need, and kept in the
//! session's folder, so restarts keep it, its archive lends it to the next session and its delete
//! frees it.

use std::collections::HashSet;
use std::fs;
use std::io::ErrorKind;
#[cfg(not(windows))]
use std::net::TcpStream;
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, UdpSocket};
use std::path::Path;
#[cfg(not(windows))]
use std::time::Duration;

/// The first of the session's ports, in everything that runs for it.
pub const VAR: &str = "BRIGADIER_PORT";
const FILE: &str = "port";
/// Blocks of ten from here to 49999, clear of Brigadier's own and the usual dev ports.
const FIRST: u16 = 40000;
const BLOCKS: u16 = 1000;

fn kept(dir: &Path) -> Option<u16> {
    fs::read_to_string(dir.join(FILE)).ok()?.trim().parse().ok()
}

/// Whether nothing is bound (TCP or UDP) or listening on 127.0.0.1:`port` or [::1]:`port` now,
/// where Node and Vite put a server on "localhost". A machine without IPv6 has none on ::1.
pub fn free(port: u16) -> bool {
    let v4 = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let v6 = SocketAddr::from((Ipv6Addr::LOCALHOST, port));
    // Windows takes the whole 50 ms to refuse a closed port, 1.3 s for a session's ten: ask it.
    #[cfg(windows)]
    let quiet = |at: &SocketAddr| {
        let all = brigadier_frames::procs::listeners();
        !all.iter().any(|l| l.0 == at.port())
    };
    #[cfg(not(windows))]
    let quiet = |at| TcpStream::connect_timeout(at, Duration::from_millis(50)).is_err();
    let unused = |e: std::io::Error| e.kind() != ErrorKind::AddrInUse;
    TcpListener::bind(v4).is_ok()
        && UdpSocket::bind(v4).is_ok()
        && quiet(&v4)
        && TcpListener::bind(v6).map_or_else(unused, |_| true)
        && UdpSocket::bind(v6).map_or_else(unused, |_| true)
        && quiet(&v6)
}

/// The session's first port: its kept one, else the first block no other session not deleted
/// holds and none of whose ten ports is in use, kept for it. None outside a session's folder.
pub fn of(dir: &Path) -> Option<u16> {
    let Some(sessions) = dir.parent().filter(|p| p.ends_with("sessions")) else {
        return kept(dir);
    };
    // Read under the lock too: an allocation meanwhile can't take a block as it's read.
    let one = crate::projects::lock(sessions.parent()?, "ports.lock").ok();
    if let Some(port) = kept(dir) {
        return Some(port);
    }
    let _one = one?;
    dir.join("session.json").exists().then_some(())?;
    // An archived session's block is free for the next: it takes the first free one on restore.
    // One restoring now keeps its own.
    let (mut held, mut parked) = (HashSet::new(), vec![]);
    for p in fs::read_dir(sessions).ok()?.flatten().map(|e| e.path()) {
        let Some(port) = kept(&p).filter(|_| p.join("session.json").exists()) else {
            continue;
        };
        let retired = crate::session::retired(&p).is_some()
            && crate::session::lifecycle(&p).1["op"].as_str() != Some("restore");
        match retired {
            true => parked.push((port, p)),
            false => _ = held.insert(port),
        }
    }
    let port = (0..BLOCKS)
        .map(|i| FIRST + i * 10)
        .find(|p| !held.contains(p) && (*p..p + 10).all(free))?;
    for (_, p) in parked.iter().filter(|(at, _)| *at == port) {
        let _ = fs::remove_file(p.join(FILE));
    }
    crate::write_atomic(&dir.join(FILE), port.to_string().as_bytes()).ok()?;
    Some(port)
}

/// `BRIGADIER_PORT` for the session in `dir`, when it has one.
pub fn env(dir: &Path) -> Option<(String, String)> {
    of(dir).map(|port| (VAR.into(), port.to_string()))
}
