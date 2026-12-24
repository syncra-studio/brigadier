//! The session's terminal tabs from the phone, power (a) (remote design §4.1 "Terminal tab", §4.7;
//! D57) [beat-competitors D51], every paired phone's [D55]. Typing into one is the power's use: `terminal <id> start|restart <tab>` (or a new tab's
//! `tabs <id> open`) signed afresh over what the phone showed ("Terminal in ‹folder›") grants this
//! stream that one terminal. Under the grant alone the stream may watch it (`terminal`), type (`keys`), size it
//! (`resize`) and ack what it drew (`term_ack`); its output reaches the phone only under it too
//! (`pass`). A grant ends when the phone leaves the terminal (`stop`), signs another or the stream
//! ends. A keystroke can't each be signed: the grant is one use.

use super::allow::{Checked, Ctx, Fail, REFUSED, plain};
use super::fresh::{self, Need};
use super::link::Stream;
use super::lock;
use brigadier_core::TERM;
use serde_json::{Map, Value};
use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::Instant;

/// Tab ids phones have opened terminals under since the daemon started, so two opens of one id in
/// two sessions can't both pass before either is written. shortcut: kept till the daemon stops,
/// bound it if phones ever open many.
static OPENED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);
/// Watches the bridge started: each one's own id (`"terminal <n>"`), never a phone's.
static WATCHES: AtomicU64 = AtomicU64::new(0);
/// Proposed: the most a `keys` carries (a paste), and the largest size a `resize` asks.
const KEYS: usize = 64 * 1024;
const SIZE: u64 = 1000;

/// The one terminal a stream may type into, the device's sign-in it was granted under, whether its
/// own start has passed (a new tab's grant is only to start it, once it holds the tab alone), and
/// its watch: the bridge's id and the phone's.
pub(super) struct Grant {
    term: String,
    owner: String,
    signed: Instant,
    started: bool,
    watch: Option<(String, Value)>,
}

/// When the device's sign-in began, while it is live: a grant holds only under the one it was
/// made in, never one made again since on another stream.
pub(super) fn signed_in(s: &super::State, stream: Option<&Stream>) -> Option<Instant> {
    let session = s.sessions.get(&stream?.device)?;
    session.live().then_some(session.since)
}

fn held(stream: &Stream, signed: Option<Instant>) -> Option<&Grant> {
    stream.term.as_ref().filter(|g| signed == Some(g.signed))
}

/// Whether `owner`'s tabs hold `tab` (of any kind).
fn has_tab(cx: &Ctx, owner: &str, tab: &str) -> Result<bool, Fail> {
    plain(tab)?;
    let tabs = brigadier::run(cx.data, &["tabs".into(), owner.into()]).map_err(|_| REFUSED)?;
    Ok(tabs["tabs"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|t| t["id"] == tab))
}

/// Whether `owner`'s tabs hold `tab`, and as a terminal: as Rust keeps them, never the phone's say.
fn tab_of(cx: &Ctx, owner: &str, tab: &str) -> Result<bool, Fail> {
    plain(tab)?;
    let tabs = brigadier::run(cx.data, &["tabs".into(), owner.into()]).map_err(|_| REFUSED)?;
    let found = (tabs["tabs"].as_array().into_iter().flatten()).find(|t| t["id"] == tab);
    match found {
        Some(t) if t["kind"] == "terminal" => Ok(true),
        Some(_) => Err(REFUSED),
        None => Ok(false),
    }
}

/// `tabs <id>` (read); `tabs <id> close <tab>` of a terminal tab; and the two that grant a terminal,
/// each signed: `tabs <id> open <tab> terminal --behind` of a tab id no terminal has had, and
/// `terminal <id> start|restart <tab> [cols rows]` of a tab only `<id>` holds (one the stream was
/// granted already, as its new tab, unsigned). A host is named by its tab alone (`term-<tab>`), so
/// a tab id held anywhere else would be another session's shell.
pub(super) fn row(cx: &Ctx, args: &[String]) -> Result<Option<Need>, Fail> {
    let a = |i: usize| args.get(i).map(String::as_str).ok_or(REFUSED);
    let owner = a(1)?;
    cx.visible(owner)?;
    let host = |tab: &str| format!("{TERM}{tab}");
    match (a(0)?, a(2).ok(), args.len()) {
        ("tabs", None, 2) => Ok(None),
        // Behind the tab the Mac shows, so the phone never changes what is in front there. The
        // Mac's pane starts its shell as soon as it has the tab: so it is signed as a start is.
        ("tabs", Some("open"), 6) if a(4)? == "terminal" && a(5)? == "--behind" => {
            let tab = a(3)?;
            let new = !tab_of(cx, owner, tab)?
                && brigadier::terminal_holders(cx.data, tab).is_empty()
                && !brigadier_core::session_dir(cx.data, &host(tab)).exists()
                && !lock(&OPENED).contains(tab);
            new.then(|| fresh::power("shell", args)).ok_or(REFUSED)
        }
        ("tabs", Some("close"), 4) => has_tab(cx, owner, a(3)?)?.then_some(None).ok_or(REFUSED),
        ("terminal", Some("start" | "restart"), 4 | 6) => {
            for size in args.get(4..).unwrap_or(&[]) {
                let n = size.parse::<u64>().map_err(|_| REFUSED)?;
                (1..=SIZE).contains(&n).then_some(()).ok_or(REFUSED)?;
            }
            let tab = a(3)?;
            plain(tab)?;
            if brigadier::terminal_holders(cx.data, tab) != [owner] {
                return Err(REFUSED);
            }
            let granted = cx.term.as_ref();
            match granted.is_some_and(|(term, of, _)| *term == host(tab) && of == owner) {
                true => Ok(None),
                false => Ok(fresh::power("shell", args)),
            }
        }
        _ => Err(REFUSED),
    }
}

