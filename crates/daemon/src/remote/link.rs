//! Each stream the gateway carries, as remote design §4 runs it. Message 1 of
//! `Noise_IKpsk2_25519_ChaChaPoly_SHA256` names its mode: `qr` mixes in the open offer's secret,
//! `code` its typed code, `device` the psk its pairing left. Message 1 proves nothing and is answered and kept 10 s; the
//! first transport message, the first under keys with the psk, proves it, and then the device key's
//! signature over the handshake hash (`Sig_U("brigadier/hello/v1" ‖ h)`) pairs a phone (the
//! Mac's Allow follows) or signs one in. After that every message is a JSON frame (4-byte length,
//! split across transport messages), `hello {proto}` first; then each request goes through the
//! allowlist to the op table (`bridge`).

use super::bridge::{self, Bridge};
use super::devices::{self, Session};
use super::pair;
use super::{State, gateway, lock};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use p256::ecdsa::signature::Verifier;
use p256::ecdsa::{Signature, VerifyingKey};
use serde_json::{Value, json};
use snow::TransportState;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock, Mutex, mpsc};
use std::time::{Duration, Instant};

pub(super) const PATTERN: &str = "Noise_IKpsk2_25519_ChaChaPoly_SHA256";
const PROLOGUE: &[u8] = b"brigadier/remote/v1";
/// The phone protocol versions this Mac speaks (design §4.5); `app/shared/proto.ts` from S0 on.
const PROTO: (u64, u64) = (1, 1);
/// How long a message 1's handshake waits for the psk's proof, then for the device key's signature.
const PROVE: Duration = Duration::from_secs(10);
const SIGN: Duration = Duration::from_secs(60);
/// Per source address: handshakes not yet proven at once, and new streams a minute.
const UNPROVEN: usize = 2;
const PER_MINUTE: usize = 10;
/// A device sign-in from a phone this Mac doesn't know (removed, or never paired): no Noise message 2 is this short.
const REMOVED: &[u8] = br#"{"removed":1}"#;
/// A tick this long after the last means this daemon was stopped (SIGSTOP, a hang) while the gateway, a
/// process of its own, went on taking dials; they all come in at once when it goes on, and for `THAW` after.
const FROZEN: Duration = Duration::from_secs(10);
const THAW: Duration = Duration::from_secs(5);
/// Proposed: the largest frame a phone may send (an attachment's base64, from M4).
const MAX_IN: usize = 16 << 20;
/// Receipts only cover this daemon's lifetime.
pub(super) fn epoch() -> &'static str {
    static ID: LazyLock<String> = LazyLock::new(|| {
        let mut bytes = [0; 16];
        getrandom::fill(&mut bytes).expect("daemon id");
        devices::hex(&bytes)
    });
    &ID
}

#[derive(PartialEq)]
pub(super) enum Step {
    New,
    Proving,
    Signing,
    /// Waiting for the Mac's Allow.
    Pairing,
    Device {
        hello: bool,
    },
}

pub(super) struct Stream {
    pub(super) source: String,
    pub(super) step: Step,
    since: Instant,
    t: Option<Arc<Mutex<TransportState>>>,
    deflate: bool,
    pub(super) h: Vec<u8>,
    pub(super) rs: Vec<u8>,
    /// Message 1's payload: its mode, and when pairing the phone's name, model, OS and `u`.
    pub(super) info: Value,
    /// The device signed in, or the offer this pairing used.
    pub(super) device: String,
    offer: u64,
    buf: Vec<u8>,
    /// The way to the op table once `hello` fits, and the `@` menu and `paths` asks it answers.
    pub(super) bridge: Option<Bridge>,
    pub(super) mentions: HashSet<String>,
    /// The sign-ins this stream started, signed, whose code and page its reads may show, each by
    /// its run's id and when that run was made (`settings`).
    pub(super) codes: HashMap<String, u64>,
    /// Challenges issued on this stream, not yet used.
    pub(super) nonces: Vec<super::fresh::Nonce>,
    /// When its last `attachment` pieces were served, for their limit.
    pub(super) pieces: Vec<Instant>,
    /// The terminal it may type into, power (a) (`terminal`).
    pub(super) term: Option<super::terminal::Grant>,
    /// The session's site it may reach, and its connections there (`site`).
    pub(super) site: Option<super::site::Grant>,
    pub(super) screen: Option<super::screen::Grant>,
}

impl Stream {
    pub(super) fn bridge_n(&self) -> Option<u64> {
        self.bridge.as_ref().map(|b| b.n)
    }
}

