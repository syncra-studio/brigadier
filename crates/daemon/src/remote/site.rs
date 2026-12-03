//! A mockup's page on the phone, live [D5, D9, D12, D16]: the phone's mockup viewer reaches the
//! pages its record names through this stream, as a preview tunnel does; a session's other pages
//! it watches live in their tabs on the computer instead (screen.rs) [w08]. `run ["site", <session>,
//! <port>]` (power "site", Live tabs, on unless switched off on the computer) adds that port to this stream's grant; under it the phone
//! opens TCP connections, each naming its port (`tcp_open {cid, port}`), writes (`tcp {cid, d}`),
//! acks what it took (`tcp_ack {cid, n}`) and closes them (`tcp_close {cid}`). The daemon connects
//! only to loopback on a granted port and sends what it reads as `{tcp: cid, n, z|d}` (`n` bytes,
//! raw deflate when smaller) and `{tcp: cid, end}`. A grant ends when the phone leaves
//! (`site_stop`), the switch goes off, its sign-in ends or the stream does: its connections are shut
//! with it (`Drop`). `run ["site", <session>, "open", <url>]` opens a local page in a browser tab on
//! the computer, answering its id for the phone to watch. Opening needs no Face ID, only the switch
//! [D19, D20]; each grant and opened tab goes into the device's Activity.

use super::allow::{Ctx, REFUSED, plain};
use super::fresh;
use super::link::{self, Stream};
use super::{STATE, State, devices, powers};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, Ipv6Addr, Shutdown, SocketAddr, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

/// Proposed: bytes a connection may have on the way to the phone unacked, the most read at once,
/// and connections a grant may hold (a browser opens about 6 per host).
const WINDOW: u64 = 256 * 1024;
const PIECE: usize = 32 * 1024;
const CONNS: usize = 16;
/// Phone writes a connection may have queued for the site; past it the site isn't reading and the connection ends.
const QUEUE: usize = 64;
const CONNECT: Duration = Duration::from_secs(2);

static MADE: AtomicU64 = AtomicU64::new(0);

pub(super) struct Grant {
    ports: HashSet<u16>,
    signed: Instant,
    conns: HashMap<u64, Conn>,
}

struct Conn {
    key: u64,
    tcp: TcpStream,
    flow: Arc<(Mutex<Flow>, Condvar)>,
    /// To the connection's writer, so a site that stops reading never blocks `STATE`.
    to: SyncSender<Vec<u8>>,
}

#[derive(Default)]
struct Flow {
    unacked: u64,
    gone: bool,
}

impl Drop for Conn {
    fn drop(&mut self) {
        let _ = self.tcp.shutdown(Shutdown::Both);
        self.flow.0.lock().unwrap().gone = true;
        self.flow.1.notify_all();
    }
}

/// A tab the phone opened on the computer, to watch there: its port never becomes one the phone may
/// reach [phone D70].
const PHONE_TAB: &str = "phone-";

/// The port of a page of mockup worker `owner`'s: plain http only.
fn listed(cx: &Ctx, owner: &str, port: u16) -> bool {
    (mockup_pages(cx, owner).iter()).any(|u| local(u) == Some(port))
}

/// Mockup worker `owner`'s pages, as its record names them: each variant's, the real screen and
/// its dev server [phone-polish D70, D142].
fn mockup_pages(cx: &Ctx, owner: &str) -> Vec<String> {
    let m = brigadier::run(cx.data, &["mockup".into(), owner.into()]).unwrap_or_default();
    let rounds = m["rounds"].as_array().into_iter().flatten();
    let variants = rounds.flat_map(|r| r["variants"].as_array().into_iter().flatten());
    (variants.map(|v| &v["url"]))
        .chain([&m["real"], &m["server"]["url"], &m["status"]["real"]])
        .filter_map(|u| u.as_str().map(String::from))
        .collect()
}

