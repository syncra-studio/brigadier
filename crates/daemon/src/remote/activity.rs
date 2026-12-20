//! The phone's one Live Activity card per Mac: every running chat as a row. Made here alone: told
//! to each signed-in phone (`{"card": …}`), which shows it while open, and kept current by APNs
//! `liveactivity` pushes while the phone is locked. One watch per device.

use super::link::{self, Step};
use super::{HOST, State, allow};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_AGE: Duration = Duration::from_secs(8 * 3600);
const THROTTLE: Duration = Duration::from_secs(15);
const IDLE_GRACE: Duration = Duration::from_secs(2);
const END_RETRY: Duration = Duration::from_secs(15);
/// The rows a card carries: the lock screen's four; the rest are counted in `more`.
const ROWS: usize = 4;
/// How long a finished or failed chat stays on the card.
const RECENT_MS: f64 = 10.0 * 60_000.0;

#[derive(Default)]
pub(super) struct Activity {
    loaded: bool,
    watches: HashMap<String, Watch>,
    /// The card as phones are told it: `cs`, the turns running (`id:sent`), and once none runs,
    /// `end`, the seconds it stays up. Null until a pass has made one.
    card: Value,
    /// Since when no turn runs, for the grace before the card ends.
    idle_since: Option<Instant>,
    /// The signed-in streams told the card, with each one's device.
    told: HashMap<u32, String>,
}

