//! iOS Live Activity tracking and APNs `liveactivity` push updates for active watched sessions.

use super::{HOST, State, allow};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_WATCHES: usize = 4;
const MAX_AGE: Duration = Duration::from_secs(8 * 3600);
const THROTTLE: Duration = Duration::from_secs(15);
const IDLE_GRACE: Duration = Duration::from_secs(2);
const END_RETRY: Duration = Duration::from_secs(15);

#[derive(Default)]
pub(super) struct Activity {
    loaded: bool,
    watches: HashMap<(String, String), Watch>,
}

struct Watch {
    token: String,
    started_at: u64,
    registered_unix: u64,
    registered: Instant,
    last_ts: u64,
    last_sent: Option<Snapshot>,
    last_sent_at: Option<Instant>,
    idle_since: Option<Instant>,
    ending: Option<(Instant, u8)>,
}

#[derive(PartialEq, Eq, Clone)]
struct Snapshot {
    event: &'static str,
    state: &'static str,
    detail: String,
    title: String,
    pending_count: usize,
}

pub(super) fn register(s: &mut State, device: &str, req: &Value) -> Value {
    let re = &req["id"];
    let Some(obj) = req.as_object() else {
        return json!({"re": re, "ok": false, "error": allow::REFUSED});
    };
    let known = obj
        .keys()
        .all(|k| matches!(k.as_str(), "id" | "op" | "session" | "token" | "started_at"));
    let Some(session) = req["session"].as_str() else {
        return json!({"re": re, "ok": false, "error": allow::REFUSED});
    };
    let Some(token) = req["token"].as_str() else {
        return json!({"re": re, "ok": false, "error": allow::REFUSED});
    };
    if !known {
        return json!({"re": re, "ok": false, "error": allow::REFUSED});
    }
    load(s, &s.data.clone());
    if token.is_empty() {
        if session == "*" {
            s.activity.watches.retain(|(d, _), _| d != device);
            save(s, &s.data);
            return json!({"re": re, "ok": true});
        }
        if brigadier_core::check_id(session).is_err() {
            return json!({"re": re, "ok": false, "error": allow::REFUSED});
        }
        s.activity
            .watches
            .remove(&(device.to_string(), session.to_string()));
        save(s, &s.data);
        return json!({"re": re, "ok": true});
    }

    let valid_hex = token.len().is_multiple_of(2)
        && (64..=512).contains(&token.len())
        && token
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    let visible = brigadier_core::check_id(session).is_ok()
        && HOST.get().and_then(|h| (h.row)(session)).is_some();
    let started_arg = match &req["started_at"] {
        Value::Null => None,
        v => match v.as_u64().or_else(|| {
            v.as_f64()
                .filter(|n| n.is_finite() && *n >= 0.0)
                .map(|n| n as u64)
        }) {
            Some(n) => Some(n),
            None => return json!({"re": re, "ok": false, "error": allow::REFUSED}),
        },
    };
    if !valid_hex || !visible {
        return json!({"re": re, "ok": false, "error": allow::REFUSED});
    }

    let key = (device.to_string(), session.to_string());
    if !s.activity.watches.contains_key(&key) {
        while s
            .activity
            .watches
            .keys()
            .filter(|(d, _)| d == device)
            .count()
            >= MAX_WATCHES
        {
            let oldest = s
                .activity
                .watches
                .iter()
                .filter(|((d, _), _)| d == device)
                .min_by_key(|(_, w)| w.registered)
                .map(|(k, _)| k.clone());
            let Some(oldest) = oldest else { break };
            s.activity.watches.remove(&oldest);
        }
    }

    let now_s = unix_s();
    let initial = HOST
        .get()
        .and_then(|h| (h.row)(session))
        .and_then(|r| initial_snapshot(&r));
    match s.activity.watches.get_mut(&key) {
        Some(existing) => {
            if existing.token != token {
                existing.token = token.to_string();
                existing.last_sent = initial;
                existing.last_sent_at = Some(Instant::now());
            }
            if let Some(ts) = started_arg {
                existing.started_at = ts;
            }
            existing.registered = Instant::now();
            existing.registered_unix = now_s;
            existing.idle_since = None;
            existing.ending = None;
        }
        None => {
            s.activity.watches.insert(
                key,
                Watch {
                    token: token.to_string(),
                    started_at: started_arg.unwrap_or(now_s),
                    registered_unix: now_s,
                    registered: Instant::now(),
                    last_ts: now_s,
                    last_sent: initial,
                    last_sent_at: Some(Instant::now()),
                    idle_since: None,
                    ending: None,
                },
            );
        }
    }
    save(s, &s.data);
    json!({"re": re, "ok": true, "push": can_push(s, &s.data)})
}