/// A plain http address on a loopback name the tunnel reaches, and its port.
fn local(url: &str) -> Option<u16> {
    let origin = url.strip_prefix("http://")?.split(['/', '?', '#']).next()?;
    // Only a plain host and port: a browser reads `\` as `/`, so `a.com\@x.localhost` is a.com.
    let plain = |c: char| c.is_ascii_alphanumeric() || ".-:[]".contains(c);
    if url.contains('\\') || !origin.chars().all(plain) {
        return None;
    }
    let host = match origin.rsplit_once(':') {
        Some((host, p)) if !p.ends_with(']') => host,
        _ => origin,
    }
    .to_ascii_lowercase();
    // Only names `connect` reaches: 127.0.0.2 would be another server than 127.0.0.1's on that port.
    let named = host == "localhost"
        || host.ends_with(".localhost")
        || host == "127.0.0.1"
        || host == "[::1]"
        || host == "0.0.0.0";
    named.then(|| port_of(origin)).flatten()
}

/// An http origin's port; with none (`localhost`, `[::1]`), HTTP's 80.
fn port_of(origin: &str) -> Option<u16> {
    match origin.rsplit_once(':') {
        Some((_, p)) if !p.ends_with(']') => p.parse().ok(),
        _ => Some(80),
    }
}

/// `run ["site", <session>, <port>]`: the port it may have, or why not.
pub(super) fn port(cx: &Ctx, args: &[String]) -> Result<u16, &'static str> {
    let [_, owner, port] = args else {
        return Err(REFUSED);
    };
    cx.visible(owner)?;
    plain(port)?;
    let port: u16 = port.parse().map_err(|_| REFUSED)?;
    if !switched_on(cx.data, cx.device) {
        return Err(fresh::OFF);
    }
    if !listed(cx, owner, port) {
        return Err("That site isn't running now");
    }
    Ok(port)
}

/// `run ["site", <session>, "open", <url>]`: a local page the phone may not reach, to open behind in
/// a browser tab of the session on the computer, marked as the phone's so it stays unreachable; the
/// phone watches it there.
/// The checks pass here; `open_behind` opens it.
pub(super) fn open(cx: &Ctx, args: &[String]) -> Result<Vec<String>, &'static str> {
    let [_, owner, _, url] = args else {
        return Err(REFUSED);
    };
    cx.visible(owner)?;
    if !switched_on(cx.data, cx.device) {
        return Err(fresh::OFF);
    }
    local(url).ok_or(REFUSED)?;
    let mut n = [0u8; 8];
    getrandom::fill(&mut n).map_err(|_| REFUSED)?;
    let tab = format!("{PHONE_TAB}{:016x}", u64::from_le_bytes(n));
    Ok(["tabs", owner, "open", &tab, "browser", url, "--behind"]
        .map(String::from)
        .into())
}

/// Opens the tab `open` checked off `STATE`, as the session's lock it waits on may be an archive's for a
/// while, then answers request `re` on stream `id`, if it is still the one signed in at `signed`.
pub(super) struct Behind {
    pub data: PathBuf,
    pub device: String,
    pub id: u32,
    pub signed: Instant,
    pub re: Value,
}

pub(super) fn open_behind(at: Behind, args: Vec<String>, argv: Vec<String>) {
    thread::spawn(move || {
        let answer = match brigadier::run(&at.data, &argv) {
            Ok(done) => {
                powers::log(&at.data, &at.device, "site", &args);
                // A page already open keeps its own tab, not the id asked for: answer the one it's in.
                let tab = (done["tabs"].as_array().into_iter().flatten())
                    .find(|t| {
                        t["id"] == argv[3] || (t["kind"] == "browser" && t["target"] == argv[5])
                    })
                    .and_then(|t| t["id"].as_str())
                    .unwrap_or(&argv[3]);
                json!({"ok": done["ok"] == true, "tab": tab, "re": at.re})
            }
            Err(_) => {
                json!({"ok": false, "error": "Couldn't open it on the computer", "re": at.re})
            }
        };
        let mut s = STATE.lock().unwrap();
        // A stream id comes again after a restart: never answer another sign-in's request.
        if super::terminal::signed_in(&s, s.streams.get(&at.id)) == Some(at.signed) {
            let _ = link::reply(&mut s, at.id, &answer);
        }
    });
}

