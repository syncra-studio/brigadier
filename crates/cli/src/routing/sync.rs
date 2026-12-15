//! Live routing CRUD sync to running and idle lead sessions:
//! - `stamp()` detects `routing.json` updates for daemon live-push and cross-window UI refresh.
//! - `jobs-told.json` per lead session tracks `{ told, sent }` reconciled against the folded log so
//!   failed sends or rewinds never drop a job update.
//! - `pass()` steers concise diffs into active mid-turn leads via `control::steer_turn(..., "next")`.

use super::*;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Mutex;
use std::thread;

static SYNCING: Mutex<Option<BTreeSet<String>>> = Mutex::new(None);
/// Last `routing.json` stamp observed per session id in this daemon process.
static CHECKED: Mutex<Option<BTreeMap<String, u64>>> = Mutex::new(None);

/// Change stamp for `routing.json` (mtime + len), mirroring `usage::stamp`.
pub fn stamp(data: &Path) -> u64 {
    let Ok(m) = fs::metadata(data.join(FILE)) else {
        return 0;
    };
    let t = m
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos() as u64);
    t ^ m.len().rotate_left(17)
}

/// Startable job snapshot stored in `jobs-told.json` and compared for CRUD diffs.
pub(super) fn snapshot(all: &[Value]) -> Vec<Value> {
    jobs::startable(all)
        .map(|j| json!({"id": str_of(j, "id"), "name": str_of(j, "name"), "for": str_of(j, "for")}))
        .collect()
}

fn path_of(data: &Path, sid: &str) -> std::path::PathBuf {
    core::session_dir(data, sid).join("jobs-told.json")
}

/// Loads `jobs-told.json`, transparently upgrading the legacy `[["name","for"]]` array format.
fn load_state(path: &Path) -> Option<Value> {
    let v: Value = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    if let Some(arr) = v.as_array() {
        let told: Vec<Value> = arr
            .iter()
            .filter_map(|p| {
                let a = p.as_array()?;
                let (name, desc) = (a.first()?.as_str()?, a.get(1)?.as_str().unwrap_or(""));
                Some(json!({"id": jobs::legacy_id(name), "name": name, "for": desc}))
            })
            .collect();
        return Some(json!({"told": told}));
    }
    v.is_object().then_some(v)
}

fn save_state(path: &Path, state: &Value) {
    let _ = core::write_atomic(path, state.to_string().as_bytes());
}

/// Records the startable jobs only if `jobs-told.json` does not exist yet (warm/first launch).
pub(super) fn seed_told(data: &Path, sid: &str, all: &[Value]) {
    let dir = core::session_dir(data, sid);
    let path = dir.join("jobs-told.json");
    if dir.is_dir() && !path.exists() {
        save_state(&path, &json!({"told": snapshot(all)}));
    }
}

/// Overwrites `jobs-told.json` when a fresh CLI conversation launches (`start`, `rebirth`, `switch`,
/// `reconnect`) with the current standing prompt, keeping rebirth/switch in exact sync.
pub(crate) fn record_launch(data: &Path, sid: &str) {
    let Ok(spec) = core::load(data, sid) else {
        return;
    };
    if spec.naked {
        return;
    }
    let dir = core::session_dir(data, sid);
    if !dir.is_dir() {
        return;
    }
    let t = super::current(data);
    let all = t["jobs"].as_array().map_or(&[][..], Vec::as_slice);
    save_state(&dir.join("jobs-told.json"), &json!({"told": snapshot(all)}));
}

/// Reconciles an in-flight `sent` record against the session's active log: promotes `sent` to
/// `told` once settled (not refused and not dropped by rewind), or clears it if dropped.
fn reconcile(data: &Path, sid: &str, state: &mut Value) -> bool {
    let Some(cid) = state["sent"]["cid"].as_str().map(String::from) else {
        return false;
    };
    let Ok(f) = core::fold(&core::session_dir(data, sid), true) else {
        return false;
    };
    if f.fold.acking.contains_key(&cid) {
        return true; // Still awaiting steer ack; don't re-send duplicate.
    }
    let refused = f
        .fold
        .replies
        .get(&cid)
        .is_some_and(|r| r["error"].is_string() && r["how"].is_null());
    if f.fold.cids.contains_key(&cid) && !refused {
        state["told"] = state["sent"]["jobs"].clone();
    }
    state.as_object_mut().map(|o| o.remove("sent"));
    false
}

