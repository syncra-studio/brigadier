//! A passkey on a phone or tablet (CTAP 2.2's hybrid transport, the standard QR code): the phone scans the code and
//! proves over Bluetooth that it is near, then both meet at the tunnel server its maker runs, encrypted end to end.

use super::ctap::{Asked, Map, at, bytes, decode, encode, map, text};
use super::extensions::{Extras, Info};
use super::noise::{Handshake, Line, derive, new_key};
use super::{failed, random, status, tell};
use aes_gcm::aes::Aes256;
use aes_gcm::aes::cipher::{BlockCipherDecrypt, KeyInit};
use brigadier::browser::passkeys::Refusal;
use btleplug::api::{Central, CentralEvent, CentralState, Manager as _, ScanFilter};
use futures::StreamExt;
use hkdf::hmac::{Hmac, Mac};
use p256::elliptic_curve::sec1::ToSec1Point;
use serde_cbor_2::Value as Cbor;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::runtime::Runtime;
use tungstenite::client::IntoClientRequest;
use tungstenite::{Message, WebSocket};
use uuid::{Uuid, uuid};

/// Who may advertise a phone that scanned the code: FIDO's own service, and the one Google's phones began with.
const SERVICES: [Uuid; 2] = [
    uuid!("0000fff9-0000-1000-8000-00805f9b34fb"),
    uuid!("0000fde2-0000-1000-8000-00805f9b34fb"),
];
/// The tunnel servers the code says we know, by number: Google's and Apple's.
const SERVERS: [&str; 2] = ["cable.ua5v.com", "cable.auth.com"];
const DEADLINE: Duration = Duration::from_secs(20);

type Socket = WebSocket<rustls::StreamOwned<rustls::ClientConnection, TcpStream>>;

/// What's drawn from the code's secret, each for one use.
#[derive(Clone, Copy)]
enum Use {
    Signal = 1,
    Tunnel = 2,
    Handshake = 3,
}

fn drawn<const N: usize>(secret: &[u8; 16], salt: &[u8], what: Use) -> Result<[u8; N], Refusal> {
    derive(secret, salt, &(what as u32).to_le_bytes())
}

/// Digits only, which a QR code packs tightest: 7 bytes to 17 digits, the rest to as many as they can need.
fn digits(bytes: &[u8]) -> String {
    let number = |chunk: &[u8]| {
        let mut eight = [0; 8];
        eight[..chunk.len()].copy_from_slice(chunk);
        let width = [0, 3, 5, 8, 10, 13, 15, 17][chunk.len()];
        format!("{:0width$}", u64::from_le_bytes(eight))
    };
    bytes.chunks(7).map(number).collect()
}

/// The phone's signal, once its seal shows that it scanned this code.
fn signal(advert: &[u8], keys: &[u8; 64]) -> Option<[u8; 16]> {
    let (sealed, tag) = advert.split_at_checked(16)?;
    let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(&keys[32..]).ok()?;
    mac.update(sealed);
    if tag.len() != 4 || mac.verify_truncated_left(tag).is_err() {
        return None;
    }
    let mut block = sealed.try_into().ok()?;
    Aes256::new_from_slice(&keys[..32])
        .ok()?
        .decrypt_block(&mut block);
    let plain: [u8; 16] = block.into();
    (plain[0] == 0).then_some(plain)
}

/// The tunnel server a phone names by number: a known one, or the name the number itself spells.
fn server(number: u16) -> Option<String> {
    if number < 256 {
        return SERVERS.get(usize::from(number)).map(|s| s.to_string());
    }
    let mut seed = b"caBLEv2 tunnel server domain".to_vec();
    seed.extend_from_slice(&number.to_le_bytes());
    seed.push(0);
    let mut left = u64::from_le_bytes(*Sha256::digest(&seed).first_chunk()?);
    let end = [".com", ".org", ".net", ".info"][(left & 3) as usize];
    left >>= 2;
    let mut name = "cable.".to_owned();
    while left != 0 {
        name.push(b"abcdefghijklmnopqrstuvwxyz234567"[(left & 31) as usize] as char);
        left >>= 5;
    }
    Some(name + end)
}

