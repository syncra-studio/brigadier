use super::DEADLINE;
use std::error::Error;
use std::io::{self, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::{Arc, mpsc};
use std::thread;
use std::time::Duration;
use tungstenite::WebSocket;

/// The TCP socket under it: it blocks through the handshakes and for a push, and answers
/// `WouldBlock` once `wait` hands it to the runtime, whose handle then says when to try again.
pub(super) struct Tcp {
    std: TcpStream,
    waited: Option<tokio::net::TcpStream>,
}

impl Tcp {
    /// From here on it never blocks. Called inside the runtime.
    pub(super) fn wait(&mut self) -> io::Result<()> {
        let std = self.std.try_clone()?;
        std.set_nonblocking(true)?;
        self.waited = Some(tokio::net::TcpStream::from_std(std)?);
        Ok(())
    }

    pub(super) fn waited(&self) -> Option<&tokio::net::TcpStream> {
        self.waited.as_ref()
    }
}

impl Read for Tcp {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match &self.waited {
            Some(tcp) => tcp.try_read(buf),
            None => self.std.read(buf),
        }
    }
}

impl Write for Tcp {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        match &self.waited {
            Some(tcp) => tcp.try_write(buf),
            None => self.std.write(buf),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub(super) trait Io: Read + Write + Send {
    fn tcp(&mut self) -> &mut Tcp;
}
impl Io for Tcp {
    fn tcp(&mut self) -> &mut Tcp {
        self
    }
}
impl Io for rustls::StreamOwned<rustls::ClientConnection, Tcp> {
    fn tcp(&mut self) -> &mut Tcp {
        &mut self.sock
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
    let tcp = Tcp {
        std: tcp,
        waited: None,
    };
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
