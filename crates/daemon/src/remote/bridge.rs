//! A signed-in phone's way to the daemon's own op table. Each stream that passed `hello` gets a
//! socket pair: one end is served by `ops::serve` as `Caller::Remote`, the other is written only
//! with [`allow::Checked`] requests and pumped back to the phone through Noise. Both guards are
//! types: [`Device`], the only way to get a `Caller::Remote`, is built only here, and the writer
//! takes only what the allowlist built. So no request reaches the op table as the phone's without
//! the table [beat-competitors D51, the Delegator's condition on M3a].

use super::allow::{self, Checked};
use super::fresh;
use super::{HOST, STATE, link, lock};
use brigadier_frames::wire;
use serde_json::Value;
use std::io::{self, Write};
use std::net::Shutdown;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

/// Bridges made since the daemon started: each one's connection number and its stream's mark.
static MADE: AtomicU64 = AtomicU64::new(0);

/// The device a `Caller::Remote` serves. Its field is private, so only this file makes one.
pub(crate) struct Device {
    id: String,
}

impl Device {
    pub(crate) fn id(&self) -> String {
        self.id.clone()
    }
}

pub(super) struct Bridge {
    to: mpsc::SyncSender<(Checked, Option<String>)>,
    stop: wire::Stream,
    pub(super) n: u64,
}

impl Drop for Bridge {
    /// Ends both threads: `ops::serve` reads the end of its stream, the pump its last frame.
    fn drop(&mut self) {
        let _ = self.stop.shutdown(Shutdown::Both);
    }
}

impl Bridge {
    /// `key`: the bridge's own id to send it under, as a terminal's watch takes.
    pub(super) fn send(&mut self, req: Checked, key: Option<String>) -> io::Result<()> {
        self.to
            .try_send((req, key))
            .map_err(|_| io::Error::other("phone bridge stalled"))
    }
}

/// The bridge's own id for a request whose answer it redacts (or, Settings and accounts', checks again): a string, which no phone's id is
/// (`allow` takes only numbers), so no other answer can take its mark.
fn marked(req: &Value) -> Option<String> {
    let op = match req["op"].as_str()? {
        op @ ("mention" | "paths") => op,
        "run" => super::settings::marks(req)?,
        _ => return None,
    };
    Some(format!("{op} {}", req["id"]))
}

/// Bridge `n`'s connection number: above the socket's own, which count up from 0.
pub(super) fn conn_id(n: u64) -> u64 {
    1 << 63 | n
}

/// The bridge for stream `id`, signed in as `device`.
pub(super) fn open(id: u32, device: &str) -> io::Result<Bridge> {
    let host = HOST.get().ok_or_else(|| io::Error::other("no host"))?;
    let (mut ours, theirs) = wire::pair()?;
    ours.set_write_timeout(Some(Duration::from_secs(5)))?;
    ours.write_all(&wire::DAEMON_PROTOCOL.to_be_bytes())?;
    let n = MADE.fetch_add(1, Ordering::SeqCst) + 1;
    let device = Device { id: device.into() };
    let conn = conn_id(n);
    thread::spawn(move || (host.serve)(theirs, conn, device));
    let from = ours.try_clone()?;
    thread::spawn(move || pump(from, id, n));
    let stop = ours.try_clone()?;
    let (to, requests) = mpsc::sync_channel::<(Checked, Option<String>)>(128);
    thread::spawn(move || {
        for (checked, key) in requests {
            let mut req = checked.value().clone();
            if let Some(key) = marked(&req).or(key) {
                req["id"] = key.into();
            }
            if wire::write_frame(&mut ours, &req.to_string()).is_err() {
                let _ = ours.shutdown(Shutdown::Both);
                break;
            }
        }
    });
    Ok(Bridge { to, stop, n })
}