/// Formats a concise CRUD diff plus the current startable job list.
fn diff_note(was: &[Value], now: &[Value], all: &[Value]) -> String {
    let key = |j: &Value| {
        let id = str_of(j, "id");
        if id.is_empty() {
            str_of(j, "name").to_lowercase()
        } else {
            id.to_string()
        }
    };
    let mut changes = vec![];
    for n in now {
        let k = key(n);
        let prev = was.iter().find(|w| key(w) == k);
        let (name, desc) = (str_of(n, "name"), str_of(n, "for"));
        match prev {
            None => changes.push(format!("+ Added {name}: {desc}")),
            Some(w) if str_of(w, "name") != name => {
                changes.push(format!("~ Renamed {} -> {name}: {desc}", str_of(w, "name")));
            }
            Some(w) if str_of(w, "for") != desc => {
                changes.push(format!("~ Updated {name}: {desc}"));
            }
            Some(_) => {}
        }
    }
    for w in was {
        let k = key(w);
        if !now.iter().any(|n| key(n) == k) {
            changes.push(format!("- Removed {}", str_of(w, "name")));
        }
    }
    let body = if changes.is_empty() {
        String::new()
    } else {
        format!("{}\n", changes.join("\n"))
    };
    format!(
        "The user updated their jobs in Settings › Routing (`brigadier start --job \"<name>\" [--effort low|medium|high|max]`):\n{body}Current jobs:\n{}",
        jobs::listed(all)
    )
}

/// Appended to a running lead's next input (`told::with`) when startable jobs changed since last
/// settled. Records `sent: { cid, jobs }` so failed sends or rewinds never lose the update.
pub(crate) fn updated(data: &Path, sid: &str, cid: &str) -> String {
    let Ok(spec) = core::load(data, sid) else {
        return String::new();
    };
    if spec.naked {
        return String::new();
    }
    let path = path_of(data, sid);
    let t = super::current(data);
    let all = t["jobs"].as_array().map_or(&[][..], Vec::as_slice);
    let now = snapshot(all);
    let Some(mut state) = load_state(&path) else {
        if core::session_dir(data, sid).is_dir() {
            save_state(&path, &json!({"told": now}));
        }
        return String::new();
    };
    let in_flight = reconcile(data, sid, &mut state);
    if in_flight && state["sent"]["jobs"].as_array().is_some_and(|s| *s == now) {
        return String::new();
    }
    let was = state["told"].as_array().cloned().unwrap_or_default();
    if was == now {
        save_state(&path, &state);
        return String::new();
    }
    state["sent"] = json!({"cid": cid, "jobs": now});
    save_state(&path, &state);
    format!("\n\n{}", diff_note(&was, &now, all))
}

/// Safety net on `brigadier start`: if the calling lead's `jobs-told.json` is behind live
/// `routing.json` (e.g. edited moments before `start`), appends the diff to `start`'s stdout reply
/// and advances `told` immediately (since stdout goes directly into the lead's tool result).
pub(crate) fn on_start_note(data: &Path, sid: &str) -> String {
    let Ok(spec) = core::load(data, sid) else {
        return String::new();
    };
    if spec.naked {
        return String::new();
    }
    let path = path_of(data, sid);
    let t = super::current(data);
    let all = t["jobs"].as_array().map_or(&[][..], Vec::as_slice);
    let now = snapshot(all);
    let Some(mut state) = load_state(&path) else {
        return String::new();
    };
    let _ = reconcile(data, sid, &mut state);
    let was = state["told"].as_array().cloned().unwrap_or_default();
    if was == now {
        return String::new();
    }
    save_state(&path, &json!({"told": now}));
    format!("\n\n{}", diff_note(&was, &now, all))
}

