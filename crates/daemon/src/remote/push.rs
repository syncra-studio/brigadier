//! Push (remote design §4 "Push", step 2): a row's new notice goes to each paired phone that sent
//! its `push` row, sealed with HPKE to the phone's notification key `N`, so Apple and the relay
//! see only the fixed "Your computer needs you". Push has its own switch (`data/remote/push`) and its
//! own socket to the hosted push sender per notification, apart from the relay's: with the relay
//! off, notifications still go (D101 a); with Allow connections off, nothing does.

use super::{State, devices, gateway, relay};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use hpke::aead::ChaCha20Poly1305;
use hpke::kdf::HkdfSha256;
use hpke::kem::X25519HkdfSha256;
use hpke::{Deserializable, Kem, OpModeS, Serializable};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

const HOSTED: &str = "wss://relay.brigadier.sh";
/// Proposed: the owner counts as at the Mac after input in this many seconds, and is sent nothing.
const AWAY_S: f64 = 120.0;
/// Titles are cut to this many characters, so a sealed push stays well inside APNs' 4 KB.
const TITLE: usize = 200;

#[derive(Default)]
pub(super) struct Push {
    /// Each row's last notice id; none before the first pass, which only takes them in, so no
    /// notice already there when the daemon starts is sent.
    seen: Option<HashMap<String, String>>,
    /// The push sender's last answer, for `remote status`.
    last: Option<Value>,
    /// Pushes not answered yet, `(token, is_activity)` by number, so an answer settles only its own
    /// token. Numbers only grow, across gateways too: a late answer finds nothing.
    pub(super) in_flight: BTreeMap<u64, (String, bool)>,
    next_seq: u64,
}

pub(super) fn on(data: &Path) -> bool {
    data.join("remote/push").exists()
}

/// `remote push on|off`. Off with the relay off too takes the relay key: nothing of it is left.
pub(super) fn set(data: &Path, args: &[String]) -> Value {
    let path = data.join("remote/push");
    let done = match args.get(2).map(String::as_str) {
        Some("on") if args.len() == 3 => brigadier_core::write_atomic(&path, b"on"),
        Some("off") if args.len() == 3 => {
            relay::remove(&path).and_then(|()| match relay::chosen(data) {
                None => relay::remove(&data.join("remote/relay-key")),
                Some(_) => Ok(()),
            })
        }
        _ => return json!({"ok": false, "error": "usage: remote push on|off"}),
    };
    match done {
        Ok(()) => json!({"ok": true}),
        Err(e) => json!({"ok": false, "error": e.to_string()}),
    }
}

pub(super) fn shown(s: &State, data: &Path) -> Value {
    json!({"on": on(data), "last": s.push.last, "knows_away": super::power::idle().is_some()})
}

/// The `push` row: `{id, op, n, token}`, `n` the phone's notification key (X25519, base64) and
/// `token` its APNs device token (hex), kept with the device; a revoke drops them with it.
pub(super) fn register(data: &Path, device: &str, req: &Value) -> Value {
    let token = req["token"].as_str().unwrap_or("");
    let n_str = req["n"].as_str().unwrap_or("");
    let fields = req.as_object().is_some_and(|o| o.len() == 4);
    if fields && token.is_empty() && n_str.is_empty() {
        let saved = devices::list(data).and_then(|mut all| {
            for d in all.iter_mut().filter(|d| d["id"] == device) {
                if let Some(obj) = d.as_object_mut() {
                    obj.remove("push");
                }
            }
            devices::save(data, &all)
        });
        return match saved {
            Ok(()) => json!({"re": req["id"], "ok": true}),
            Err(e) => json!({"re": req["id"], "ok": false, "error": e.to_string()}),
        };
    }
    let n = B64.decode(n_str).ok();
    let hex = token.len().is_multiple_of(2) && (64..=200).contains(&token.len());
    let ok = fields
        && n.is_some_and(|n| n.len() == 32)
        && hex
        && token
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    if !ok {
        return json!({"re": req["id"], "ok": false, "error": super::allow::REFUSED});
    }
    let saved = devices::list(data).and_then(|mut all| {
        for d in all.iter_mut().filter(|d| d["id"] == device) {
            d["push"] = json!({"n": req["n"], "token": token});
        }
        devices::save(data, &all)
    });
    match saved {
        Ok(()) => json!({"re": req["id"], "ok": true}),
        Err(e) => json!({"re": req["id"], "ok": false, "error": e.to_string()}),
    }
}

