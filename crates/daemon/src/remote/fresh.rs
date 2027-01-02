//! Answers that widen what an agent may do, and the powers (remote design §4 "Answers that
//! widen", §4.2, §4.7; D57): each needs a fresh, single-use signature by the phone's device key
//! over the exact command, made with no prompt (Face ID is asked only at pairing, phone-polish
//! D20). The phone asks for a `challenge {session, request, action}`; the daemon returns a
//! 32-byte nonce for this stream, good for 60 s and once. The request then carries
//! `act: {nonce, sig}`, `sig` being `Sig_U` over `"brigadier/act/v1" ‖ h ‖ nonce ‖ session ‖
//! request ‖ action ‖ SHA-256(argv)`, each text field a 4-byte big-endian length then its bytes,
//! and `argv` the command's JSON array as sent. The nonce is used up whatever the outcome.

use super::allow::{Ctx, REFUSED};
use super::link::{Stream, key_of};
use super::{devices, powers};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use p256::ecdsa::Signature;
use p256::ecdsa::signature::Verifier;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::Path;
use std::time::{Duration, Instant};

/// The wire word for "not freshly signed", kept as phones already in use read it.
pub(super) const NEEDS: &str = "Needs Face ID";
const LIFE: Duration = Duration::from_secs(60);
/// Proposed: nonces a stream may hold at once; the oldest goes first.
const HELD: usize = 16;

/// What a command's signature must name, decided from the daemon's own record (§4.2).
pub(super) struct Need {
    pub(super) powers: Vec<&'static str>,
    pub(super) session: String,
    pub(super) request: String,
    pub(super) action: String,
    pub(super) argv: Vec<String>,
}

pub(super) struct Nonce {
    bytes: [u8; 32],
    names: [String; 3],
    at: Instant,
}

type Fail = &'static str;

fn need(power: Option<&'static str>, args: &[String], request: &str, action: &str) -> Need {
    Need {
        powers: power.into_iter().collect(),
        session: args[1].clone(),
        request: request.into(),
        action: action.into(),
        argv: args.to_vec(),
    }
}

/// A command that starts an agent or reaches past the project: the command itself, signed.
pub(super) fn signed(args: &[String]) -> Option<Need> {
    Some(need(None, args, "", &args[0]))
}

/// A power's command: the command itself, signed.
pub(super) fn power(p: &'static str, args: &[String]) -> Option<Need> {
    powers(vec![p], args)
}

/// A command using several powers, a start's (none: only signed).
pub(super) fn powers(ps: Vec<&'static str>, args: &[String]) -> Option<Need> {
    Some(Need {
        powers: ps,
        ..need(None, args, "", &args[0])
    })
}