/// A frame from the gateway.
pub(super) fn frame(s: &mut State, id: u32, kind: u8, bytes: &[u8]) {
    match kind {
        gateway::CONTROL if id == 0 => super::relay::from_relay(s, bytes),
        gateway::PUSH if id == 0 => super::push::answer(s, bytes),
        gateway::DIRECT if id == 0 => super::direct::answer(s, bytes),
        gateway::OPEN => open(s, id, &String::from_utf8_lossy(bytes)),
        gateway::DATA => {
            if let Err(why) = data(s, id, bytes) {
                eprintln!("brigadierd: phone stream {id}: {why}");
                close(s, id);
            }
        }
        _ => forget(s, id),
    }
}

fn open(s: &mut State, id: u32, peer: &str) {
    // A direct stream is `direct:<ip> <ticket>`: the one device its ticket was opened for, or none.
    let (peer, ticket) = peer.split_once(' ').unwrap_or((peer, ""));
    let bound = match peer.starts_with("direct:") {
        true => match super::direct::bound(s, ticket) {
            Some(device) => device,
            None => {
                gateway::send(s, id, gateway::CLOSE, &[]);
                return;
            }
        },
        false => String::new(),
    };
    // A relay or direct stream's source is the phone's own address there, never one slot for all of them.
    let source = match peer.starts_with("relay:") || peer.starts_with("direct:") {
        true => peer,
        false => peer.rsplit_once(':').map_or(peer, |(ip, _)| ip),
    };
    let source = source.to_string();
    // A tailnet phone only while Tailscale is on [beat-competitors D128, D11].
    if super::route::tailnet(&source) && !super::relay::tailscale_on(&s.data) {
        gateway::send(s, id, gateway::CLOSE, &[]);
        return;
    }
    let opens = s.opens.entry(source.clone()).or_default();
    opens.retain(|at| at.elapsed() < Duration::from_secs(60));
    let unproven = (s.streams.values())
        .filter(|st| st.source == source && matches!(st.step, Step::New | Step::Proving))
        .count();
    // The dials held while it was stopped were spread over that time: counted now, a phone's retries would
    // fill the minute and its next sign-in be refused, which the phone can only read as being forgotten.
    let held = s.ticked.is_some_and(|t| t.elapsed() > FROZEN)
        || s.thawed.is_some_and(|t| t.elapsed() < THAW);
    if (opens.len() >= PER_MINUTE && !held) || unproven >= UNPROVEN {
        gateway::send(s, id, gateway::CLOSE, &[]);
        return;
    }
    let since = Instant::now();
    if !held {
        opens.push(since);
    }
    let stream = Stream {
        source,
        step: Step::New,
        since,
        t: None,
        deflate: false,
        h: vec![],
        rs: vec![],
        info: Value::Null,
        device: bound,
        offer: 0,
        buf: vec![],
        bridge: None,
        mentions: HashSet::new(),
        codes: HashMap::new(),
        nonces: vec![],
        pieces: vec![],
        term: None,
        site: None,
        screen: None,
    };
    s.streams.insert(id, stream);
}

type Fail = Box<dyn std::error::Error>;

fn data(s: &mut State, id: u32, bytes: &[u8]) -> Result<(), Fail> {
    let Some(stream) = s.streams.get_mut(&id) else {
        return Ok(());
    };
    if stream.step == Step::New {
        return first(s, id, bytes);
    }
    let t = stream.t.as_mut().ok_or("no channel")?;
    let mut plain = vec![0; bytes.len()];
    let n = lock(t).read_message(bytes, &mut plain)?;
    stream.buf.extend_from_slice(&plain[..n]);
    if stream.step == Step::Proving {
        // Once the PSK is proven this was a real phone. Only unproven opens spend the minute's budget.
        if let Some(opens) = s.opens.get_mut(&stream.source)
            && let Some(at) = opens.iter().position(|at| *at == stream.since)
        {
            opens.swap_remove(at);
        }
        (stream.step, stream.since) = (Step::Signing, Instant::now());
    }
    let mut frames = vec![];
    while stream.buf.len() >= 4 {
        let len = u32::from_be_bytes(stream.buf[..4].try_into()?) as usize;
        if len > MAX_IN {
            return Err("frame too large".into());
        }
        if stream.buf.len() < 4 + len {
            break;
        }
        frames.push(serde_json::from_slice::<Value>(&stream.buf[4..4 + len])?);
        stream.buf.drain(..4 + len);
    }
    for frame in frames {
        if s.streams.contains_key(&id) {
            request(s, id, &frame)?;
        }
    }
    Ok(())
}

