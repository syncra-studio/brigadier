//! Direct (w26 plan, D71): the phone's QUIC straight to this computer over a hole-punched UDP path,
//! the relay only introducing it. The daemon asks (kind `DIRECT` on stream 0, `<ticket> <ip:port>…`):
//! the ticket is opened for 30 s, STUN at Cloudflare learns this socket's public addresses, and a
//! few punch packets go to the phone's; the answer goes back up (`{"ticket","cands","pin"}`). The
//! phone then dials QUIC with `t<ticket>.brigadier` as TLS server name and the pin checked. Only a handshake
//! naming an open ticket gets a certificate, and the ticket is used up by it; at most 4 handshakes
//! and 8 connections at once, each exactly one bidirectional stream, no datagrams. The stream joins
//! the daemon as a TCP peer does (`direct:<ip> <ticket>`, then 2-byte-length messages), so Noise and
//! the device signature run on it unchanged. The certificate is made at start and lives only in
//! memory here: its pin reaches the phone inside the Noise-encrypted answer each time.

#[path = "direct/tls.rs"]
mod tls;

use tls::{server, ticket_of};

use std::collections::HashMap;
use std::io::{self, IoSliceMut};
use std::net::{IpAddr, SocketAddr, ToSocketAddrs, UdpSocket};
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::thread;
use std::time::{Duration, Instant};

use quinn::udp::{RecvMeta, Transmit};
use quinn::{AsyncUdpSocket, UdpPoller};
use tokio::sync::{mpsc, oneshot};

use super::{CLOSE, DATA, Daemon, FIRST, OPEN, send};

pub const DIRECT: u8 = 7;
/// A direct stream's id has this bit set (the relay's has the top one).
pub const BIT: u32 = 1 << 30;
const ALPN: &[u8] = b"brigadier/direct/1";
const STUN: &str = "stun.cloudflare.com:3478";
const TICKET: Duration = Duration::from_secs(30);
const HANDSHAKING: usize = 4;
const CONNECTIONS: usize = 8;
/// Messages waiting for one slow phone; past it the stream is ended, as the relay's queue does.
const QUEUE: usize = 1024;

#[derive(Default)]
struct Shared {
    tickets: HashMap<String, Instant>,
    /// Each stream's queue to its phone, and what ends it at once, a write held up by a phone that stops reading too.
    peers: HashMap<u32, (mpsc::Sender<Vec<u8>>, Arc<tokio::sync::Notify>)>,
    /// STUN transactions waiting for their answer.
    stun: HashMap<[u8; 12], oneshot::Sender<SocketAddr>>,
}

pub struct Direct {
    daemon: Daemon,
    shared: Arc<Mutex<Shared>>,
    asks: mpsc::UnboundedSender<Vec<u8>>,
    /// Direct connections now, counted with the TCP peers against `MAX_STREAMS`.
    pub live: Arc<AtomicUsize>,
}

/// Serves direct connections on `sock`, the UDP socket the daemon bound (or Windows' own), on a
/// thread of its own.
pub fn start(sock: UdpSocket, daemon: Daemon, tcp: impl Fn() -> usize + Send + 'static) -> Direct {
    let shared = Arc::<Mutex<Shared>>::default();
    let live = Arc::new(AtomicUsize::new(0));
    let (asks, rx) = mpsc::unbounded_channel();
    let (sh, lv, d) = (shared.clone(), live.clone(), daemon.clone());
    thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build();
        if let Ok(rt) = rt {
            let _ = rt.block_on(run(sock, sh, lv, rx, d, tcp));
        }
    });
    Direct {
        daemon,
        shared,
        asks,
        live,
    }
}

impl Direct {
    /// A frame from the daemon: an ask on stream 0, else a direct stream's data or close.
    pub fn take(&self, id: u32, kind: u8, bytes: Vec<u8>) {
        if id == 0 {
            let _ = self.asks.send(bytes);
            return;
        }
        let mut sh = self.shared.lock().unwrap();
        let Some((to, stop)) = sh.peers.get(&id) else {
            return;
        };
        if kind == DATA && to.try_send(bytes).is_ok() {
            return;
        }
        stop.notify_one();
        sh.peers.remove(&id);
        drop(sh);
        // A phone this far behind is ended here; the daemon learns it, as when the phone goes.
        if kind == DATA {
            let _ = send(&self.daemon, id, CLOSE, &[]);
        }
    }
}