/// The op table's frames to the phone, until either side ends. Its greeting is the daemon's own
/// and stays here: the phone had `hello`.
fn pump(mut from: wire::Stream, id: u32, n: u64) {
    let _ = wire::read_frame(&mut from);
    while let Ok(text) = wire::read_frame(&mut from) {
        let Ok(mut frame) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let mut s = lock(&STATE);
        let data = s.data.clone();
        let signed = super::terminal::signed_in(&s, s.streams.get(&id));
        let Some(stream) = s.streams.get_mut(&id).filter(|st| st.bridge_n() == Some(n)) else {
            return;
        };
        if !super::terminal::pass(stream, &mut frame, signed) {
            continue;
        }
        if let Some(key) = frame["re"].as_str().map(String::from) {
            // Only the bridge's own ids are strings: one it isn't awaiting goes nowhere.
            if !stream.mentions.remove(&key) {
                continue;
            }
            frame["re"] = (key.split_once(' '))
                .and_then(|(_, id)| id.parse::<u64>().ok())
                .into();
            if let Some(signs) = (key.split_once(' ')).and_then(|(k, _)| super::settings::kind(k)) {
                super::settings::passed(&data, stream, &mut frame, signs);
            } else {
                no_paths(&data, &mut frame);
                super::lookup::found(&mut frame);
            }
        }
        let (done, sent) = mpsc::channel();
        if link::forward(&s, id, frame, Some(done)).is_err() {
            break;
        }
        drop(s);
        if sent.recv().is_err() {
            break;
        }
    }
    let mut s = lock(&STATE);
    if s.streams
        .get(&id)
        .is_some_and(|st| st.bridge_n() == Some(n))
    {
        link::close(&mut s, id);
    }
}

/// An `@` menu reply with only the file and folder results inside the session's checkout, as
/// git lists it: never a Mac path (§4.1, power (e)), nor a note that is a link to one (D118).
fn no_paths(data: &std::path::Path, frame: &mut Value) {
    match frame {
        Value::Array(items) => {
            items.retain(|i| {
                let path = |k: &str| i[k].as_str().filter(|p| super::rows::inside(p).is_ok());
                !matches!(i["type"].as_str(), Some("file" | "folder"))
                    || path("id").is_some() && path("id") == path("label")
            });
            items.retain(|i| {
                i["type"] != "note"
                    || brigadier_core::message::notes::unlinked(
                        data,
                        i["id"].as_str().unwrap_or(""),
                    )
            });
            items.iter_mut().for_each(|i| no_paths(data, i));
        }
        Value::Object(map) => map.values_mut().for_each(|v| no_paths(data, v)),
        _ => {}
    }
}

/// Proposed: the `@` menu and `paths` answers a stream may await at once.
const MARKS: usize = 8;

/// A phone's request after `hello`: through the table and on, or refused here.
/// A stream may take up to 60 MiB of attachment pieces per minute on any route.
const PIECES: u64 = 60 << 20;