fn initial_snapshot(r: &Value) -> Option<Snapshot> {
    if !r["archived"].is_null() || !r["lifecycle"].is_null() {
        return None;
    }
    let title = r["title"].as_str().unwrap_or("").trim().to_string();
    match r["mark"].as_str() {
        Some("needs") => Some(Snapshot {
            event: "update",
            state: "needs",
            detail: needs_detail(r),
            title,
            pending_count: 0,
        }),
        Some("working") => Some(Snapshot {
            event: "update",
            state: "working",
            detail: working_detail(r).to_string(),
            title,
            pending_count: 0,
        }),
        _ => None,
    }
}

fn load(s: &mut State, data: &Path) {
    if s.activity.loaded {
        return;
    }
    s.activity.loaded = true;
    let Ok(raw) = std::fs::read_to_string(data.join("remote/activity.json")) else {
        return;
    };
    let Ok(Value::Array(saved)) = serde_json::from_str::<Value>(&raw) else {
        return;
    };
    let now_s = unix_s();
    for item in saved {
        let (Some(device), Some(session), Some(token)) = (
            item["device"].as_str(),
            item["session"].as_str(),
            item["token"].as_str(),
        ) else {
            continue;
        };
        let started_at = item["started_at"].as_u64().unwrap_or(now_s);
        let registered_unix = item["registered_unix"].as_u64().unwrap_or(now_s);
        let last_ts = item["last_ts"].as_u64().unwrap_or(0);
        let age = now_s.saturating_sub(registered_unix);
        if age >= MAX_AGE.as_secs() {
            continue;
        }
        let registered = Instant::now()
            .checked_sub(Duration::from_secs(age))
            .unwrap_or_else(Instant::now);
        s.activity.watches.insert(
            (device.to_string(), session.to_string()),
            Watch {
                token: token.to_string(),
                started_at,
                registered_unix,
                registered,
                last_ts,
                last_sent: None,
                last_sent_at: None,
                idle_since: None,
                ending: None,
            },
        );
    }
}

fn save(s: &State, data: &Path) {
    if data.as_os_str().is_empty() {
        return;
    }
    let path = data.join("remote/activity.json");
    if s.activity.watches.is_empty() {
        let _ = std::fs::remove_file(path);
        return;
    }
    let list: Vec<Value> = s
        .activity
        .watches
        .iter()
        .map(|((device, session), w)| {
            json!({
                "device": device,
                "session": session,
                "token": w.token,
                "started_at": w.started_at,
                "registered_unix": w.registered_unix,
                "last_ts": w.last_ts,
            })
        })
        .collect();
    if let Ok(bytes) = serde_json::to_vec(&list) {
        let _ = brigadier_core::write_atomic(&path, &bytes);
    }
}

fn can_push(s: &State, data: &Path) -> bool {
    s.out.is_some() && data.join("remote/on").exists() && super::push::on(data)
}

pub(super) fn forget_device(s: &mut State, device: &str) {
    let before = s.activity.watches.len();
    s.activity.watches.retain(|(d, _), _| d != device);
    if s.activity.watches.len() != before {
        save(s, &s.data);
    }
}

pub(super) fn on_answer(s: &mut State, token: &str, answer: &Value) {
    let before = s.activity.watches.len();
    if super::push::gone(answer) {
        s.activity.watches.retain(|_, w| w.token != token);
    } else if answer["status"] == 200 {
        s.activity
            .watches
            .retain(|_, w| w.token != token || w.ending.is_none());
    }
    if s.activity.watches.len() != before {
        save(s, &s.data);
    }
}