async fn run(
    sock: UdpSocket,
    shared: Arc<Mutex<Shared>>,
    live: Arc<AtomicUsize>,
    mut asks: mpsc::UnboundedReceiver<Vec<u8>>,
    daemon: Daemon,
    tcp: impl Fn() -> usize,
) -> io::Result<()> {
    // Inherited blocking: one blocking read would stop this whole thread.
    sock.set_nonblocking(true)?;
    let raw = sock.try_clone()?;
    let cert =
        rcgen::generate_simple_self_signed(vec!["brigadier".into()]).map_err(io::Error::other)?;
    let der = cert.cert.der().to_vec();
    let pin = hex(ring::digest::digest(&ring::digest::SHA256, &der).as_ref());
    let config = server(der, cert.signing_key.serialize_der(), shared.clone())?;
    let runtime = Arc::new(quinn::TokioRuntime);
    let inner = quinn::Runtime::wrap_udp_socket(&*runtime, sock)?;
    let tap = Arc::new(Tap {
        inner,
        shared: shared.clone(),
    });
    let ep = quinn::Endpoint::new_with_abstract_socket(
        quinn::EndpointConfig::default(),
        Some(config),
        tap,
        runtime,
    )?;
    let raw = Arc::new(raw);
    let handshaking = Arc::new(AtomicUsize::new(0));
    let mut next = 0u32;
    loop {
        tokio::select! {
            ask = asks.recv() => {
                let Some(ask) = ask else { return Ok(()) };
                let (shared, raw, daemon, pin) = (shared.clone(), raw.clone(), daemon.clone(), pin.clone());
                tokio::spawn(async move { introduce(&ask, &shared, &raw, &daemon, &pin).await });
            }
            inc = ep.accept() => {
                let Some(inc) = inc else { return Ok(()) };
                let now = live.load(Ordering::SeqCst);
                if handshaking.load(Ordering::SeqCst) >= HANDSHAKING || now >= CONNECTIONS || now + tcp() >= super::MAX_STREAMS {
                    inc.refuse();
                    continue;
                }
                next = next.wrapping_add(1) & (BIT - 1);
                let id = BIT | next.max(1);
                let (shared, daemon, live, handshaking) = (shared.clone(), daemon.clone(), live.clone(), handshaking.clone());
                handshaking.fetch_add(1, Ordering::SeqCst);
                tokio::spawn(async move {
                    let conn = tokio::time::timeout(FIRST, async { inc.accept()?.await }).await;
                    handshaking.fetch_sub(1, Ordering::SeqCst);
                    if let Ok(Ok(conn)) = conn {
                        live.fetch_add(1, Ordering::SeqCst);
                        peer(conn, id, &shared, &daemon).await;
                        live.fetch_sub(1, Ordering::SeqCst);
                    }
                });
            }
        }
    }
}

/// One ask: open its ticket, punch toward the phone, answer with this side's candidates.
async fn introduce(
    ask: &[u8],
    shared: &Mutex<Shared>,
    raw: &UdpSocket,
    daemon: &Daemon,
    pin: &str,
) {
    let Some((ticket, to)) = parse(ask) else {
        return;
    };
    {
        let mut sh = shared.lock().unwrap();
        sh.tickets.retain(|_, at| at.elapsed() < TICKET);
        sh.tickets.insert(ticket.clone(), Instant::now());
    }
    let punch = async {
        for _ in 0..25 {
            for to in &to {
                let _ = raw.send_to(b"brigadier punch", *to);
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    };
    let gather = async {
        let (v4, v6) = tokio::join!(stun(raw, shared, false), stun(raw, shared, true));
        let cands: Vec<String> = [v6, v4]
            .into_iter()
            .flatten()
            .map(|a| a.to_string())
            .collect();
        let answer = format!(
            r#"{{"ticket":"{ticket}","pin":"{pin}","cands":[{}]}}"#,
            cands
                .iter()
                .map(|c| format!("\"{c}\""))
                .collect::<Vec<_>>()
                .join(",")
        );
        let _ = send(daemon, 0, DIRECT, answer.as_bytes());
    };
    tokio::join!(punch, gather);
}

/// `<ticket> <ip:port>…`: 32 hex digits, then the phone's candidates.
fn parse(ask: &[u8]) -> Option<(String, Vec<SocketAddr>)> {
    let mut words = std::str::from_utf8(ask).ok()?.split(' ');
    let ticket: String = words.next()?.into();
    if ticket.len() != 32 || !ticket.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let to = words.filter_map(|a| a.parse().ok());
    // Only addresses out on the internet: punching is never a way to reach this network.
    let to = to
        .filter(|a: &SocketAddr| public(a.ip()))
        .take(4)
        .map(mapped)
        .collect();
    Some((ticket, to))
}

fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_multicast()
                || v4.is_broadcast()
                || (a == 100 && b & 0xc0 == 64))
        }
        IpAddr::V6(v6) => {
            let s = v6.segments()[0];
            v6.to_ipv4_mapped().is_none() && s & 0xe000 == 0x2000
        }
    }
}