/// Each daemon pass: every row's new notice, sealed for each registered phone, while push and
/// Allow connections are on, the gateway runs and the owner is away from the Mac. A notice held
/// while an automatic switch may carry the work on goes once it isn't, as the desktop's does.
pub(super) fn pass(s: &mut State, data: &Path, rows: &BTreeMap<String, Value>) {
    let mut now: HashMap<String, String> = (rows.iter())
        .filter(|(_, r)| {
            r["archived"].is_null() && r["lifecycle"].is_null() && r["noteChat"] != true
        })
        .filter_map(|(id, r)| Some((id.clone(), r["notice"]["id"].as_str()?.to_string())))
        .collect();
    let Some(seen) = s.push.seen.take() else {
        s.push.seen = Some(now);
        return;
    };
    let allowed = data.join("remote/on").exists();
    // Don't swallow notices during a brief gateway restart; keep previous `seen` until gateway is back.
    if allowed && on(data) && s.out.is_none() {
        s.push.seen = Some(seen);
        return;
    }
    let (mut new, mut held) = (vec![], vec![]);
    for (id, notice) in &now {
        if seen.get(id) == Some(notice) {
            continue;
        }
        // The row as published, with the switch's hold on it; the index's own lacks it.
        match super::HOST.get().and_then(|h| (h.row)(id)) {
            Some(row) if row["notice"]["held"] == true => held.push(id.clone()),
            row => new.push(row.unwrap_or_else(|| rows[id].clone())),
        }
    }
    // Not taken in yet, so it is news when the hold ends.
    for id in held {
        match seen.get(&id) {
            Some(old) => now.insert(id, old.clone()),
            None => now.remove(&id),
        };
    }
    s.push.seen = Some(now);
    if new.is_empty() || s.out.is_none() || !allowed || !on(data) || !away() {
        return;
    }
    let Ok(all) = devices::list(data) else {
        return;
    };
    // Which computer counted it: a phone paired with several keeps a counter for each.
    let mac = devices::mac_key(data).map_or(String::new(), |(_, public)| {
        devices::id_of(&public)[..16].into()
    });
    for row in &new {
        let id = row["id"].as_str().unwrap_or("");
        let project = row["project"]
            .as_str()
            .and_then(|p| brigadier_core::projects::get(data, p).ok())
            .map(|p| p.name);
        let raw_title = row["title"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or(project.as_deref())
            .unwrap_or("Brigadier");
        let title = clip(raw_title, 140);
        let (kind, label, fallback) = match row["notice"]["kind"].as_str() {
            Some("done") => ("done".into(), "Done", "Finished working".into()),
            // A phone shows a kind it has no words for as it is, so every phone shows the limit's words.
            Some("failed") if row["state"] == "limited" => {
                let lim = limited(row, now_ms());
                (lim.clone(), "Usage limit", lim)
            }
            Some("failed") => ("failed".into(), "Error", "Stopped with an error".into()),
            Some("approval") => (
                "needs".into(),
                "Approval needed",
                "Waiting for your approval".into(),
            ),
            Some("question") => ("needs".into(), "Question", "Waiting for your answer".into()),
            Some("pick") => (
                "needs".into(),
                "Mockups ready",
                "New mockups are ready to pick".into(),
            ),
            Some("sign_in") => (
                "needs".into(),
                "Sign-in needed",
                "Sign in to continue".into(),
            ),
            _ => (
                "needs".into(),
                "Needs you",
                "Waiting for your attention".into(),
            ),
        };
        let sub_raw = match project
            .as_deref()
            .map(str::trim)
            .filter(|p| !p.is_empty() && *p != title)
        {
            Some(p) => format!("{p} · {label}"),
            None => label.to_string(),
        };
        let sub = clip(&sub_raw, 80);
        let body = if row["state"] == "limited" && fallback != "Usage limit" {
            clip(&fallback, 240)
        } else {
            row["notice"]["text"]
                .as_str()
                .map(one_line)
                .filter(|s| !s.is_empty())
                .map(|s| clip(&s, 240))
                .unwrap_or_else(|| clip(&fallback, 240))
        };
        let kind = clip(&kind, 160);
        let note = json!({"t": title, "sub": sub, "b": body, "k": kind, "s": id, "n": counter(data), "m": mac}).to_string();
        let collapse = devices::id_of(id.as_bytes());
        let collapse = &collapse[..32.min(collapse.len())];
        for d in &all {
            let (Some(n), Some(token)) = (d["push"]["n"].as_str(), d["push"]["token"].as_str())
            else {
                continue;
            };
            let Some(sealed) = seal(n, d["id"].as_str().unwrap_or(""), note.as_bytes()) else {
                continue;
            };
            let encoded = B64.encode(sealed);
            if encoded.len() > 3000 {
                continue;
            }
            let payload = json!({"t": "push", "token": token, "e": encoded, "c": collapse});
            send_to_relay(s, data, &payload, token.to_string(), false);
        }
    }
}

fn one_line(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn clip(raw: &str, max: usize) -> String {
    let clean = one_line(raw);
    let max_bytes = max.saturating_mul(2);
    if clean.chars().count() <= max && clean.len() <= max_bytes {
        return clean;
    }
    let mut head = String::new();
    for (chars, ch) in clean.chars().enumerate() {
        if chars + 1 >= max || head.len() + ch.len_utf8() + 3 > max_bytes {
            break;
        }
        head.push(ch);
    }
    format!("{}…", head.trim_end())
}

pub(super) fn send_to_relay(
    s: &mut State,
    data: &Path,
    payload: &Value,
    token: String,
    is_activity: bool,
) {
    let Some(sender) = sender() else {
        return;
    };
    let text = payload.to_string();
    match relay::push_url(data, &sender, text.as_bytes()) {
        Ok(url) => {
            let seq = s.push.next_seq;
            s.push.next_seq += 1;
            let frame = format!("{seq}\n{url}\n{text}");
            if gateway::send(s, 0, gateway::PUSH, frame.as_bytes()) {
                if s.push.in_flight.len() >= 128 {
                    s.push.in_flight.pop_first();
                }
                s.push.in_flight.insert(seq, (token, is_activity));
            }
        }
        Err(e) => eprintln!("brigadierd: push: the relay key: {e}"),
    }
}

/// HPKE base mode (RFC 9180) to `N`: DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, ChaCha20-Poly1305,
/// CryptoKit's `Curve25519_SHA256_ChachaPoly`, with info `"brigadier/push/v1" ‖ device id (hex)`.
/// The encapsulated key (32 bytes), then the ciphertext.
fn seal(n: &str, device: &str, note: &[u8]) -> Option<Vec<u8>> {
    let key = <X25519HkdfSha256 as Kem>::PublicKey::from_bytes(&B64.decode(n).ok()?).ok()?;
    let info = [b"brigadier/push/v1".as_slice(), device.as_bytes()].concat();
    let (enc, ct) = hpke::single_shot_seal::<ChaCha20Poly1305, HkdfSha256, X25519HkdfSha256>(
        &OpModeS::Base,
        &key,
        &info,
        note,
        b"",
    )
    .ok()?;
    Some([enc.to_bytes().as_slice(), &ct].concat())
}

/// The push sender: always the hosted one, whose Apple key alone reaches the app's phones, so
/// phones on the same Wi-Fi or Tailscale have it too, with the relay off [beat-competitors D101 a]. A test deploy points it elsewhere, as the relay's `hosted`.
fn sender() -> Option<String> {
    let url = std::env::var("BRIGADIER_RELAY_URL").unwrap_or_else(|_| HOSTED.into());
    relay::fits(&url).then_some(url)
}

/// Nothing goes while the owner is at the computer (design §4), where that can be read. A debug build's demo may say away.
fn away() -> bool {
    let said = relay::dev() && std::env::var_os("BRIGADIER_PUSH_AWAY").is_some_and(|v| v == "1");
    said || super::power::idle().is_none_or(|s| s >= AWAY_S)
}

/// Whether the answer says the token itself is dead: a bare 400 is about the push, not the token.
pub(super) fn gone(answer: &Value) -> bool {
    let reason = answer["reason"].as_str();
    answer["status"] == 410
        || (answer["status"] == 400
            && matches!(reason, Some("BadDeviceToken" | "DeviceTokenNotForTopic")))
}

/// The gateway's answer for one push, after its number and a newline: the sender's
/// `{"t":"pushed","status"}`, or `code` when its socket closed first (0: unreachable).
pub(super) fn answer(s: &mut State, bytes: &[u8]) {
    let text = String::from_utf8_lossy(bytes);
    let Some((seq, answer)) = text.split_once('\n') else {
        return;
    };
    let meta = (seq.parse().ok()).and_then(|seq: u64| s.push.in_flight.remove(&seq));
    let Ok(answer) = serde_json::from_str::<Value>(answer) else {
        return;
    };
    if answer["status"] != 200 {
        eprintln!("brigadierd: push: {answer}");
    }
    if let Some((token, is_activity)) = meta {
        if is_activity {
            super::activity::on_answer(s, &token, &answer);
        } else if gone(&answer)
            && !s.data.as_os_str().is_empty()
            && let Ok(mut all) = devices::list(&s.data)
        {
            let mut changed = false;
            for d in all.iter_mut() {
                if d["push"]["token"].as_str() == Some(token.as_str())
                    && let Some(obj) = d.as_object_mut()
                {
                    obj.remove("push");
                    changed = true;
                }
            }
            if changed {
                let _ = devices::save(&s.data, &all);
            }
        }
    }
    s.push.last = Some(answer);
}

/// A stop at a usage limit as the desktop's notice says it (app/shared/rows.ts statusWords): why
/// its carry-on failed, when it carries on by itself, else when the limit resets. shortcut: not
/// why it won't carry on when held, and the Mac's clock time, as the phone shows the words as sent.
fn limited(row: &Value, now: u64) -> String {
    let at = |ms: u64| {
        let tm = brigadier_core::os::local_time((ms / 1000) as i64);
        format!("{:02}:{:02}", tm.tm_hour, tm.tm_min)
    };
    if let Some(error) = row["reset"]["error"].as_str() {
        let error: String = error.chars().take(TITLE).collect();
        return format!("Usage limit · couldn’t carry on by itself: {error}");
    }
    match (row["reset"]["due"].as_u64(), row["resets"].as_u64()) {
        (Some(due), _) => format!("Usage limit · carries on at {}", at(due)),
        (None, Some(resets)) if resets > now => format!("Usage limit · resets {}", at(resets)),
        _ => "Usage limit".into(),
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// A note's counter: unix ms, or one past the last when that isn't later (two notes in one ms, a
/// clock set back), kept in `remote/push-n` so it only grows across restarts too. The phone's
/// extension takes a counter at or below the last it opened for a replay.
fn counter(data: &Path) -> u64 {
    let path = data.join("remote/push-n");
    let last = std::fs::read_to_string(&path)
        .ok()
        .and_then(|n| n.parse().ok());
    let now = now_ms();
    let n = last.map_or(now, |last: u64| now.max(last + 1));
    if let Err(e) = brigadier_core::write_atomic(&path, n.to_string().as_bytes()) {
        eprintln!("brigadierd: push: the counter: {e}");
    }
    n
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_limit_says_when_it_carries_on_or_resets() {
        let words = |row: Value| limited(&row, 1_000);
        assert!(
            words(json!({"reset": {"due": 5_000}, "resets": 2_000}))
                .starts_with("Usage limit · carries on at ")
        );
        assert!(
            words(json!({"reset": null, "resets": 2_000})).starts_with("Usage limit · resets ")
        );
        assert_eq!(
            words(json!({"reset": {"due": 500, "error": "Project is untrusted"}})),
            "Usage limit · couldn’t carry on by itself: Project is untrusted"
        );
        assert_eq!(words(json!({"resets": 500})), "Usage limit");
        assert_eq!(words(json!({})), "Usage limit");
    }
}