/// `answer`, `level` and `overnight` (§4.1). Returns what a signature must name, if one is needed.
pub(super) fn row(cx: &Ctx, args: &[String], slot: &mut bool) -> Result<Option<Need>, Fail> {
    let a = |i: usize| args.get(i).map(String::as_str).ok_or(REFUSED);
    let n = args.len();
    let id = a(1)?;
    cx.visible(id)?;
    match a(0)? {
        "level" if n == 5 && matches!(a(2)?, "ask" | "auto" | "full") && a(3)? == "--op" => {
            brigadier_core::check_id(a(4)?).map_err(|_| REFUSED)?;
            Ok(power("level", args))
        }
        "overnight" if n == 5 && matches!(a(2)?, "on" | "start" | "off") && a(3)? == "--op" => {
            brigadier_core::check_id(a(4)?).map_err(|_| REFUSED)?;
            Ok(power("overnight", args))
        }
        "answer" => {
            let request = a(2)?;
            brigadier_core::check_id(request).map_err(|_| REFUSED)?;
            // Brigadier's own questions (a routing hold) answer by `--answers`
            // and are checked by `answer` against their own record (`control.rs`).
            let own = request.starts_with("hold-");
            let asked = match own {
                true if a(3)? == "--answers" => Value::Null,
                true => return Err(REFUSED),
                false => pending(cx.data, id, request).ok_or(REFUSED)?,
            };
            let lasting = match (a(3)?, n) {
                ("allowSession" | "allowProject", 4) => true,
                // Computer use lasts for the chat; a permission request or a simulator grants for the turn.
                ("allow", 4) => matches!(
                    asked["action"].as_str(),
                    Some("computer" | "permission" | "simulator")
                ),
                ("deny", 4) => false,
                ("deny", 6) if a(4)? == "--reason" && !a(5)?.starts_with("--") => false,
                ("--answers", 5) => {
                    let given: Vec<Value> = serde_json::from_str(a(4)?).map_err(|_| REFUSED)?;
                    for x in given.iter().filter(|x| !x.is_string() && !x.is_null()) {
                        let (parts, ids) = (x["parts"].as_array(), x["attachmentIds"].as_array());
                        let len = x.as_object().map(|o| o.len());
                        let (Some(parts), Some(ids), Some(2)) = (parts, ids, len) else {
                            return Err(REFUSED);
                        };
                        // Brigadier's own card takes typed words as a draft of words alone, no files.
                        let words = ids.is_empty() && parts.iter().all(Value::is_string);
                        // Any other is checked as a message's: no path outside, files from its own slot alone.
                        if own && !words || super::paths::parts(cx, Some(id), &x.to_string())? {
                            return Err(REFUSED);
                        }
                        *slot |= !own;
                    }
                    false
                }
                _ => return Err(REFUSED),
            };
            Ok(lasting.then(|| need(None, args, request, a(3).unwrap_or(""))))
        }
        _ => Err(REFUSED),
    }
}

/// The ask `request` still waiting in session `id`, in its turn or up without one (a tool's page
/// asks between turns). One it can't find is refused, never taken as one-time.
fn pending(data: &Path, id: &str, request: &str) -> Option<Value> {
    let folded = brigadier_core::fold(&data.join("sessions").join(id), true).ok()?;
    let asked = (folded.fold.turn.as_ref()).and_then(|t| t.asks.get(request));
    asked.or_else(|| folded.fold.kept.get(request)).cloned()
}

/// `challenge {session, request, action}`: a nonce for this stream.
pub(super) fn challenge(stream: &mut Stream, req: &Value) -> Value {
    if let Some(id) = req["receipt"].as_str().filter(|v| v.len() <= 128) {
        return lookup(&stream.device, id);
    }
    let field = |k: &str| req[k].as_str().filter(|v| v.len() <= 256).map(String::from);
    let (Some(session), Some(request), Some(action)) =
        (field("session"), field("request"), field("action"))
    else {
        return json!({"ok": false, "error": REFUSED});
    };
    let mut bytes = [0; 32];
    if getrandom::fill(&mut bytes).is_err() {
        return json!({"ok": false, "error": "no randomness"});
    }
    stream.nonces.retain(|x| x.at.elapsed() < LIFE);
    if stream.nonces.len() >= HELD {
        stream.nonces.remove(0);
    }
    let names = [session, request, action];
    stream.nonces.push(Nonce {
        bytes,
        names,
        at: Instant::now(),
    });
    json!({"ok": true, "nonce": B64.encode(bytes)})
}

fn field(out: &mut Vec<u8>, text: &str) {
    out.extend((text.len() as u32).to_be_bytes());
    out.extend(text.as_bytes());
}