/// The socket is IPv6 taking IPv4 too: IPv4 goes as `::ffff:a.b.c.d`.
fn mapped(a: SocketAddr) -> SocketAddr {
    match a.ip() {
        IpAddr::V4(v4) => SocketAddr::new(v4.to_ipv6_mapped().into(), a.port()),
        _ => a,
    }
}

/// This socket's public address in one family, from a STUN binding (RFC 5389), or none.
async fn stun(raw: &UdpSocket, shared: &Mutex<Shared>, v6: bool) -> Option<SocketAddr> {
    let to = tokio::task::spawn_blocking(move || {
        STUN.to_socket_addrs().ok()?.find(|a| a.is_ipv6() == v6)
    })
    .await
    .ok()??;
    let txn: [u8; 12] = rand();
    let (tx, mut rx) = oneshot::channel();
    shared.lock().unwrap().stun.insert(txn, tx);
    let mut req = vec![0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42];
    req.extend(txn);
    let mut found = None;
    for wait in [300, 600, 1200] {
        let _ = raw.send_to(&req, mapped(to));
        if let Ok(Ok(a)) = tokio::time::timeout(Duration::from_millis(wait), &mut rx).await {
            found = Some(a);
            break;
        }
    }
    shared.lock().unwrap().stun.remove(&txn);
    found.filter(|a| public(a.ip()))
}

fn rand() -> [u8; 12] {
    let mut b = [0; 12];
    let _ = ring::rand::SecureRandom::fill(&ring::rand::SystemRandom::new(), &mut b);
    b
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// A STUN answer's XOR-MAPPED-ADDRESS.
fn mapped_address(b: &[u8]) -> Option<SocketAddr> {
    let mut i = 20;
    while i + 4 <= b.len() {
        let (t, l) = (
            u16::from_be_bytes([b[i], b[i + 1]]),
            usize::from(u16::from_be_bytes([b[i + 2], b[i + 3]])),
        );
        let v = b.get(i + 4..i + 4 + l)?;
        if t == 0x0020 && l >= 8 {
            let port = u16::from_be_bytes([v[2], v[3]]) ^ 0x2112;
            let mask: Vec<u8> = b[4..20].to_vec();
            let x = |n: usize| -> Option<Vec<u8>> {
                Some(
                    v.get(4..4 + n)?
                        .iter()
                        .zip(&mask)
                        .map(|(a, m)| a ^ m)
                        .collect(),
                )
            };
            let ip: IpAddr = match v[1] {
                1 => <[u8; 4]>::try_from(x(4)?).ok()?.into(),
                _ => <[u8; 16]>::try_from(x(16)?).ok()?.into(),
            };
            return Some(SocketAddr::new(ip, port));
        }
        i += 4 + ((l + 3) & !3);
    }
    None
}

/// quinn's socket with STUN answers taken out before quinn sees them, so one socket (one NAT
/// mapping) serves both.
#[derive(Debug)]
struct Tap {
    inner: Arc<dyn AsyncUdpSocket>,
    shared: Arc<Mutex<Shared>>,
}

impl std::fmt::Debug for Shared {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Shared")
    }
}