/// The signature passed: this stream may reach that port too, under the grant it holds in this sign-in.
pub(super) fn grant(stream: &mut Stream, port: u16, signed: Option<Instant>) {
    match (stream.site.as_mut(), signed) {
        (Some(grant), Some(at)) if grant.signed == at => {
            grant.ports.insert(port);
        }
        _ => {
            stream.site = signed.map(|signed| Grant {
                ports: HashSet::from([port]),
                signed,
                conns: HashMap::new(),
            })
        }
    }
}

/// How this stream reaches the computer, and the relay's month, for the preview's line.
pub(super) fn shown(s: &State, id: u32) -> Value {
    let source = s.streams.get(&id).map_or("", |st| st.source.as_str());
    let via = match () {
        _ if source.starts_with("relay:") => "relay",
        _ if source.starts_with("direct:") => "direct",
        _ if super::route::tailnet(source) => "tailscale",
        _ => "wifi",
    };
    json!({"via": via, "usage": s.relay.usage})
}

fn switched_on(data: &std::path::Path, device: &str) -> bool {
    devices::find(data, device).is_some_and(|d| powers::on(&d, "site"))
}

/// `site_stop`, `tcp_open`, `tcp`, `tcp_ack` and `tcp_close`. Returns the reply, if one is owed.
pub(super) fn op(s: &mut State, id: u32, req: &Value) -> Option<Value> {
    let data = s.data.clone();
    let signed = super::terminal::signed_in(s, s.streams.get(&id));
    let stream = s.streams.get_mut(&id)?;
    let op = req["op"].as_str().unwrap_or("");
    if op == "site_stop" {
        stream.site = None;
        return Some(json!({"ok": true}));
    }
    let cid = req["cid"].as_u64();
    // A grant made in an earlier sign-in holds nothing.
    if stream
        .site
        .as_ref()
        .is_some_and(|g| Some(g.signed) != signed)
    {
        stream.site = None;
    }
    let Some(grant) = stream.site.as_mut() else {
        return (op == "tcp_open").then(|| json!({"ok": false, "error": fresh::NEEDS}));
    };
    match (op, cid) {
        ("tcp_open", Some(cid)) => {
            if !switched_on(&data, &stream.device) {
                stream.site = None;
                return Some(json!({"ok": false, "error": fresh::OFF}));
            }
            if grant.conns.len() >= CONNS || grant.conns.contains_key(&cid) {
                return Some(json!({"ok": false, "error": "busy"}));
            }
            // The port this connection asked for, granted; a phone from before ports named none, holding one.
            let port = match req["port"].as_u64() {
                Some(port) => u16::try_from(port).ok().filter(|p| grant.ports.contains(p)),
                None => (grant.ports.len() == 1)
                    .then(|| grant.ports.iter().copied().next())
                    .flatten(),
            };
            let Some(port) = port else {
                return Some(json!({"ok": false, "error": "That site isn't open on the phone"}));
            };
            let Some(tcp) = connect(port) else {
                return Some(json!({"ok": false, "error": "That site isn't answering"}));
            };
            let (key, flow) = (MADE.fetch_add(1, Ordering::SeqCst), Arc::default());
            let from = tcp.try_clone().ok()?;
            let mut into = tcp.try_clone().ok()?;
            let _ = tcp.set_write_timeout(Some(Duration::from_secs(5)));
            let (to, queue) = mpsc::sync_channel::<Vec<u8>>(QUEUE);
            let conn = Conn {
                key,
                tcp,
                flow: Arc::clone(&flow),
                to,
            };
            grant.conns.insert(cid, conn);
            thread::spawn(move || pump(id, cid, key, from, flow));
            // A failed write shuts the socket, so `pump` reads 0 and ends the connection.
            thread::spawn(move || {
                for bytes in queue {
                    if into.write_all(&bytes).is_err() {
                        let _ = into.shutdown(Shutdown::Both);
                        return;
                    }
                }
            });
            let mut answer = shown(s, id);
            answer["ok"] = true.into();
            Some(answer)
        }
        ("tcp", Some(cid)) => {
            let bytes = B64
                .decode(req["d"].as_str().unwrap_or(""))
                .unwrap_or_default();
            let wrote = (grant.conns.get(&cid)).map(|c| c.to.try_send(bytes).is_ok());
            if wrote == Some(false) {
                grant.conns.remove(&cid);
                let _ = link::reply(s, id, &json!({"tcp": cid, "end": true}));
            }
            None
        }
        ("tcp_ack", Some(cid)) => {
            if let Some(c) = grant.conns.get(&cid) {
                let mut flow = c.flow.0.lock().unwrap();
                flow.unacked = flow.unacked.saturating_sub(req["n"].as_u64().unwrap_or(0));
                c.flow.1.notify_all();
            }
            None
        }
        ("tcp_close", Some(cid)) => {
            grant.conns.remove(&cid);
            None
        }
        _ => Some(json!({"ok": false, "error": REFUSED})),
    }
}