struct Watch {
    token: String,
    registered_unix: u64,
    registered: Instant,
    last_ts: u64,
    last_sent: Option<(&'static str, Value)>,
    last_sent_at: Option<Instant>,
    ending: Option<(Instant, u8)>,
}

pub(super) fn register(s: &mut State, device: &str, req: &Value) -> Value {
    let re = &req["id"];
    // `session` and `started_at` come from phones before the one card; read as the device's.
    let known = req.as_object().is_some_and(|o| {
        o.keys()
            .all(|k| matches!(k.as_str(), "id" | "op" | "session" | "token" | "started_at"))
    });
    let Some(token) = req["token"].as_str().filter(|_| known) else {
        return json!({"re": re, "ok": false, "error": allow::REFUSED});
    };
    load(s, &s.data.clone());
    if token.is_empty() {
        s.activity.watches.remove(device);
        save(s, &s.data);
        return json!({"re": re, "ok": true});
    }
    let valid_hex = token.len().is_multiple_of(2)
        && (64..=512).contains(&token.len())
        && token
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    if !valid_hex {
        return json!({"re": re, "ok": false, "error": allow::REFUSED});
    }
    let now_s = unix_s();
    let same = s
        .activity
        .watches
        .get(device)
        .is_some_and(|w| w.token == token);
    if !same {
        let last_ts = s.activity.watches.get(device).map_or(now_s, |w| w.last_ts);
        // A new card starts with the card it was told: no push repeats it.
        let shown = running(&s.activity.card).then(|| ("update", s.activity.card["cs"].clone()));
        s.activity.watches.insert(
            device.to_string(),
            Watch {
                token: token.to_string(),
                registered_unix: now_s,
                registered: Instant::now(),
                last_ts,
                last_sent_at: shown.as_ref().map(|_| Instant::now()),
                last_sent: shown,
                ending: None,
            },
        );
    } else if let Some(w) = s.activity.watches.get_mut(device) {
        w.registered = Instant::now();
        w.registered_unix = now_s;
        w.ending = None;
    }
    save(s, &s.data);
    json!({"re": re, "ok": true, "push": can_push(s, &s.data)})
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
        let (Some(device), Some(token)) = (item["device"].as_str(), item["token"].as_str()) else {
            continue;
        };
        let registered_unix = item["registered_unix"].as_u64().unwrap_or(now_s);
        let age = now_s.saturating_sub(registered_unix);
        if age >= MAX_AGE.as_secs() {
            continue;
        }
        let registered = Instant::now()
            .checked_sub(Duration::from_secs(age))
            .unwrap_or_else(Instant::now);
        s.activity.watches.insert(
            device.to_string(),
            Watch {
                token: token.to_string(),
                registered_unix,
                registered,
                last_ts: item["last_ts"].as_u64().unwrap_or(0),
                last_sent: None,
                last_sent_at: None,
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
    let list: Vec<Value> = (s.activity.watches.iter())
        .map(|(device, w)| {
            json!({
                "device": device,
                "token": w.token,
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
    if s.activity.watches.remove(device).is_some() {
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
    let signed: Vec<(u32, String)> = (s.streams.iter())
        .filter(|(_, st)| st.step == Step::Device { hello: true })
        .map(|(id, st)| (*id, st.device.clone()))
        .collect();
    s.activity
        .told
        .retain(|id, device| signed.iter().any(|(i, d)| i == id && d == device));
    if s.activity.watches.is_empty() && signed.is_empty() {
        // No one to tell: a card kept now would be stale when a phone comes back.
        (s.activity.card, s.activity.idle_since) = (Value::Null, None);
        return;
    }

    let now_s = unix_s();
    let now_i = Instant::now();
    next_card(&mut s.activity, rows, now_s);
    if s.activity.card.is_null() {
        return;
    }
    let frame = json!({ "card": s.activity.card });
    for (id, device) in signed {
        if !s.activity.told.contains_key(&id) && link::reply(s, id, &frame).is_ok() {
            s.activity.told.insert(id, device);
        }
    }
    if s.activity.watches.is_empty() || !can_push(s, data) {
        return;
    }

    let cs = s.activity.card["cs"].clone();
    let dismiss = s.activity.card["end"].as_u64().map(|end| now_s + end);
    let event = if dismiss.is_some() { "end" } else { "update" };
    let mut pending = vec![];
    for (device, w) in &mut s.activity.watches {
        if event == "end" {
            if let Some((at, attempts)) = w.ending
                && (attempts >= 3 || at.elapsed() < END_RETRY)
            {
                continue;
            }
        } else {
            w.ending = None;
            if w.last_sent.as_ref().is_some_and(|(_, prev)| *prev == cs) {
                continue;
            }
            // A new state or one more chat needing you goes at once; the rest at most every 15s.
            let urgent = w.last_sent.as_ref().is_none_or(|(e, prev)| {
                *e != event
                    || prev["state"] != cs["state"]
                    || prev["needs"].as_u64() < cs["needs"].as_u64()
            });
            if !urgent && w.last_sent_at.is_some_and(|at| at.elapsed() < THROTTLE) {
                continue;
            }
        }
        let ts = now_s.max(w.last_ts + 1);
        w.last_ts = ts;
        let mut payload =
            json!({"t": "activity", "token": w.token, "event": event, "ts": ts, "cs": cs});
        if let Some(d) = dismiss {
            payload["dismiss"] = d.into();
        }
        pending.push((device.clone(), w.token.clone(), payload));
    }

    for (device, token, payload) in pending {
        if let Some(w) = s.activity.watches.get_mut(&device) {
            w.last_sent = Some((event, cs.clone()));
            w.last_sent_at = Some(now_i);
            if event == "end" {
                let prev = w.ending.map_or(0, |(_, n)| n);
                w.ending = Some((now_i, prev.saturating_add(1)));
            }
        }
        super::push::send_to_relay(s, data, &payload, token, true);
    }
}

/// The card made again from `rows`. With no turn running it ends after a short grace, so a queued
/// follow-up turn doesn't end it: at once with no chat left on it, a minute with one failed, else
/// half a minute. Any change is told to every phone again.
fn next_card(a: &mut Activity, rows: &BTreeMap<String, Value>, now_s: u64) {
    let (turns, cs) = card(rows, now_s);
    let next = if !turns.is_empty() {
        a.idle_since = None;
        json!({"cs": cs, "running": turns})
    } else {
        let since = *a.idle_since.get_or_insert_with(Instant::now);
        if running(&a.card) && since.elapsed() < IDLE_GRACE {
            return;
        }
        let end = if cs["rows"].as_array().is_none_or(Vec::is_empty) {
            0
        } else if cs["state"] == "error" {
            60
        } else {
            30
        };
        json!({"cs": cs, "running": [], "end": end})
    };
    if next != a.card {
        a.card = next;
        a.told.clear();
    }
}

fn running(card: &Value) -> bool {
    card["running"].as_array().is_some_and(|r| !r.is_empty())
}

/// The card: its rows by urgency (needs you, failed, working, just finished), each with its
/// mark, at most `ROWS`, with the counts of all and of their workers; and the turns that work or need you, `id:sent`.
fn card(rows: &BTreeMap<String, Value>, now_s: u64) -> (Vec<String>, Value) {
    let now_ms = now_s as f64 * 1000.0;
    let mut listed: Vec<(u8, f64, Value)> = vec![];
    let (mut working, mut needs) = (0, 0);
    let mut turns = vec![];
    // Its workers across the chats shown, as each lead's row counts them (`workerCounts`).
    let mut team: BTreeMap<String, u64> = BTreeMap::new();
    for (id, r) in rows {
        let shown = (r["archived"].is_null() || r["archived"] == false)
            && r["lifecycle"]["op"] != "delete"
            && r["noteChat"] != true
            && r["worker"].is_null();
        if !shown {
            continue;
        }
        let r = &HOST
            .get()
            .and_then(|h| (h.row)(id))
            .unwrap_or_else(|| r.clone());
        let mut finished = r["finished"].as_f64().unwrap_or(0.0);
        // A turn that failed while open has no end of its own: its last word stands in.
        if r["mark"] == "amber" && finished < r["sent"].as_f64().unwrap_or(0.0) {
            finished = r["updated"].as_f64().unwrap_or(0.0);
        }
        let recent = finished > 0.0 && now_ms - finished < RECENT_MS;
        let rank = match r["mark"].as_str() {
            Some("needs") => 0,
            Some("amber") if recent => 1,
            Some("working") => 2,
            Some("amber") => continue,
            _ if recent => 3,
            _ => continue,
        };
        for (k, n) in r["workerCounts"].as_object().into_iter().flatten() {
            *team.entry(k.clone()).or_default() += n.as_u64().unwrap_or(0);
        }
        match rank {
            0 => needs += 1,
            2 => working += 1,
            _ => {}
        }
        if rank == 0 || rank == 2 {
            turns.push(format!("{id}:{}", r["sent"].as_f64().unwrap_or(0.0)));
        }
        let project = (r["project"].as_str())
            .and_then(|p| HOST.get().and_then(|h| (h.project)(p)))
            .unwrap_or(Value::Null);
        let icon = match (project["icon"].as_str(), project["colour"].as_u64()) {
            (Some(i), _) if !i.is_empty() && !i.starts_with("image:") => i.to_string(),
            (_, Some(c)) => format!("tag:{c}"),
            _ => String::new(),
        };
        let mut row = json!({
            "id": id,
            "project": clip(project["name"].as_str().unwrap_or(""), 32),
            "icon": icon,
            "title": clip(r["title"].as_str().unwrap_or(""), 48),
            "mark": mark_of(r),
        });
        // A picked image, or none (its folder's): the phone may keep its logo for the card, under its id.
        if !project.is_null()
            && project["icon"]
                .as_str()
                .is_none_or(|i| i.is_empty() || i.starts_with("image:"))
        {
            row["logo"] = r["project"].clone();
        }
        listed.push((rank, r["updated"].as_f64().unwrap_or(0.0), row));
    }
    listed.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.total_cmp(&a.1)));
    let more = listed.len().saturating_sub(ROWS);
    let failed = listed.iter().take(ROWS).any(|l| l.0 == 1);
    let rows: Vec<Value> = listed.into_iter().take(ROWS).map(|(_, _, r)| r).collect();
    let state = if needs > 0 {
        "needs"
    } else if working > 0 {
        "working"
    } else if failed {
        "error"
    } else {
        "done"
    };
    (
        turns,
        json!({"state": state, "working": working, "needs": needs, "more": more, "rows": rows, "workers": team}),
    )
}

/// Whitespace folded and cut to `max` UTF-16 units, as Swift counts them, with "…".
fn clip(raw: &str, max: usize) -> String {
    let clean: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.encode_utf16().count() <= max {
        return clean;
    }
    let mut out = String::new();
    let mut units = 0;
    for ch in clean.chars() {
        if units + ch.len_utf16() > max - 1 {
            break;
        }
        out.push(ch);
        units += ch.len_utf16();
    }
    format!("{}…", out.trim_end())
}

/// The row's one mark, as the app's SidebarMark and glyphOf (mobile/src/lists/rows.tsx) pick it.
fn mark_of(row: &Value) -> &'static str {
    match row["mark"].as_str() {
        Some("working") => "working",
        Some("needs" | "amber") if row["state"] == "limited" => "limit",
        Some("amber") => "failed",
        Some("needs")
            if row["state"] == "waiting_answer" && row["reason"].get("approval").is_some() =>
        {
            "approval"
        }
        Some("needs") => "question",
        Some("unread") => "unread",
        _ => "",
    }
}

fn unix_s() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}