pub(super) fn request(
    s: &mut super::State,
    id: u32,
    device: &str,
    req: &Value,
) -> Result<(), String> {
    let host = HOST.get().ok_or("no host")?;
    let data = s.data.clone();
    if req["op"] == "challenge" {
        let stream = s.streams.get_mut(&id).ok_or("gone")?;
        let mut answer = fresh::challenge(stream, req);
        answer["re"] = req["id"].clone();
        return link::reply(s, id, &answer).map_err(|e| e.to_string());
    }
    let signed = super::terminal::signed_in(s, s.streams.get(&id));
    if req["op"] == "push" {
        let answer = super::push::register(&data, device, req);
        return link::reply(s, id, &answer).map_err(|e| e.to_string());
    }
    if req["op"] == "activity" {
        let answer = super::activity::register(s, device, req);
        return link::reply(s, id, &answer).map_err(|e| e.to_string());
    }
    if req["op"] == "attachment" {
        let stream = s.streams.get_mut(&id).ok_or("gone")?;
        let piece = super::files::piece_size(id & super::gateway::TOP != 0);
        stream
            .pieces
            .retain(|at| at.elapsed() < std::time::Duration::from_secs(60));
        if stream.pieces.len() >= (PIECES / piece) as usize {
            let busy = serde_json::json!({"re": req["id"], "ok": false, "error": "busy"});
            return link::reply(s, id, &busy).map_err(|e| e.to_string());
        }
        stream.pieces.push(std::time::Instant::now());
        let bridge_n = stream.bridge_n();
        let term = super::terminal::granted(stream, signed);
        let (device, req) = (device.to_string(), req.clone());
        // Run attachment disk I/O off `STATE.lock()` so other streams never stall.
        thread::spawn(move || {
            let cx = allow::Ctx {
                device: &device,
                host,
                data: &data,
                resolved: Default::default(),
                term,
            };
            let mut answer = super::files::attachment(&cx, &req, piece);
            // Each file once in the device's Activity, at its first piece.
            if answer["ok"] == true && req["offset"].as_u64().unwrap_or(0) == 0 {
                let names = [
                    req["owner"].as_str().unwrap_or(""),
                    req["attachment"].as_str().unwrap_or(""),
                ];
                super::powers::log(&data, &device, "attachment", &names.map(String::from));
            }
            answer["re"] = req["id"].as_u64().into();
            let mut s = lock(&STATE);
            if s.streams
                .get(&id)
                .is_some_and(|st| st.bridge_n() == bridge_n)
            {
                let _ = link::reply(&mut s, id, &answer);
            }
        });
        return Ok(());
    }
    let op = req["op"].as_str().unwrap_or("");
    if op == "direct" {
        let Some(mut answer) = super::direct::ask(s, id, device, req) else {
            return Ok(());
        };
        answer["re"] = req["id"].clone();
        return link::reply(s, id, &answer).map_err(|e| e.to_string());
    }
    if matches!(
        op,
        "site_stop" | "tcp_open" | "tcp" | "tcp_ack" | "tcp_close"
    ) {
        let Some(mut answer) = super::site::op(s, id, req) else {
            return Ok(());
        };
        answer["re"] = req["id"].as_u64().into();
        return link::reply(s, id, &answer).map_err(|e| e.to_string());
    }
    // A site preview's grant [D16]: answered here, never sent on (the CLI's own `preview` is another).
    if op == "run" && req["args"][0] == "site" {
        let cx = allow::Ctx {
            device,
            host,
            data: &data,
            resolved: Default::default(),
            term: (s.streams.get(&id)).and_then(|st| super::terminal::granted(st, signed)),
        };
        let args: Vec<String> = (req["args"].as_array().into_iter().flatten())
            .map(|a| a.as_str().map(String::from).ok_or(allow::REFUSED))
            .collect::<Result<_, _>>()
            .unwrap_or_default();
        // "Open on the computer", answered here too.
        let answer = match args.get(2).map(String::as_str) {
            Some("open") => match (super::site::open(&cx, &args), signed) {
                (Ok(argv), Some(signed)) => {
                    drop(cx);
                    let (device, re) = (device.to_string(), req["id"].clone());
                    let at = super::site::Behind {
                        data,
                        device,
                        id,
                        signed,
                        re,
                    };
                    super::site::open_behind(at, args, argv);
                    return Ok(());
                }
                (Ok(_), None) => Err(super::fresh::NEEDS),
                (Err(why), _) => Err(why),
            },
            _ => match super::site::port(&cx, &args) {
                Ok(port) => {
                    super::powers::log(&data, device, "site", &args);
                    let stream = s.streams.get_mut(&id).ok_or("gone")?;
                    super::site::grant(stream, port, signed);
                    let mut shown = super::site::shown(s, id);
                    shown["ok"] = true.into();
                    Ok(shown)
                }
                Err(why) => Err(why),
            },
        };
        let mut answer =
            answer.unwrap_or_else(|why| serde_json::json!({"ok": false, "error": why}));
        answer["re"] = req["id"].as_u64().into();
        return link::reply(s, id, &answer).map_err(|e| e.to_string());
    }
    if req["op"] == "frame_ack" {
        return super::screen::ack(s, id, req);
    }
    if req["op"] == "browse" {
        let stream = s.streams.get(&id).ok_or("gone")?;
        let bridge_n = stream.bridge_n();
        let term = super::terminal::granted(stream, signed);
        let (device, req) = (device.to_string(), req.clone());
        // Run directory listing off `STATE.lock()` so slow disks never block other streams.
        thread::spawn(move || {
            let cx = allow::Ctx {
                device: &device,
                host,
                data: &data,
                resolved: Default::default(),
                term,
            };
            let mut answer = super::paths::browse(&cx, &req);
            answer["re"] = req["id"].as_u64().into();
            let mut s = lock(&STATE);
            if s.streams
                .get(&id)
                .is_some_and(|st| st.bridge_n() == bridge_n)
            {
                let _ = link::reply(&mut s, id, &answer);
            }
        });
        return Ok(());
    }
    // `attach <owner> view <path>` runs `git::files_of` (`git rev-parse`); run its check off-lock.
    if op == "run" && req["args"][0] == "attach" && req["args"][2] == "view" {
        let stream = s.streams.get(&id).ok_or("gone")?;
        let bridge_n = stream.bridge_n();
        let term = super::terminal::granted(stream, signed);
        let (device, req) = (device.to_string(), req.clone());
        thread::spawn(move || {
            let cx = allow::Ctx {
                device: &device,
                host,
                data: &data,
                resolved: Default::default(),
                term,
            };
            let checked = allow::check(&cx, &req);
            let resolved = cx.resolved.take();
            let mut s = lock(&STATE);
            if s.streams
                .get(&id)
                .is_some_and(|st| st.bridge_n() == bridge_n)
            {
                let _ = deliver_checked(&mut s, id, &data, &req, checked, resolved);
            }
        });
        return Ok(());
    }
    let cx = allow::Ctx {
        device,
        host,
        data: &data,
        resolved: Default::default(),
        term: (s.streams.get(&id)).and_then(|st| super::terminal::granted(st, signed)),
    };
    let checked = allow::check(&cx, req);
    let resolved = cx.resolved.take();
    deliver_checked(s, id, &data, req, checked, resolved)
}