/// The site's port on loopback, IPv4 first, as `servers::answers` checks it.
fn connect(port: u16) -> Option<TcpStream> {
    let v4 = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let v6 = SocketAddr::from((Ipv6Addr::LOCALHOST, port));
    [v4, v6]
        .iter()
        .find_map(|a| TcpStream::connect_timeout(a, CONNECT).ok())
}

/// What the site sends on connection `cid`, to the phone, within its window, until either side ends.
fn pump(id: u32, cid: u64, key: u64, mut tcp: TcpStream, flow: Arc<(Mutex<Flow>, Condvar)>) {
    let mut buf = vec![0; PIECE];
    loop {
        {
            let mut f = flow.0.lock().unwrap();
            while f.unacked >= WINDOW && !f.gone {
                f = flow.1.wait(f).unwrap();
            }
            if f.gone {
                return;
            }
        }
        let n = tcp.read(&mut buf).unwrap_or(0);
        let mut s = STATE.lock().unwrap();
        let signed = super::terminal::signed_in(&s, s.streams.get(&id));
        let Some(grant) = (s.streams.get_mut(&id))
            .and_then(|st| st.site.as_mut())
            .filter(|g| {
                Some(g.signed) == signed && g.conns.get(&cid).is_some_and(|c| c.key == key)
            })
        else {
            return;
        };
        let frame = match n {
            0 => {
                grant.conns.remove(&cid);
                json!({"tcp": cid, "end": true})
            }
            n => {
                flow.0.lock().unwrap().unacked += n as u64;
                let packed = miniz_oxide::deflate::compress_to_vec(&buf[..n], 6);
                match packed.len() < n {
                    true => json!({"tcp": cid, "n": n, "z": B64.encode(packed)}),
                    false => json!({"tcp": cid, "n": n, "d": B64.encode(&buf[..n])}),
                }
            }
        };
        if link::reply(&mut s, id, &frame).is_err() || n == 0 {
            return;
        }
    }
}

/// The switch went off on the computer: each of the device's streams gives up its grant, and the
/// phone hears each open connection end, so no page waits on it.
pub(super) fn off(s: &mut State, device: &str) {
    super::screen::off(s, device);
    let ended: Vec<(u32, u64)> = (s.streams.iter_mut())
        .filter(|(_, st)| st.device == device)
        .filter_map(|(id, st)| Some((*id, st.site.take()?)))
        .flat_map(|(id, grant)| grant.conns.into_keys().map(move |cid| (id, cid)))
        .collect();
    for (id, cid) in ended {
        let _ = link::reply(s, id, &json!({"tcp": cid, "end": true}));
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn port_of() {
        assert_eq!(super::port_of("localhost:5173"), Some(5173));
        assert_eq!(super::port_of("[::1]:3000"), Some(3000));
        assert_eq!(super::port_of("localhost"), Some(80));
        assert_eq!(super::port_of("[::1]"), Some(80));
    }
}