/// Waits for a phone nearby that scanned the code. Bluetooth turned off is said, and waited for too.
async fn near(keys: &[u8; 64]) -> Result<[u8; 16], Refusal> {
    let bluetooth = |e: btleplug::Error| match e {
        btleplug::Error::PermissionDenied => denied(),
        e => failed(format!("Bluetooth didn't work: {e}")),
    };
    let manager = (btleplug::platform::Manager::new().await).map_err(bluetooth)?;
    let adapters = manager.adapters().await.map_err(bluetooth)?;
    let adapter = adapters.into_iter().next().ok_or_else(|| {
        failed("This computer has no Bluetooth, which a phone needs to prove it is near.")
    })?;
    let mut events = adapter.events().await.map_err(bluetooth)?;
    // macOS wants the services named. Linux's own filter misses iPhones, so everything is heard there.
    let filter = ScanFilter {
        services: match cfg!(target_os = "macos") {
            true => SERVICES.to_vec(),
            false => vec![],
        },
    };
    let mut state = adapter.adapter_state().await.map_err(bluetooth)?;
    loop {
        match state {
            CentralState::PoweredOn => {
                (adapter.start_scan(filter.clone()).await).map_err(bluetooth)?;
                status("waiting_scan");
            }
            CentralState::PoweredOff => status("bluetooth_off"),
            CentralState::Unknown => return Err(denied()),
        }
        state = loop {
            match events.next().await {
                Some(CentralEvent::StateUpdate(state)) => break state,
                Some(CentralEvent::ServiceDataAdvertisement { service_data, .. }) => {
                    let heard = SERVICES.iter().filter_map(|s| service_data.get(s));
                    if let Some(plain) = heard.filter_map(|a| signal(a, keys)).next() {
                        let _ = adapter.stop_scan().await;
                        return Ok(plain);
                    }
                }
                Some(_) => {}
                None => return Err(failed("Bluetooth stopped.")),
            }
        };
    }
}

fn denied() -> Refusal {
    let why = "Brigadier isn't allowed to use Bluetooth, which a phone needs to prove it is near.";
    Refusal::new("BluetoothDenied", why)
}

fn lost() -> Refusal {
    failed("The connection to the phone was lost. Scan the code again.")
}

fn connect(host: &str, path: &str) -> Result<Socket, Box<dyn std::error::Error>> {
    let address = (host, 443).to_socket_addrs()?.next().ok_or("no address")?;
    let tcp = TcpStream::connect_timeout(&address, DEADLINE)?;
    tcp.set_nodelay(true)?;
    tcp.set_read_timeout(Some(DEADLINE))?;
    let roots = rustls::RootCertStore {
        roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
    };
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()?
        .with_root_certificates(roots)
        .with_no_client_auth();
    let tls = rustls::ClientConnection::new(Arc::new(config), host.to_owned().try_into()?)?;
    let mut request = format!("wss://{host}{path}").into_client_request()?;
    let headers = request.headers_mut();
    headers.insert("Sec-WebSocket-Protocol", "fido.cable".parse()?);
    headers.insert("Origin", format!("wss://{host}").parse()?);
    let io = rustls::StreamOwned::new(tls, tcp);
    let (socket, _) = tungstenite::client::client(request, io).map_err(|e| e.to_string())?;
    // The phone's owner takes as long as they need; main ends this process when they give up.
    socket.get_ref().sock.set_read_timeout(None)?;
    Ok(socket)
}

fn send(socket: &mut Socket, message: Vec<u8>) -> Result<(), Refusal> {
    socket.send(Message::binary(message)).map_err(|_| lost())
}

fn receive(socket: &mut Socket) -> Result<Vec<u8>, Refusal> {
    loop {
        match socket.read().map_err(|_| lost())? {
            Message::Binary(bytes) => return Ok(bytes.into()),
            Message::Close(_) => return Err(lost()),
            _ => {}
        }
    }
}

/// Sends one command and waits for its answer, past whatever else the phone says. A message's first byte is its
/// kind: 0 ends the line, 1 is CTAP, 2 an offer to link this phone for good, which isn't taken.
fn command(socket: &mut Socket, line: &mut Line, command: &[u8]) -> Result<Vec<u8>, Refusal> {
    send(socket, line.encrypt(&[&[1], command].concat())?)?;
    loop {
        let message = line.decrypt(&receive(socket)?)?;
        match message.split_first() {
            Some((1, answer)) => return Ok(answer.to_vec()),
            Some((0, _)) | None => return Err(lost()),
            Some(_) => {}
        }
    }
}