impl AsyncUdpSocket for Tap {
    fn create_io_poller(self: Arc<Self>) -> Pin<Box<dyn UdpPoller>> {
        self.inner.clone().create_io_poller()
    }
    fn try_send(&self, transmit: &Transmit) -> io::Result<()> {
        self.inner.try_send(transmit)
    }
    fn poll_recv(
        &self,
        cx: &mut Context,
        bufs: &mut [IoSliceMut<'_>],
        meta: &mut [RecvMeta],
    ) -> Poll<io::Result<usize>> {
        let n = match self.inner.poll_recv(cx, bufs, meta) {
            Poll::Ready(Ok(n)) => n,
            other => return other,
        };
        for (buf, m) in bufs.iter().zip(meta.iter_mut()).take(n) {
            let b = &buf[..m.len];
            // A binding success answer: type 0x0101 and the magic cookie.
            if b.len() >= 20 && b[..2] == [1, 1] && b[4..8] == [0x21, 0x12, 0xa4, 0x42] {
                let txn: [u8; 12] = b[8..20].try_into().unwrap();
                if let (Some(tx), Some(a)) = (
                    self.shared.lock().unwrap().stun.remove(&txn),
                    mapped_address(b),
                ) {
                    let _ = tx.send(a);
                }
                // Zero bytes: quinn reads nothing of it.
                m.len = 0;
            }
        }
        Poll::Ready(Ok(n))
    }
    fn local_addr(&self) -> io::Result<SocketAddr> {
        self.inner.local_addr()
    }
    fn max_transmit_segments(&self) -> usize {
        self.inner.max_transmit_segments()
    }
    fn max_receive_segments(&self) -> usize {
        self.inner.max_receive_segments()
    }
    fn may_fragment(&self) -> bool {
        self.inner.may_fragment()
    }
}

/// One phone's connection: its one stream carried to the daemon until either side ends it.
async fn peer(conn: quinn::Connection, id: u32, shared: &Mutex<Shared>, daemon: &Daemon) {
    // shortcut: `send` writes to the daemon's channel blocking this one thread, as the TCP peers'
    // threads do; give it a queue if a slow daemon ever holds up the other phones.
    let ticket = (conn.handshake_data())
        .and_then(|h| h.downcast::<quinn::crypto::rustls::HandshakeData>().ok())
        .and_then(|h| Some(ticket_of(&h.server_name?)?.to_string()));
    let stream = tokio::time::timeout(FIRST, conn.accept_bi()).await;
    let (Some(ticket), Ok(Ok((mut tx, mut rx)))) = (ticket, stream) else {
        return conn.close(0u32.into(), b"");
    };
    let (to, mut from_daemon) = mpsc::channel::<Vec<u8>>(QUEUE);
    let stop = Arc::new(tokio::sync::Notify::new());
    shared.lock().unwrap().peers.insert(id, (to, stop.clone()));
    let source = format!(
        "direct:{} {ticket}",
        conn.remote_address().ip().to_canonical()
    );
    if send(daemon, id, OPEN, source.as_bytes()).is_err() {
        return conn.close(0u32.into(), b"");
    }
    let up = async {
        let mut first = true;
        loop {
            let mut len = [0; 2];
            let read = async {
                rx.read_exact(&mut len).await.ok()?;
                let mut bytes = vec![0; usize::from(u16::from_be_bytes(len))];
                rx.read_exact(&mut bytes).await.ok()?;
                Some(bytes)
            };
            // A peer that never says anything doesn't keep its place; the daemon times out the rest.
            let bytes = match first {
                true => tokio::time::timeout(FIRST, read).await.ok().flatten(),
                false => read.await,
            };
            let Some(bytes) = bytes else { return };
            first = false;
            if send(daemon, id, DATA, &bytes).is_err() {
                return;
            }
        }
    };
    let down = async {
        while let Some(bytes) = from_daemon.recv().await {
            let mut out = (bytes.len() as u16).to_be_bytes().to_vec();
            out.extend(bytes);
            if tx.write_all(&out).await.is_err() {
                return;
            }
        }
    };
    tokio::select! { _ = up => {}, _ = down => {}, _ = stop.notified() => {} }
    conn.close(0u32.into(), b"");
    if shared.lock().unwrap().peers.remove(&id).is_some() {
        let _ = send(daemon, id, CLOSE, &[]);
    }
}