/// Daemon pass: whenever `routing.json` changed, steers a concise CRUD update into any currently
/// running lead session's open turn (`priority: "next"` / `turn/steer` / `/synthetic`).
pub fn pass(data: &Path, rows: &BTreeMap<String, Value>) {
    let cur = stamp(data);
    if cur == 0 {
        return;
    }
    let mut targets = vec![];
    {
        let mut seen = CHECKED.lock().unwrap();
        let map = seen.get_or_insert_with(BTreeMap::new);
        map.retain(|id, _| rows.contains_key(id));
        for (id, row) in rows {
            let archived = !matches!(row["archived"], Value::Null | Value::Bool(false));
            if archived || !row["worker"].is_null() || row["state"] != "working" {
                continue;
            }
            if map.get(id).copied() == Some(cur) {
                continue;
            }
            targets.push(id.clone());
        }
    }
    for sid in targets {
        {
            let mut syncing = SYNCING.lock().unwrap();
            if !syncing
                .get_or_insert_with(BTreeSet::new)
                .insert(sid.clone())
            {
                continue;
            }
        }
        let data = data.to_path_buf();
        thread::spawn(move || {
            let done = steer_one(&data, &sid);
            if done {
                let mut seen = CHECKED.lock().unwrap();
                seen.get_or_insert_with(BTreeMap::new)
                    .insert(sid.clone(), cur);
            }
            SYNCING.lock().unwrap().as_mut().map(|s| s.remove(&sid));
        });
    }
}

/// Attempts a single non-interrupting mid-turn steer for `sid`. Returns true when `sid` is now up
/// to date (or already steered for `now`); false when blocked on a question/approval or turn ended.
fn steer_one(data: &Path, sid: &str) -> bool {
    let Ok(spec) = core::load(data, sid) else {
        return true;
    };
    if spec.naked {
        return true;
    }
    let dir = core::session_dir(data, sid);
    let Ok(_lock) = crate::queue::hold(&dir) else {
        return false;
    };
    let Ok(f) = core::fold(&dir, true) else {
        return false;
    };
    let open = f
        .fold
        .turn
        .as_ref()
        .is_some_and(|t| t.question.is_none() && t.asks.is_empty())
        && !crate::workers::holding(data, sid);
    if !open {
        return false;
    }
    let path = path_of(data, sid);
    let Some(mut state) = load_state(&path) else {
        return true;
    };
    let in_flight = reconcile(data, sid, &mut state);
    // Read saved jobs directly when present so daemon ticks never probe provider CLIs.
    let saved = super::read(&data.join(FILE));
    let saved_jobs = saved["jobs"].as_array().filter(|a| !a.is_empty()).cloned();
    let all = match saved_jobs {
        Some(list) => list,
        None => super::current(data)["jobs"]
            .as_array()
            .cloned()
            .unwrap_or_default(),
    };
    let now = snapshot(&all);
    if in_flight && state["sent"]["jobs"].as_array().is_some_and(|s| *s == now) {
        return true;
    }
    let was = state["told"].as_array().cloned().unwrap_or_default();
    if was == now {
        save_state(&path, &state);
        return true;
    }
    let cid = format!("rt-{}", &adapters::uuid()[..8]);
    let note = diff_note(&was, &now, &all);
    let reply =
        crate::control::steer_turn(data, &spec, &note, &Value::Null, &cid, "system", "next");
    match reply {
        Ok(v) if v["ok"] == true => {
            state["sent"] = json!({"cid": cid, "jobs": now});
            save_state(&path, &state);
            true
        }
        // Backends without live steer or older hosts: don't spin; `updated()` syncs on next turn.
        Ok(v)
            if matches!(
                v["error"].as_str(),
                Some("unsupported" | "host_too_old" | "unknown_backend")
            ) =>
        {
            true
        }
        _ => false,
    }
}