/// Message 1: answered with message 2 under the psk its mode names, or the stream is closed.
fn first(s: &mut State, id: u32, bytes: &[u8]) -> Result<(), Fail> {
    let mut hs = snow::Builder::new(PATTERN.parse()?)
        .local_private_key(&s.key)?
        .prologue(PROLOGUE)?
        .build_responder()?;
    let mut payload = vec![0; bytes.len()];
    let n = hs.read_message(bytes, &mut payload)?;
    let info: Value = serde_json::from_slice(&payload[..n])?;
    let rs = hs.get_remote_static().ok_or("no static key")?.to_vec();
    let (psk, device, offer) = match info["mode"].as_str() {
        Some(kind @ ("qr" | "code")) => {
            let offer = s
                .offer
                .as_ref()
                .filter(|o| o.live())
                .ok_or("no open offer")?;
            key_of(&info)?;
            let secret = if kind == "qr" {
                &offer.secret[..]
            } else {
                offer.code.as_bytes()
            };
            (pair::psk(secret, kind), String::new(), offer.n)
        }
        Some("device") => {
            let device = devices::id_of(&rs);
            // A list it can't read is no "removed": only one read that lacks this phone.
            let known = devices::list(&s.data)?
                .into_iter()
                .find(|d| d["id"] == device);
            let Some(known) = known else {
                // Said in plain before the close, so the phone tells it from every other refusal [phone-polish D184].
                gateway::send(s, id, gateway::DATA, REMOVED);
                return Err("not a device of this Mac".into());
            };
            (B64.decode(known["psk"].as_str().unwrap_or(""))?, device, 0)
        }
        _ => return Err("unknown mode".into()),
    };
    // A direct stream signs in only the device its ticket names: no pairing over it.
    let want = s.streams.get(&id).map_or("", |st| st.device.as_str());
    if !want.is_empty() && want != device {
        return Err("not the device this ticket was for".into());
    }
    hs.set_psk(2, &psk)?;
    let mut out = vec![0; 256];
    let n = hs.write_message(br#"{"v":1}"#, &mut out)?;
    let h = hs.get_handshake_hash().to_vec();
    let t = hs.into_transport_mode()?;
    gateway::send(s, id, gateway::DATA, &out[..n]);
    let stream = s.streams.get_mut(&id).ok_or("gone")?;
    (stream.step, stream.t) = (Step::Proving, Some(Arc::new(Mutex::new(t))));
    (stream.h, stream.rs, stream.info) = (h, rs, info);
    (stream.device, stream.offer) = (device, offer);
    Ok(())
}

pub(super) fn key_of(info: &Value) -> Result<VerifyingKey, Fail> {
    Ok(VerifyingKey::from_sec1_bytes(
        &B64.decode(info["u"].as_str().ok_or("no u")?)?,
    )?)
}

fn signed(u: &VerifyingKey, h: &[u8], sig: &Value) -> bool {
    let msg = [b"brigadier/hello/v1".as_slice(), h].concat();
    (B64.decode(sig.as_str().unwrap_or("")).ok())
        .and_then(|raw| Signature::from_slice(&raw).ok())
        .is_some_and(|sig| u.verify(&msg, &sig).is_ok())
}

fn request(s: &mut State, id: u32, req: &Value) -> Result<(), Fail> {
    let stream = s.streams.get_mut(&id).ok_or("gone")?;
    match stream.step {
        Step::Signing if stream.info["mode"] != "device" => {
            if !signed(&key_of(&stream.info)?, &stream.h, &req["sig"]) {
                return Err("bad signature".into());
            }
            let offer = stream.offer;
            pair::completed(s, id, offer);
        }
        Step::Signing => {
            let device = stream.device.clone();
            let known = devices::find(&s.data, &device).ok_or("revoked")?;
            let live = s.sessions.get(&device).is_some_and(Session::live);
            let fresh = signed(&key_of(&known)?, &stream.h, &req["sig"]);
            // A phone that has moved to a new U resumes only once this Mac holds it.
            let same = req["u"].is_null() || req["u"] == known["u"];
            if !fresh && !(req["resume"] == true && live && same) {
                return reply(
                    s,
                    id,
                    &json!({"signed": false, "error": super::fresh::NEEDS}),
                );
            }
            // Signed by the U this Mac holds, the phone hands over its new one: from before Face ID only at pairing [phone-polish D20].
            if fresh && !same {
                key_of(req)?;
                devices::list(&s.data).and_then(|mut all| {
                    for d in all.iter_mut().filter(|d| d["id"] == device) {
                        d["u"] = req["u"].clone();
                    }
                    devices::save(&s.data, &all)
                })?;
            }
            if fresh || !live {
                let now = Instant::now();
                let session = Session {
                    since: now,
                    last: now,
                };
                s.sessions.insert(device.clone(), session);
            }
            signed_in(s, id, &device);
        }
        Step::Device { hello } => {
            let device = stream.device.clone();
            let re = req["id"].clone();
            let Some(session) = s.sessions.get_mut(&device).filter(|x| x.live()) else {
                reply(
                    s,
                    id,
                    &json!({"re": re, "ok": false, "error": super::fresh::NEEDS}),
                )?;
                return Err("session over".into());
            };
            session.last = Instant::now();
            let answer = match req["op"].as_str() {
                Some("hello") if hello && req["ping"] == true => json!({"ok": true}),
                Some("hello") => {
                    let route = super::route::now(s);
                    super::route::kept(s, &device, &route);
                    let proto = req["proto"].as_u64().unwrap_or(0);
                    let fits = (PROTO.0..=PROTO.1).contains(&proto);
                    if let Some(st) = s.streams.get_mut(&id) {
                        st.step = Step::Device { hello: fits };
                        if fits && st.bridge.is_none() {
                            st.deflate = id & gateway::TOP != 0 && req["deflate"] == true;
                            st.bridge = Some(bridge::open(id, &device)?);
                        }
                    }
                    json!({"ok": fits, "error": (!fits).then_some("proto"), "proto_min": PROTO.0,
                        "proto_max": PROTO.1, "build": brigadier_frames::wire::build(), "name": s.live.as_ref().map(|l| &l.1),
                        "relay": super::relay::hello(s), "route": route,
                        // The phone's words name the computer by it; none (an older daemon) is macOS.
                        "os": std::env::consts::OS,
                        // It says REMOVED, so any other refusal is one to retry [phone-polish D184].
                        "removed": 1, "deflate": s.streams[&id].deflate,
                        "receipts": epoch(), "fastChats": true, "answerFiles": true, "pieces": true})
                }
                _ if !hello => json!({"ok": false, "error": "proto"}),
                _ => return Ok(bridge::request(s, id, &device, req)?),
            };
            let mut answer = answer;
            answer["re"] = re;
            reply(s, id, &answer)?;
        }
        // Waiting for Allow: the phone has nothing to say yet.
        _ => {}
    }
    Ok(())
}

/// A stream now carrying `device`'s signed-in session.
pub(super) fn signed_in(s: &mut State, id: u32, device: &str) {
    if let Some(stream) = s.streams.get_mut(&id) {
        (stream.step, stream.device) = (Step::Device { hello: false }, device.into());
    }
    pair::seen(s, device);
    let name = s.live.as_ref().map(|l| l.1.clone());
    // The key it holds for this phone, so a phone that moved to a new one sees it was taken.
    let u = devices::find(&s.data, device).map(|d| d["u"].clone());
    let _ = reply(
        s,
        id,
        &json!({"signed": true, "device": device, "name": name, "u": u}),
    );
}

/// The bridge hands over ownership of large frames and waits for the writer only after unlocking.
pub(super) fn forward(
    s: &State,
    id: u32,
    frame: Value,
    done: Option<mpsc::Sender<()>>,
) -> Result<(), Fail> {
    let st = s.streams.get(&id).ok_or("gone")?;
    let t = st.t.clone().ok_or("no channel")?;
    let out = s.out.as_ref().ok_or("gateway gone")?;
    let pack = st.deflate
        && (frame["rows"].is_array()
            || frame["items"].is_array()
            || frame["session"].is_object()
            || frame["thread"].is_string()
            || frame["cursor"].is_string()
            || frame["output"].is_string());
    if !out.reply(id, t, frame, pack, done) {
        return Err("gateway gone".into());
    }
    Ok(())
}

pub(super) fn reply(s: &mut State, id: u32, frame: &Value) -> Result<(), Fail> {
    forward(s, id, frame.clone(), None)
}

/// Ends a stream from this side.
pub(super) fn close(s: &mut State, id: u32) {
    gateway::send(s, id, gateway::CLOSE, &[]);
    forget(s, id);
}

/// A stream gone: a pairing waiting on it ends with it.
fn forget(s: &mut State, id: u32) {
    if s.streams.remove(&id).is_some() && s.pending.as_ref().is_some_and(|p| p.stream == id) {
        (s.pending, s.offer) = (None, None);
    }
}

/// What has waited too long ends: handshakes, a pairing's Allow, offers and device sessions.
pub(super) fn tick(s: &mut State) {
    let now = Instant::now();
    if s.ticked.is_some_and(|t| now - t > FROZEN) {
        s.thawed = Some(now);
    }
    s.ticked = Some(now);
    s.sessions.retain(|_, session| session.live());
    s.opens.retain(|_, opens| {
        opens.retain(|at| at.elapsed() < Duration::from_secs(60));
        !opens.is_empty()
    });
    let over: Vec<u32> = (s.streams.iter())
        .filter(|(_, st)| match &st.step {
            Step::New | Step::Proving => st.since.elapsed() > PROVE,
            Step::Signing => st.since.elapsed() > SIGN,
            Step::Device { .. } => !s.sessions.contains_key(&st.device),
            Step::Pairing => false,
        })
        .map(|(id, _)| *id)
        .collect();
    for id in over {
        close(s, id);
    }
    pair::tick(s);
}
