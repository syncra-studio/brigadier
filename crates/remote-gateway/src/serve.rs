//! `brigadier-remote`: the phone gateway (remote design §4). The daemon starts it confined
//! (`sandbox.sb` on macOS, `linux.rs` on Linux, an AppContainer and a job on Windows) with its
//! channel to the daemon and a TCP listener (main.rs, windows.rs). It holds no keys and parses nothing: it passes each peer's
//! length-prefixed messages (2-byte length, as Noise frames them) to the daemon as
//! `[stream u32][kind u8][len u16][bytes]`, and the daemon's back, dropping any peer that isn't
//! on a private, link-local or Tailscale address before a byte reaches the daemon. It also keeps
//! the one outbound socket to the relay the daemon names (`relay`). It ends when the daemon does.

#[path = "direct.rs"]
mod direct;
#[path = "relay.rs"]
mod relay;

use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::net::{IpAddr, Shutdown, TcpListener, TcpStream, UdpSocket};
use std::sync::{Arc, Mutex, MutexGuard, mpsc};
use std::thread;
use std::time::Duration;

const DATA: u8 = 0;
const OPEN: u8 = 1;
const CLOSE: u8 = 2;
/// Proposed: phones and pairing attempts at once; the daemon limits per source on top.
const MAX_STREAMS: usize = 32;
/// Proposed: how long a new peer has to send its first message.
const FIRST: Duration = Duration::from_secs(10);

type Peers = Arc<Mutex<HashMap<u32, mpsc::SyncSender<Vec<u8>>>>>;
type Daemon = Arc<Mutex<Box<dyn Write + Send>>>;

/// A lock a panicked thread held is taken all the same: one panic never ends every phone's stream.
pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// Serves until the daemon goes: `to` and `from` are its channel's two directions; `udp` carries Direct.
pub fn serve(
    mut to: Box<dyn Write + Send>,
    from: impl Read,
    listener: TcpListener,
    udp: UdpSocket,
) {
    let peers: Peers = Arc::default();
    // First: "confined and running" (the confinement came first) and the port it listens on.
    let port = listener.local_addr().map_or(0, |a| a.port()).to_be_bytes();
    if to.write_all(&[1, port[0], port[1]]).is_err() {
        std::process::exit(1);
    }
    let daemon: Daemon = Arc::new(Mutex::new(to));
    let tcp = peers.clone();
    let direct = direct::start(udp, daemon.clone(), move || lock(&tcp).len());
    {
        let (daemon, peers, live) = (daemon.clone(), peers.clone(), direct.live.clone());
        thread::spawn(move || accept(listener, &daemon, &peers, &live));
    }
    let _ = from_daemon(from, &peers, &daemon, &direct);
    // The daemon is gone: so is everything it was carrying.
    std::process::exit(0);
}

/// Private (RFC 1918, ULA, which holds Tailscale's IPv6), link-local, and Tailscale's 100.64/10.
/// Loopback is not: no other program on this computer reaches the daemon through here.
fn near(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            v4.is_private() || v4.is_link_local() || (a == 100 && b & 0xc0 == 64)
        }
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => near(v4.into()),
            None => v6.segments()[0] & 0xfe00 == 0xfc00 || v6.segments()[0] & 0xffc0 == 0xfe80,
        },
    }
}

fn send(daemon: &Daemon, stream: u32, kind: u8, bytes: &[u8]) -> io::Result<()> {
    if bytes.len() > usize::from(u16::MAX) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut frame = Vec::with_capacity(7 + bytes.len());
    frame.extend(stream.to_be_bytes());
    frame.push(kind);
    frame.extend((bytes.len() as u16).to_be_bytes());
    frame.extend(bytes);
    lock(daemon).write_all(&frame)
}

fn accept(
    listener: TcpListener,
    daemon: &Daemon,
    peers: &Peers,
    direct: &std::sync::atomic::AtomicUsize,
) {
    for (id, conn) in (1u32..).zip(listener.incoming()) {
        let Ok(conn) = conn else { continue };
        let Ok(addr) = conn.peer_addr() else { continue };
        let direct = direct.load(std::sync::atomic::Ordering::SeqCst);
        if !near(addr.ip()) || lock(peers).len() + direct >= MAX_STREAMS {
            continue;
        }
        let Ok(mut writer) = conn.try_clone() else {
            continue;
        };
        let _ = writer.set_nodelay(true);
        let _ = writer.set_write_timeout(Some(Duration::from_secs(5)));
        // Close drains the peer's FIFO (including a final pairing refusal) before shutdown.
        let (to, frames) = mpsc::sync_channel::<Vec<u8>>(1024);
        lock(peers).insert(id, to);
        thread::spawn(move || {
            for bytes in frames {
                let mut out = (bytes.len() as u16).to_be_bytes().to_vec();
                out.extend(bytes);
                if writer.write_all(&out).is_err() {
                    break;
                }
            }
            let _ = writer.shutdown(Shutdown::Both);
        });
        let (daemon, peers) = (daemon.clone(), peers.clone());
        thread::spawn(move || {
            let _ = send(&daemon, id, OPEN, addr.to_string().as_bytes());
            let _ = from_peer(conn, id, &daemon);
            if lock(&peers).remove(&id).is_some() {
                let _ = send(&daemon, id, CLOSE, &[]);
            }
        });
    }
}

fn from_peer(mut conn: TcpStream, id: u32, daemon: &Daemon) -> io::Result<()> {
    let mut len = [0; 2];
    // A peer that never says anything doesn't keep its place; the daemon times out the rest.
    conn.set_read_timeout(Some(FIRST))?;
    loop {
        conn.read_exact(&mut len)?;
        let mut bytes = vec![0; u16::from_be_bytes(len) as usize];
        conn.read_exact(&mut bytes)?;
        send(daemon, id, DATA, &bytes)?;
        conn.set_read_timeout(None)?;
    }
}

fn from_daemon(
    mut from: impl Read,
    peers: &Peers,
    daemon: &Daemon,
    direct: &direct::Direct,
) -> io::Result<()> {
    let mut head = [0; 7];
    let relay = relay::Relay::default();
    loop {
        from.read_exact(&mut head)?;
        let id = u32::from_be_bytes(head[..4].try_into().unwrap());
        let mut bytes = vec![0; u16::from_be_bytes([head[5], head[6]]) as usize];
        from.read_exact(&mut bytes)?;
        if (id == 0 && head[4] == direct::DIRECT) || (id & relay::TOP == 0 && id & direct::BIT != 0)
        {
            direct.take(id, head[4], bytes);
            continue;
        }
        if id == 0 || id & relay::TOP != 0 {
            relay::from_daemon(&relay, id, head[4], bytes, daemon);
            continue;
        }
        if head[4] == DATA {
            let to = lock(peers).get(&id).cloned();
            if let Some(to) = to
                && to.try_send(bytes).is_err()
            {
                // Stop the stream at the first gap. No later nonce goes onto this socket.
                if lock(peers).remove(&id).is_some() {
                    send(daemon, id, CLOSE, &[])?;
                }
            }
        } else {
            lock(peers).remove(&id);
        }
    }
}