/// What the phone tells of itself first: `{1: getInfo}`.
fn info(first: &[u8]) -> Info {
    let info = decode(first).and_then(|m| bytes(at(&m, 1)).map(Info::new));
    info.unwrap_or_default()
}

/// A command whose answer is only for an extension: its CBOR, or nothing where the phone turned it down.
fn extra(socket: &mut Socket, line: &mut Line, ask: &[u8]) -> Result<Option<Vec<u8>>, Refusal> {
    let reply = command(socket, line, ask)?;
    Ok(reply
        .split_first()
        .filter(|(status, _)| **status == 0)
        .map(|(_, cbor)| cbor.to_vec()))
}

pub fn answer(rt: &Runtime, asked: &Asked) -> Result<Value, Refusal> {
    let identity = new_key()?;
    let secret: [u8; 16] = random()?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH);
    let code: Map = map([
        (
            0,
            Cbor::Bytes(
                identity
                    .public_key()
                    .to_sec1_point(true)
                    .as_bytes()
                    .to_vec(),
            ),
        ),
        (1, Cbor::Bytes(secret.to_vec())),
        (2, Cbor::Integer(SERVERS.len() as i128)),
        (3, Cbor::Integer(now.map_or(0, |t| t.as_secs()).into())),
        (4, Cbor::Bool(false)),
        (5, text(if asked.ask.create { "mc" } else { "ga" })),
    ]);
    let uri = format!("FIDO:/{}", digits(&encode(code)?));
    let qr = qrcode::QrCode::new(&uri).map_err(|e| failed(e.to_string()))?;
    let svg = (qr.render::<qrcode::render::svg::Color>())
        .min_dimensions(240, 240)
        .build();
    tell(json!({"event": "qr", "uri": uri, "svg": svg}));
    let signal = rt.block_on(near(&drawn(&secret, &[], Use::Signal)?))?;
    status("connecting");
    // The signal: a zero, a nonce of 10, the phone's place at its server in 3, the server's number in 2.
    let host = server(u16::from_le_bytes([signal[14], signal[15]])).ok_or_else(lost)?;
    let hex = |bytes: &[u8]| -> String { bytes.iter().map(|b| format!("{b:02X}")).collect() };
    let tunnel: [u8; 16] = drawn(&secret, &[], Use::Tunnel)?;
    let path = format!("/cable/connect/{}/{}", hex(&signal[11..14]), hex(&tunnel));
    let mut socket = connect(&host, &path)
        .map_err(|e| failed(format!("Couldn't reach the phone through {host}: {e}")))?;
    let (handshake, hello) =
        Handshake::start(&identity, &drawn(&secret, &signal, Use::Handshake)?)?;
    send(&mut socket, hello)?;
    let mut line = handshake.finish(&identity, &receive(&mut socket)?)?;
    let mut extras = Extras::new(&asked.ask)?;
    extras.info = info(&line.decrypt(&receive(&mut socket)?)?);
    // Whether the phone can check its owner.
    let verify = extras.info.option("uv");
    let members = decode(asked.command(verify, &extras)?.get(1..).unwrap_or_default());
    if let Some(ask) = members.and_then(|m| extras.probe(&m))
        && let Some(reply) = extra(&mut socket, &mut line, &ask)?
    {
        extras.probed(&reply);
    }
    if let Some(ask) = extras.agreement()
        && let Some(reply) = extra(&mut socket, &mut line, &ask)?
    {
        extras.agreed(&reply);
    }
    status("confirm_phone");
    let reply = command(&mut socket, &mut line, &asked.command(verify, &extras)?)?;
    if let Some((0, answer)) = reply.split_first() {
        extras.answered(answer);
        let mut last = None;
        while let Some(ask) = extras.next(last.as_deref()) {
            last = extra(&mut socket, &mut line, &ask).unwrap_or_default();
        }
    }
    if let Ok(bye) = line.encrypt(&[0]) {
        let _ = send(&mut socket, bye);
    }
    let _ = socket.close(None);
    match reply.split_first() {
        Some((0, answer)) => {
            let transports = ["hybrid", "internal"];
            asked.answer(answer, &transports, asked.discoverable(), &extras.results)
        }
        Some((status, _)) => Err(asked.refused(*status)),
        None => Err(lost()),
    }
}