fn deliver_checked(
    s: &mut super::State,
    id: u32,
    data: &std::path::Path,
    req: &Value,
    checked: Result<Checked, allow::Fail>,
    resolved: Option<String>,
) -> Result<(), String> {
    let checked = match checked {
        Ok(checked) => checked,
        Err(why) => {
            let mut refused = serde_json::json!({"re": req["id"], "ok": false, "error": why});
            if why == super::paths::NOT_CANONICAL {
                refused["path"] = resolved.into();
            }
            return link::reply(s, id, &refused).map_err(|e| e.to_string());
        }
    };
    if checked.value()["op"] == "paths" {
        // Nothing left to ask, its paths none or all dropped: answered here, unasked.
        if checked.value()["paths"]
            .as_array()
            .is_some_and(Vec::is_empty)
        {
            let none = serde_json::json!({"re": req["id"], "ok": true, "found": {}});
            return link::reply(s, id, &none).map_err(|e| e.to_string());
        }
    }
    let signed = super::terminal::signed_in(s, s.streams.get(&id));
    let stream = s.streams.get_mut(&id).ok_or("gone")?;
    // An `@` menu or `paths` answer awaited under this same id would take its redaction marker;
    // past `MARKS` awaited, the stream asks no more till one is answered.
    if let Some(key) = marked(checked.value())
        && (stream.mentions.len() >= MARKS || !stream.mentions.insert(key))
    {
        let refused = serde_json::json!({"re": req["id"], "ok": false, "error": allow::REFUSED});
        return link::reply(s, id, &refused).map_err(|e| e.to_string());
    }
    // Checked against its fresh signature, if it needs one; nothing reaches the agent otherwise.
    if let Some(need) = checked.need()
        && let Err(why) = fresh::verify(data, stream, need, &req["act"])
    {
        let refused = serde_json::json!({"re": req["id"], "ok": false, "error": why});
        return link::reply(s, id, &refused).map_err(|e| e.to_string());
    }
    if super::screen::ours_req(checked.value()) {
        return super::screen::request(s, id, checked.value());
    }
    let (key, stop) = super::terminal::mark(stream, checked.value(), &req["id"], signed);
    let bridge = stream.bridge.as_mut().ok_or("no bridge")?;
    if let Some(stop) = stop {
        bridge.send(stop, None).map_err(|e| e.to_string())?;
    }
    bridge.send(checked, key).map_err(|e| e.to_string())?;
    // A probe and a heartbeat both say hello. Only the route the phone chose subscribes.
    if req["op"] == "subscribe" {
        let n = bridge.n;
        let device = &s.streams[&id].device;
        let stale: Vec<_> = s
            .streams
            .iter()
            .filter(|(_, st)| st.device == *device && st.bridge_n().is_some_and(|other| other < n))
            .map(|(&id, _)| id)
            .collect();
        for id in stale {
            link::close(s, id);
        }
    }
    Ok(())
}