/// Checks `act` against `need` for this stream, using up its nonce first. On success, a power's
/// use goes into the Mac's log.
pub(super) fn verify(
    data: &Path,
    stream: &mut Stream,
    need: &Need,
    act: &Value,
) -> Result<(), Fail> {
    let given = B64
        .decode(act["nonce"].as_str().unwrap_or(""))
        .map_err(|_| NEEDS)?;
    let at = stream
        .nonces
        .iter()
        .position(|x| x.bytes[..] == given[..])
        .ok_or(NEEDS)?;
    let nonce = stream.nonces.remove(at);
    let names = [&need.session, &need.request, &need.action];
    if nonce.at.elapsed() >= LIFE || nonce.names.iter().zip(names).any(|(a, b)| a != b) {
        return Err(NEEDS);
    }
    let device = devices::find(data, &stream.device).ok_or(NEEDS)?;
    let mut msg = b"brigadier/act/v1".to_vec();
    msg.extend(&stream.h);
    msg.extend(nonce.bytes);
    for text in names {
        field(&mut msg, text);
    }
    msg.extend(Sha256::digest(
        serde_json::to_string(&need.argv).map_err(|_| NEEDS)?,
    ));
    let sig = (B64.decode(act["sig"].as_str().unwrap_or("")).ok())
        .and_then(|raw| Signature::from_slice(&raw).ok())
        .ok_or(NEEDS)?;
    key_of(&device)
        .map_err(|_| NEEDS)?
        .verify(&msg, &sig)
        .map_err(|_| NEEDS)?;
    if need.powers.is_empty() {
        match need.argv.first().map(String::as_str) {
            Some("host" | "source") => powers::log(data, &stream.device, "git", &need.argv),
            Some("mockup") => powers::log(data, &stream.device, "mockup", &need.argv),
            _ => {}
        }
    }
    for p in &need.powers {
        powers::log(data, &stream.device, p, &need.argv);
    }
    Ok(())
}

/// A run can outlive its socket. Claim its id before dispatch, then keep the answer for
/// this phone across streams. A retry still goes through the allowlist and signature check.
type Key = (String, String);
struct Receipt {
    args: [u8; 32],
    done: Option<(Instant, Value)>,
}
type Book = std::collections::HashMap<Key, Receipt>;
static RECEIPTS: std::sync::LazyLock<std::sync::Mutex<Book>> =
    std::sync::LazyLock::new(Default::default);

// Keep completed ids well past the phone's one minute resend window. Never evict a running id.
fn book() -> std::sync::MutexGuard<'static, Book> {
    let mut all = super::lock(&RECEIPTS);
    all.retain(|_, r| {
        r.done
            .as_ref()
            .is_none_or(|(at, _)| at.elapsed().as_secs() < 300)
    });
    all
}

fn lookup(device: &str, id: &str) -> Value {
    match book().get(&(device.into(), id.into())) {
        None => json!({"receipt": "missing"}),
        Some(Receipt { done: None, .. }) => json!({"receipt": "running"}),
        Some(Receipt {
            done: Some((_, reply)),
            ..
        }) => json!({"receipt": "done", "reply": reply}),
    }
}

/// Only a verified remote request can claim a receipt. The same id with different
/// arguments must neither run nor get another command's reply.
pub(crate) fn tracked<F: FnOnce() -> Value>(
    caller: &crate::caller::Caller,
    req: &Value,
    run: F,
) -> impl FnOnce() -> Value + use<F> {
    let key = match (caller, req["receipt"].as_str()) {
        (crate::caller::Caller::Remote(device), Some(id)) => Some((device.id(), id.to_owned())),
        _ => None,
    };
    let existing = key.as_ref().and_then(|key| {
        let args = Sha256::digest(req["args"].to_string()).into();
        let mut all = book();
        if let Some(r) = all.get(key) {
            return Some(if r.args != args {
                json!({"ok": false, "error": REFUSED})
            } else if let Some((_, reply)) = &r.done {
                reply.clone()
            } else {
                json!({"receipt": "running"})
            });
        }
        if all.len() >= 4096 {
            return Some(json!({"ok": false, "error": "Too many pending phone actions"}));
        }
        all.insert(key.clone(), Receipt { args, done: None });
        None
    });
    move || {
        if let Some(reply) = existing {
            return reply;
        }
        let Some(key) = key else { return run() };
        let reply = std::panic::catch_unwind(std::panic::AssertUnwindSafe(run))
            .unwrap_or_else(|_| json!({"ok": false, "error": "internal error"}));
        // No sign-in codes outside the original stream's redaction gate. Bound retained
        // bytes even for a large reply, keeping the id so it cannot be executed again.
        let text = reply.to_string();
        let kept = if text.len() > 8192
            || text.contains("\"device_code\"")
            || text.contains("\"code_page\"")
        {
            json!({"ok": false, "error": "closed"})
        } else {
            reply.clone()
        };
        if let Some(r) = book().get_mut(&key) {
            r.done = Some((Instant::now(), kept));
        }
        reply
    }
}
