//! Direct (D71): a signed-in phone asks (`direct {cands}`) over the stream it has; the gateway
//! opens a one-time ticket, learns this computer's public addresses and punches toward the phone's
//! (remote-gateway/src/direct.rs), and the answer goes back on that stream: `{ticket, pin, cands}`.
//! The phone dials QUIC with them; the stream that arrives with the ticket is the asking device's
//! only (`bound`), and runs Noise and the device signature as any other. Only while Brigadier relay
//! is on [D82]: it introduces, and it is the fallback.

use super::{State, gateway, link, relay};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

/// A ticket's life, as the gateway keeps it.
const TICKET: Duration = Duration::from_secs(30);
/// Introductions waiting or open at once, all phones together.
const AT_ONCE: usize = 8;

pub(super) struct Ticket {
    device: String,
    stream: u32,
    re: Value,
    at: Instant,
}

/// The phone's ask: a refusal now, or none and the answer once the gateway has gathered.
pub(super) fn ask(s: &mut State, id: u32, device: &str, req: &Value) -> Option<Value> {
    s.direct.retain(|_, t| t.at.elapsed() < TICKET);
    if !relay::relay_on(&s.data) {
        return Some(json!({"ok": false, "error": "off"}));
    }
    let mine = s.direct.values().filter(|t| t.device == device).count();
    if s.direct.len() >= AT_ONCE || mine >= 2 {
        return Some(json!({"ok": false, "error": "busy"}));
    }
    let cands = (req["cands"].as_array().into_iter().flatten())
        .filter_map(|c| c.as_str()?.parse::<std::net::SocketAddr>().ok())
        .take(4)
        .map(|c| c.to_string());
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).ok()?;
    let ticket: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let words: Vec<String> = std::iter::once(ticket.clone()).chain(cands).collect();
    gateway::send(s, 0, gateway::DIRECT, words.join(" ").as_bytes());
    let t = Ticket {
        device: device.into(),
        stream: id,
        re: req["id"].clone(),
        at: Instant::now(),
    };
    s.direct.insert(ticket, t);
    None
}

/// The gateway's answer `{ticket, pin, cands}`, sent on to the stream that asked.
pub(super) fn answer(s: &mut State, bytes: &[u8]) {
    let Ok(mut a) = serde_json::from_slice::<Value>(bytes) else {
        return;
    };
    let Some(ticket) = a["ticket"].as_str().map(String::from) else {
        return;
    };
    let Some(t) = s.direct.get(&ticket) else {
        return;
    };
    let (id, re) = (t.stream, t.re.clone());
    let ok = a["cands"].as_array().is_some_and(|c| !c.is_empty());
    a["ok"] = ok.into();
    if !ok {
        s.direct.remove(&ticket);
        a["error"] = "unreachable".into();
    }
    a["re"] = re;
    let _ = link::reply(s, id, &a);
}

/// A direct stream's ticket, used up: the device it was opened for, or none.
pub(super) fn bound(s: &mut State, ticket: &str) -> Option<String> {
    let t = s.direct.remove(ticket)?;
    (t.at.elapsed() < TICKET).then_some(t.device)
}
