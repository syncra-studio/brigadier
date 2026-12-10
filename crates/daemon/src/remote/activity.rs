//! iOS Live Activity tracking and APNs `liveactivity` push updates for active watched sessions.

use super::{HOST, State, allow};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_WATCHES: usize = 4;
const MAX_AGE: Duration = Duration::from_secs(8 * 3600);
const THROTTLE: Duration = Duration::from_secs(15);

#[derive(Default)]
pub(super) struct Activity {
    watches: HashMap<(String, String), Watch>,
}

struct Watch {
    token: String,
    started_at: u64,
    registered: Instant,
    last_sent: Option<Snapshot>,
    last_sent_at: Option<Instant>,
}

#[derive(PartialEq, Eq, Clone)]
struct Snapshot {
    event: &'static str,
    state: &'static str,
    detail: String,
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
    if token.is_empty() {
        if session == "*" {
            s.activity.watches.retain(|(d, _), _| d != device);
            return json!({"re": re, "ok": true});
        }
        if brigadier_core::check_id(session).is_err() {
            return json!({"re": re, "ok": false, "error": allow::REFUSED});
        }
        s.activity
            .watches
            .remove(&(device.to_string(), session.to_string()));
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
    match s.activity.watches.get_mut(&key) {
        Some(existing) => {
            if existing.token != token {
                existing.token = token.to_string();
                existing.last_sent = None;
                existing.last_sent_at = None;
            }
            if let Some(ts) = started_arg {
                existing.started_at = ts;
            }
            existing.registered = Instant::now();
        }
        None => {
            s.activity.watches.insert(
                key,
                Watch {
                    token: token.to_string(),
                    started_at: started_arg.unwrap_or(now_s),
                    registered: Instant::now(),
                    last_sent: None,
                    last_sent_at: None,
                },
            );
        }
    }
    json!({"re": re, "ok": true, "push": can_push(s, &s.data)})
}

fn can_push(s: &State, data: &Path) -> bool {
    s.out.is_some() && data.join("remote/on").exists() && super::push::on(data)
}

pub(super) fn forget_device(s: &mut State, device: &str) {
    s.activity.watches.retain(|(d, _), _| d != device);
}

pub(super) fn pass(s: &mut State, data: &Path, rows: &BTreeMap<String, Value>) {
    s.activity
        .watches
        .retain(|_, w| w.registered.elapsed() < MAX_AGE);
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
    let mut pending = vec![];
    for (key, w) in &s.activity.watches {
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
            Some(r) => match r["mark"].as_str() {
                Some("needs") => ("update", "needs", needs_detail(r), None),
                Some("working") => ("update", "working", working_detail(r).to_string(), None),
                Some("amber") => (
                    "end",
                    "error",
                    error_detail(r).to_string(),
                    Some(now_s + 180),
                ),
                _ => ("end", "done", "Done".to_string(), Some(now_s + 90)),
            },
        };

        let snap = Snapshot {
            event,
            state,
            detail: detail.clone(),
            pending_count,
        };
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

        let mut payload = json!({
            "t": "activity",
            "token": w.token,
            "event": event,
            "ts": now_s,
            "cs": {
                "state": state,
                "detail": detail,
                "startedAt": w.started_at,
                "pendingCount": pending_count,
            }
        });
        if let Some(d) = dismiss {
            payload["dismiss"] = d.into();
        }
        pending.push((key.clone(), payload, snap, event == "end"));
    }

    for (key, payload, snap, ended) in pending {
        if ended {
            s.activity.watches.remove(&key);
        } else if let Some(w) = s.activity.watches.get_mut(&key) {
            w.last_sent = Some(snap);
            w.last_sent_at = Some(Instant::now());
        }
        super::push::send_to_relay(s, data, &payload);
    }
}

fn clip_detail(prefix: &str, raw: &str) -> String {
    let mut clean = String::new();
    for word in raw.split_whitespace() {
        if !clean.is_empty() {
            clean.push(' ');
        }
        clean.push_str(word);
        if clean.chars().count() > 56 {
            break;
        }
    }
    if clean.is_empty() {
        return prefix.to_string();
    }
    let full = format!("{prefix}: {clean}");
    if full.chars().count() > 56 {
        let trimmed: String = full.chars().take(55).collect();
        format!("{}…", trimmed.trim_end())
    } else {
        full
    }
}

fn needs_detail(row: &Value) -> String {
    let text = row["notice"]["text"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    match row["state"].as_str() {
        Some("waiting_answer") => {
            if row["reason"].get("approval").is_some() {
                text.map_or_else(|| "Needs approval".into(), |t| clip_detail("Approve", t))
            } else {
                text.map_or_else(
                    || "Waiting for answer".into(),
                    |t| clip_detail("Question", t),
                )
            }
        }
        Some("sign_in") => {
            text.map_or_else(|| "Needs sign-in".into(), |t| clip_detail("Sign in", t))
        }
        _ => text.map_or_else(|| "Needs you".into(), |t| clip_detail("Needs you", t)),
    }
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