/// `terminal`, `keys`, `resize` and `term_ack`, each only of the terminal this stream was granted.
pub(super) fn check(cx: &Ctx, req: &Value) -> Result<Value, Fail> {
    let op = req["op"].as_str().unwrap_or("");
    let (term, _, started) = cx.term.as_ref().ok_or(fresh::NEEDS)?;
    // A new tab's grant, before its start, may only be given up.
    if !started && !(op == "terminal" && req["stop"] == true) {
        return Err(fresh::NEEDS);
    }
    let term = term.as_str();
    let named = if op == "term_ack" { "term" } else { "session" };
    if req[named].as_str() != Some(term) {
        return Err(REFUSED);
    }
    let size = |k: &str| req[k].as_u64().is_some_and(|n| (1..=SIZE).contains(&n));
    let spawn = req["spawn"].is_u64();
    let fields: &[&str] = match op {
        "terminal" if req["stop"].is_null() || req["stop"] == true => &["stop"],
        "keys" if spawn && req["bytes"].as_str().is_some_and(|b| b.len() <= KEYS) => {
            &["spawn", "bytes"]
        }
        "resize" if spawn && size("cols") && size("rows") => &["spawn", "cols", "rows"],
        "term_ack" if req["bytes"].is_u64() => &["bytes"],
        _ => return Err(REFUSED),
    };
    let mut out = Map::new();
    out.insert("id".into(), req["id"].as_u64().ok_or(REFUSED)?.into());
    out.insert("op".into(), op.into());
    out.insert(named.into(), term.into());
    let obj = req.as_object().ok_or(REFUSED)?;
    for (k, v) in obj {
        match k.as_str() {
            "id" | "op" => {}
            k if k == named => {}
            k if fields.contains(&k) => drop(out.insert(k.into(), v.clone())),
            _ => return Err(REFUSED),
        }
    }
    Ok(Value::Object(out))
}

/// The terminal a stream was granted, the session it was granted in, and whether its start
/// passed, for the table's check.
pub(super) fn granted(stream: &Stream, signed: Option<Instant>) -> Option<(String, String, bool)> {
    held(stream, signed).map(|g| (g.term.clone(), g.owner.clone(), g.started))
}

/// What a checked request does to the stream's grant, just before it goes: a start grants its
/// terminal (ending the last), a new tab's open only its start, a watch takes the bridge's own id (returned, to send it under),
/// a stop ends the grant. Returns the stop of a watch this ended, to send first.
pub(super) fn mark(
    stream: &mut Stream,
    req: &Value,
    phone: &Value,
    signed: Option<Instant>,
) -> (Option<String>, Option<Checked>) {
    let args = req["args"].as_array();
    let word = |i: usize| args.and_then(|a| a.get(i)).and_then(Value::as_str);
    // Only a signed one, or one under this same grant, passed the table.
    let grants = word(0) == Some("terminal") || word(0) == Some("tabs") && word(2) == Some("open");
    if req["op"] == "run" && grants {
        let term = format!("{TERM}{}", word(3).unwrap_or(""));
        // A restart of the terminal granted in this sign-in keeps its watch: the new shell's start comes down it.
        let again = word(2) == Some("restart")
            && held(stream, signed)
                .is_some_and(|g| g.term == term && g.owner == word(1).unwrap_or(""));
        let watch = again
            .then(|| stream.term.as_mut().and_then(|g| g.watch.take()))
            .flatten();
        let stop = ended(stream);
        // Checked, signed and kept under one hold of the phones' state, so no second open passes.
        if word(0) == Some("tabs") {
            lock(&OPENED).insert(word(3).unwrap_or("").into());
        }
        stream.term = signed.map(|signed| Grant {
            term,
            owner: word(1).unwrap_or("").into(),
            signed,
            started: word(0) == Some("terminal"),
            watch,
        });
        return (None, stop);
    }
    if req["op"] != "terminal" {
        return (None, None);
    }
    if req["stop"] == true {
        stream.term = None;
        return (None, None);
    }
    let key = format!("terminal {}", WATCHES.fetch_add(1, Ordering::SeqCst) + 1);
    if let Some(grant) = stream.term.as_mut() {
        grant.watch = Some((key.clone(), phone.clone()));
    }
    (Some(key), None)
}

/// Ends the stream's grant; the stop of its watch, if it had one.
pub(super) fn ended(stream: &mut Stream) -> Option<Checked> {
    let grant = stream.term.take()?;
    grant.watch.map(|_| super::allow::stop(&grant.term))
}

/// Whether a frame from the op table goes on to the phone: a terminal's only under the stream's
/// grant and its current watch, its marks the phone's id again. Relay video is paced here too.
pub(super) fn pass(stream: &Stream, frame: &mut Value, signed: Option<Instant>) -> bool {
    let at = match (frame["watch"].as_str(), frame["re"].as_str()) {
        (Some(w), _) if w.starts_with("terminal ") || frame["term"].is_string() => "watch",
        (None, Some(re)) if re.starts_with("terminal ") => "re",
        _ if frame["sim"].is_string() && stream.source.starts_with("relay:") => {
            return super::sim::pass(stream, frame);
        }
        _ => return true,
    };
    // Nor once the device's sign-in has run out, before the next pass ends its stream.
    let watch = (held(stream, signed).filter(|g| g.started)).and_then(|g| g.watch.as_ref());
    match watch.filter(|(key, _)| frame[at] == key.as_str()) {
        Some((_, phone)) => {
            frame[at] = phone.clone();
            true
        }
        None => false,
    }
}