pub(super) fn pass(s: &mut State, data: &Path, rows: &BTreeMap<String, Value>) {
    load(s, data);
    let before = s.activity.watches.len();
    s.activity
        .watches
        .retain(|_, w| w.registered.elapsed() < MAX_AGE && w.ending.is_none_or(|(_, n)| n < 3));
    if s.activity.watches.len() != before {
        save(s, data);
    }
    if s.activity.watches.is_empty() || !can_push(s, data) {
        return;
    }

    let active_ids: HashSet<&str> = rows
        .iter()
        .filter(|(_, r)| {
            r["archived"].is_null()
                && r["lifecycle"].is_null()
                && r["noteChat"] != true
                && r["worker"].is_null()
                && matches!(r["mark"].as_str(), Some("working" | "needs"))
        })
        .map(|(id, _)| id.as_str())
        .collect();

    let now_s = unix_s();
    let now_i = Instant::now();
    let mut pending = vec![];
    for (key, w) in &mut s.activity.watches {
        let session = &key.1;
        let row = HOST
            .get()
            .and_then(|h| (h.row)(session))
            .or_else(|| rows.get(session).cloned());
        let pending_count = active_ids
            .len()
            .saturating_sub(usize::from(active_ids.contains(session.as_str())));

        let (event, state, detail, dismiss) = match &row {
            None => ("end", "done", "Done".to_string(), Some(now_s)),
            Some(r) if !r["archived"].is_null() || !r["lifecycle"].is_null() => {
                ("end", "done", "Done".to_string(), Some(now_s))
            }
            Some(r) if r["notice"]["held"] == true => {
                ("update", "working", "Switching account".to_string(), None)
            }
            Some(r) => match r["mark"].as_str() {
                Some("needs") => ("update", "needs", needs_detail(r), None),
                Some("working") => ("update", "working", working_detail(r).to_string(), None),
                Some("amber") => (
                    "end",
                    "error",
                    error_detail(r).to_string(),
                    Some(now_s + 60),
                ),
                _ => ("end", "done", "Done".to_string(), Some(now_s + 30)),
            },
        };

        // Brief grace period before ending a done session so queued follow-up turns don't kill the LA.
        if event == "end" && state == "done" && row.is_some() {
            let since = *w.idle_since.get_or_insert(now_i);
            if since.elapsed() < IDLE_GRACE {
                continue;
            }
        } else {
            w.idle_since = None;
        }
        if event != "end" {
            w.ending = None;
        }

        let title = row
            .as_ref()
            .and_then(|r| r["title"].as_str())
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        let snap = Snapshot {
            event,
            state,
            detail: detail.clone(),
            title: title.clone(),
            pending_count,
        };
        if event == "end" {
            if let Some((at, attempts)) = w.ending
                && (attempts >= 3 || at.elapsed() < END_RETRY)
            {
                continue;
            }
        } else {
            if w.last_sent.as_ref() == Some(&snap) {
                continue;
            }
            let same_kind = w
                .last_sent
                .as_ref()
                .is_some_and(|prev| prev.event == event && prev.state == state);
            if same_kind && w.last_sent_at.is_some_and(|at| at.elapsed() < THROTTLE) {
                continue;
            }
        }

        let ts = now_s.max(w.last_ts + 1);
        w.last_ts = ts;
        let mut cs = json!({
            "state": state,
            "detail": detail,
            "startedAt": w.started_at,
            "pendingCount": pending_count,
        });
        if !title.is_empty() {
            cs["title"] = title.into();
        }
        let mut payload = json!({
            "t": "activity",
            "token": w.token,
            "event": event,
            "ts": ts,
            "cs": cs
        });
        if let Some(d) = dismiss {
            payload["dismiss"] = d.into();
        }
        pending.push((key.clone(), w.token.clone(), payload, snap, event == "end"));
    }

    for (key, token, payload, snap, ended) in pending {
        if let Some(w) = s.activity.watches.get_mut(&key) {
            w.last_sent = Some(snap);
            w.last_sent_at = Some(now_i);
            if ended {
                let prev = w.ending.map_or(0, |(_, n)| n);
                w.ending = Some((now_i, prev.saturating_add(1)));
            }
        }
        super::push::send_to_relay(s, data, &payload, token, true);
    }
}

fn clip_detail(prefix: &str, raw: &str) -> String {
    let clean: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.is_empty() {
        return prefix.to_string();
    }
    let full = format!("{prefix}: {clean}");
    if full.encode_utf16().count() <= 60 {
        return full;
    }
    let mut out = String::new();
    let mut units = 0;
    for ch in full.chars() {
        if units + ch.len_utf16() > 59 {
            break;
        }
        out.push(ch);
        units += ch.len_utf16();
    }
    format!("{}…", out.trim_end())
}

fn needs_detail(row: &Value) -> String {
    let text = row["notice"]["text"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let (empty, prefix) = match row["state"].as_str() {
        Some("waiting_answer") if row["reason"].get("approval").is_some() => {
            ("Needs approval", "Approve")
        }
        Some("waiting_answer") => ("Waiting for answer", "Question"),
        Some("sign_in") => ("Needs sign-in", "Sign in"),
        _ => ("Needs you", "Needs you"),
    };
    text.map_or_else(|| empty.into(), |t| clip_detail(prefix, t))
}

fn working_detail(row: &Value) -> &'static str {
    if row["switching"] == true {
        return "Switching model";
    }
    match row["state"].as_str() {
        Some("logged" | "starting") => "Starting",
        Some("retrying" | "reconnecting") => "Reconnecting",
        Some("checking") => "Running checks",
        Some("limited") => "Waiting for limit",
        _ => "Working",
    }
}

fn error_detail(row: &Value) -> &'static str {
    match row["state"].as_str() {
        Some("limited") => "Usage limit",
        Some("out_of_credits") => "Out of credits",
        Some("interrupted") => "Interrupted",
        Some("stalled") => "Stalled",
        Some("stopped") => "Stopped",
        _ => "Failed",
    }
}

fn unix_s() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}
