use super::DEADLINE;
use std::error::Error;
use std::io::{self, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::{Arc, mpsc};
use std::thread;
use std::time::Duration;
use tungstenite::WebSocket;

/// Blocking during the TLS/WebSocket handshakes and one-shot pushes, then upgraded inside the
/// relay's Tokio runtime so `carry` sleeps on socket readiness instead of polling.
pub(super) enum RelayTcp {
    Blocking(TcpStream),
    Async(tokio::net::TcpStream),
    Closed,
}

impl RelayTcp {
    fn upgrade_async(&mut self) -> io::Result<()> {
        let tcp = match std::mem::replace(self, Self::Closed) {
            Self::Blocking(tcp) => tcp,
            other => {
                *self = other;
                return Ok(());
            }
        };
        tcp.set_nonblocking(true)?;
        *self = Self::Async(tokio::net::TcpStream::from_std(tcp)?);
        Ok(())
    }

    fn async_tcp(&self) -> Option<&tokio::net::TcpStream> {
        match self {
            Self::Async(tcp) => Some(tcp),
            _ => None,
        }
    }
}

impl Read for RelayTcp {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self {
            Self::Blocking(tcp) => tcp.read(buf),
            Self::Async(tcp) => tcp.try_read(buf),
            Self::Closed => Err(io::Error::new(io::ErrorKind::NotConnected, "closed")),
        }
    }
}

impl Write for RelayTcp {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        match self {
            Self::Blocking(tcp) => tcp.write(buf),
            Self::Async(tcp) => tcp.try_write(buf),
            Self::Closed => Err(io::Error::new(io::ErrorKind::NotConnected, "closed")),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        match self {
            Self::Blocking(tcp) => tcp.flush(),
            Self::Async(_) => Ok(()),
            Self::Closed => Err(io::Error::new(io::ErrorKind::NotConnected, "closed")),
        }
    }
}

pub(super) trait Io: Read + Write + Send {
    fn upgrade_async(&mut self) -> io::Result<()>;
    fn async_tcp(&self) -> Option<&tokio::net::TcpStream>;
}
impl Io for RelayTcp {
    fn upgrade_async(&mut self) -> io::Result<()> {
        RelayTcp::upgrade_async(self)
    }
    fn async_tcp(&self) -> Option<&tokio::net::TcpStream> {
        RelayTcp::async_tcp(self)
    }
}
impl Io for rustls::StreamOwned<rustls::ClientConnection, RelayTcp> {
    fn upgrade_async(&mut self) -> io::Result<()> {
        self.sock.upgrade_async()
    }
    fn async_tcp(&self) -> Option<&tokio::net::TcpStream> {
        self.sock.async_tcp()
    }
}

pub(super) type Socket = WebSocket<Box<dyn Io>>;

/// The socket, or none when `keep` says this attempt was replaced before its handshakes.
pub(super) fn connect(
    url: &str,
    keep: &dyn Fn(TcpStream) -> bool,
) -> Result<Option<Socket>, Box<dyn Error>> {
    let (tls, rest) = match (url.strip_prefix("wss://"), url.strip_prefix("ws://")) {
        (Some(rest), _) => (true, rest),
        (_, Some(rest)) => (false, rest),
        _ => return Err("not a WebSocket URL".into()),
    };
    let authority = rest.split(['/', '?']).next().unwrap_or("");
    let (host, port) = match authority.rsplit_once(':') {
        Some((host, port)) => (host, port.parse()?),
        None => (authority, if tls { 443 } else { 80 }),
    };
    let tcp = dial(host, port)?;
    tcp.set_nodelay(true)?;
    tcp.set_read_timeout(Some(DEADLINE))?;
    tcp.set_write_timeout(Some(DEADLINE))?;
    if !keep(tcp.try_clone()?) {
        return Ok(None);
    }
    let tcp = RelayTcp::Blocking(tcp);
    let io: Box<dyn Io> = if tls {
        let roots = rustls::RootCertStore {
            roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
        };
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let config = rustls::ClientConfig::builder_with_provider(provider)
            .with_protocol_versions(&[&rustls::version::TLS13])?
            .with_root_certificates(roots)
            .with_no_client_auth();
        let name = host.to_string().try_into()?;
        let conn = rustls::ClientConnection::new(Arc::new(config), name)?;
        Box::new(rustls::StreamOwned::new(conn, tcp))
    } else {
        Box::new(tcp)
    };
    let mut request = tungstenite::client::IntoClientRequest::into_client_request(url)?;
    // The same for every computer: the relay learns nothing from it.
    request
        .headers_mut()
        .insert("User-Agent", "brigadier".parse()?);
    let (ws, _) = tungstenite::client::client(request, io).map_err(|e| e.to_string())?;
    Ok(Some(ws))
}

/// Give the resolver's preference a head start, without waiting out an unreachable route.
fn dial(host: &str, port: u16) -> io::Result<TcpStream> {
    let (tx, rx) = mpsc::channel();
    let mut error = io::Error::new(io::ErrorKind::AddrNotAvailable, "no address");
    for addr in (host, port).to_socket_addrs()? {
        let tx = tx.clone();
        thread::spawn(move || {
            let _ = tx.send(TcpStream::connect_timeout(&addr, DEADLINE));
        });
        match rx.recv_timeout(Duration::from_millis(250)) {
            Ok(Ok(tcp)) => return Ok(tcp),
            Ok(Err(e)) => error = e,
            Err(_) => {}
        }
    }
    drop(tx);
    for result in rx {
        match result {
            Ok(tcp) => return Ok(tcp),
            Err(e) => error = e,
        }
    }
    Err(error)
}
