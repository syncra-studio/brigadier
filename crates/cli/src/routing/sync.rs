//! Live routing CRUD sync to running and idle lead sessions:
//! - `stamp()` detects `routing.json` updates for daemon live-push and cross-window UI refresh.
//! - `jobs-told.json` per lead session tracks `{ told, off, rules, sent }` (the jobs and rules it knows)
//!   reconciled against the folded log so failed sends or rewinds never drop an update.
//! - `pass()` steers concise diffs into active mid-turn leads via `control::steer_turn(..., "next")`,
//!   and gives every running turn, a worker's too, the rules' effort caps at once.

use super::words::diff_note;
use super::*;
use brigadier_core::standing::extensions;
use brigadier_frames::system;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Mutex;
use std::thread;

static SYNCING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
/// Last `told_stamp` observed per session id in this daemon process.
static CHECKED: Mutex<Option<BTreeMap<String, u64>>> = Mutex::new(None);
/// The last `routing.json` stamp for the effort caps, kept apart so a steer that has to wait never
/// asks for them again.
static CAPPED: Mutex<Option<BTreeMap<String, u64>>> = Mutex::new(None);

/// What the picks were last worked out from, as `settle` saw it.
static SETTLED: Mutex<Option<[u64; 5]>> = Mutex::new(None);

/// Change stamp for one file or folder (mtime + len).
fn stamp_of(path: &Path) -> u64 {
    let Ok(m) = fs::metadata(path) else {
        return 0;
    };
    let t = m
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos() as u64);
    t ^ m.len().rotate_left(17)
}

/// Change stamp for `routing.json` alone.
fn file_stamp(data: &Path) -> u64 {
    stamp_of(&data.join(FILE))
}

/// Change stamp for all a lead is told: `routing.json` and what turns an extension on or off.
fn told_stamp(data: &Path) -> u64 {
    let mods = core::mods::dir(data);
    let ext = ["simulators", "mockups"].map(|m| stamp_of(&mods.join(m).join("state.json")));
    file_stamp(data) ^ stamp_of(&data.join("settings.json")) ^ ext[0] ^ ext[1].rotate_left(1)
}

/// Works out Brigadier's picks again when the scores, the agents or the table changed, so a move is
/// kept and told with no page open. Reads only saved checks, off the pass's thread.
fn settle(data: &Path) {
    let at = |f| stamp_of(&data.join(f));
    let cur = [
        file_stamp(data),
        jobs::scores::stamp(data),
        at("agents"),
        at("settings.json"),
        at("accounts.json"),
    ];
    if SETTLED.lock().unwrap().replace(cur) == Some(cur) {
        return;
    }
    let data = data.to_path_buf();
    thread::spawn(move || {
        let Ok(_one) = lock(&data) else { return };
        let groups = groups(&data, None);
        let lists = |g: &Value| g["models"].as_array().is_some_and(|m| !m.is_empty());
        if groups.iter().any(lists) {
            let _ = renamed::remember(&data, &groups);
        }
    });
}

/// Change stamp for `routing.json` plus `benchmarks.json` (stat-only; refreshes unsaved default
/// views when fresh benchmark scores land on disk).
pub fn stamp(data: &Path) -> u64 {
    file_stamp(data) ^ jobs::scores::stamp(data)
}

/// Startable job snapshot stored in `jobs-told.json` and compared for CRUD diffs.
pub(super) fn snapshot(all: &[Value]) -> Vec<Value> {
    jobs::startable(all)
        .map(|j| {
            let mut told =
                json!({"id": str_of(j, "id"), "name": str_of(j, "name"), "for": str_of(j, "for")});
            // Only a model the user picked: Brigadier's own moves are no news to a lead.
            if let Some(on) = jobs::users_pick(j) {
                told["on"] = on.into();
            }
            told
        })
        .collect()
}

pub(super) fn list(v: &Value, k: &str) -> Vec<Value> {
    v[k].as_array().cloned().unwrap_or_default()
}

/// What a lead has to know: its startable jobs, or that Routing is `off`, the rules in words, and
/// the extensions that are on.
fn known(data: &Path, all: &[Value]) -> Value {
    let on = super::on(data);
    let told = if on { snapshot(all) } else { vec![] };
    json!({"told": told, "off": !on, "rules": rules::lines(data), "ext": extensions::on(data)})
}

/// A worker's: only the extensions it may use.
fn known_worker(data: &Path) -> Value {
    json!({"ext": extensions::for_workers(extensions::on(data))})
}

/// The extensions on now that `state` never heard of; one from before they were kept heard of all.
pub(super) fn unheard(state: &Value, now: &Value) -> Vec<Value> {
    let had = state["ext"].as_array();
    let new = |e: &Value| had.is_some_and(|h| !h.contains(e));
    list(now, "ext").into_iter().filter(new).collect()
}

/// Whether `state` (or its `sent`) already holds `now`; one from before rules knew of none.
fn knows(state: &Value, now: &Value) -> bool {
    let same = |k: &&str| list(state, k) == list(now, k);
    let off = |v: &Value| v["off"] == true;
    off(state) == off(now) && ["told", "rules"].iter().all(same) && unheard(state, now).is_empty()
}

/// `now` with every extension heard of before: one turned off and on again isn't told twice.
fn told_now(state: &Value, now: &Value) -> Value {
    let mut out = now.clone();
    let mut ext = match state["ext"].is_array() {
        true => list(state, "ext"),
        false => list(now, "ext"),
    };
    ext.extend(unheard(state, now));
    out["ext"] = ext.into();
    out["launch"] = state["launch"].clone();
    out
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

/// Records the startable jobs and rules only if `jobs-told.json` does not exist yet (warm/first launch).
pub(super) fn seed_told(data: &Path, sid: &str, all: &[Value]) {
    let dir = core::session_dir(data, sid);
    let path = dir.join("jobs-told.json");
    if dir.is_dir() && !path.exists() {
        save_state(&path, &known(data, all));
    }
}

/// Overwrites `jobs-told.json` when a fresh CLI conversation launches (`start`, `rebirth`, `switch`,
/// `reconnect`) with the current standing prompt, keeping rebirth/switch in exact sync.
pub(crate) fn record_launch(data: &Path, sid: &str) {
    let Ok(spec) = core::load(data, sid) else {
        return;
    };
    let dir = core::session_dir(data, sid);
    if !dir.is_dir() {
        return;
    }
    let mut now = match spec.naked {
        true => known_worker(data),
        false => known(data, &list(&super::current(data), "jobs")),
    };
    // Resumed, it still knows the extensions it was told of; a fresh one, those its launch named.
    let path = dir.join("jobs-told.json");
    let mut state = load_state(&path).unwrap_or_else(|| json!({}));
    let _ = reconcile(data, sid, &mut state);
    (now["ext"], now["launch"]) = (state["ext"].take(), state["launch"].take());
    save_state(&path, &now);
}

/// `settled`, then the extensions a conversation launched fresh since has heard of: its launch's.
fn reconcile(data: &Path, sid: &str, state: &mut Value) -> bool {
    let in_flight = settled(data, sid, state);
    if let Some((launch, ext)) = extensions::launched(&core::session_dir(data, sid))
        && state["launch"] != launch
    {
        (state["launch"], state["ext"]) = (launch, ext);
    }
    in_flight
}

/// Reconciles an in-flight `sent` record against the session's active log: promotes `sent` to
/// `told` once settled (not refused and not dropped by rewind), or clears it if dropped.
fn settled(data: &Path, sid: &str, state: &mut Value) -> bool {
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
        // One sent before this kept its jobs as `jobs`, and no rules.
        let sent = state["sent"].clone();
        let jobs = if sent["told"].is_array() {
            "told"
        } else {
            "jobs"
        };
        (state["told"], state["off"]) = (sent[jobs].clone(), sent["off"].clone());
        if sent["rules"].is_array() {
            state["rules"] = sent["rules"].clone();
        }
        if sent["ext"].is_array() {
            state["ext"] = sent["ext"].clone();
        }
    }
    state.as_object_mut().map(|o| o.remove("sent"));
    false
}

/// Appended to a running chat's next input (`told::with`) when a lead's startable jobs or rules
/// changed since last settled, or an extension was turned on. Records `sent: { cid, told, rules,
/// ext }` so failed sends or rewinds never lose the update.
pub(crate) fn updated(data: &Path, sid: &str, cid: &str) -> String {
    let Ok(spec) = core::load(data, sid) else {
        return String::new();
    };
    let path = path_of(data, sid);
    let (all, now) = match spec.naked {
        true => (vec![], known_worker(data)),
        false => {
            let all = list(&super::current(data), "jobs");
            let now = known(data, &all);
            (all, now)
        }
    };
    // A worker's starts with what its launch named.
    let first = || {
        let (launch, ext) = extensions::launched(&spec.dir).filter(|_| spec.naked)?;
        Some(json!({"ext": ext, "launch": launch}))
    };
    let Some(mut state) = load_state(&path).or_else(first) else {
        if core::session_dir(data, sid).is_dir() {
            save_state(&path, &now);
        }
        return String::new();
    };
    let before = state.clone();
    let in_flight = reconcile(data, sid, &mut state);
    if in_flight && knows(&state["sent"], &now) {
        return String::new();
    }
    if knows(&state, &now) {
        state["ext"] = told_now(&state, &now)["ext"].take();
        if state != before {
            save_state(&path, &state);
        }
        return String::new();
    }
    let note = diff_note(data, &state, &now, &all);
    state["sent"] = told_now(&state, &now);
    state["sent"]["cid"] = cid.into();
    save_state(&path, &state);
    format!("\n\n{note}")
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
    let all = list(&super::current(data), "jobs");
    let now = known(data, &all);
    let Some(mut state) = load_state(&path) else {
        return String::new();
    };
    let _ = reconcile(data, sid, &mut state);
    if knows(&state, &now) {
        return String::new();
    }
    save_state(&path, &told_now(&state, &now));
    format!("\n\n{}", diff_note(data, &state, &now, &all))
}

/// Daemon pass: whenever `routing.json` changed, gives each running turn the effort caps, and for
/// that or an extension turned on, steers a concise update into any currently running lead
/// session's open turn (`priority: "next"` / `turn/steer` / `/synthetic`).
pub fn pass(data: &Path, rows: &BTreeMap<String, Value>) {
    jobs::scores::maybe_refresh(data);
    settle(data);
    let (cur, all) = (file_stamp(data), told_stamp(data));
    if all == 0 {
        return;
    }
    let mut targets = vec![];
    {
        let mut seen = CHECKED.lock().unwrap();
        let map = seen.get_or_insert_with(BTreeMap::new);
        map.retain(|id, _| rows.contains_key(id));
        if let Some(capped) = CAPPED.lock().unwrap().as_mut() {
            capped.retain(|id, _| rows.contains_key(id));
        }
        for (id, row) in rows {
            let archived = !matches!(row["archived"], Value::Null | Value::Bool(false));
            if archived || row["state"] != "working" {
                continue;
            }
            if map.get(id).copied() == Some(all) {
                continue;
            }
            targets.push((id.clone(), row["worker"].is_null()));
        }
    }
    for (sid, lead) in targets {
        let Some(going) = crate::control::enter(&SYNCING, sid.clone()) else {
            continue;
        };
        let data = data.to_path_buf();
        thread::spawn(move || {
            let _going = going;
            let had = (CAPPED.lock().unwrap().as_ref()).and_then(|m| m.get(&sid).copied());
            let capped = cur == 0 || had == Some(cur) || recap(&data, &sid);
            if capped {
                let mut seen = CAPPED.lock().unwrap();
                seen.get_or_insert_with(BTreeMap::new)
                    .insert(sid.clone(), cur);
            }
            let told = !lead || steer_one(&data, &sid);
            if capped && told {
                let mut seen = CHECKED.lock().unwrap();
                seen.get_or_insert_with(BTreeMap::new)
                    .insert(sid.clone(), all);
            }
        });
    }
}

/// Gives `sid`'s running turn the rules' effort caps now, or its own effort back once a cap is
/// removed, its work going on: as `control::level` gives it a level. True once asked, or where there
/// is nothing to ask; a barred model is refused at its next turn start, as is all an agent can't
/// change mid-turn.
fn recap(data: &Path, sid: &str) -> bool {
    let dir = core::session_dir(data, sid);
    let Ok(_one) = crate::control::held_level(&dir) else {
        return true;
    };
    let Ok(mut spec) = core::load(data, sid) else {
        return true;
    };
    let Ok(mut f) = core::fold(&dir, true) else {
        return false;
    };
    let Some(backend) = f.fold.turn.as_ref().map(|t| t.backend.clone()) else {
        return true;
    };
    // Still launching: asked again once its child is there.
    let Some(given) = f.fold.given.as_ref() else {
        return false;
    };
    let Ok(ping) = owner::call(data, sid, json!({"op": "ping"})) else {
        return false;
    };
    if !ping["child"].is_number() {
        return false;
    }
    // Only the caps change: it stays on the level it runs with.
    if let Some(level) = given["level"].as_str() {
        spec.level = Some(level.into());
    }
    let mut spec = core::Ready::from(&spec);
    spec.rules = Some(launch);
    // With nothing picked since, the effort it started with is its own: `relevel` reads only a pick's.
    let run = core::as_run(&spec, &f.fold, &backend, None);
    if let (Some(model), Some(effort)) = (run.model.clone(), run.effort.clone()) {
        f.fold.models.insert(backend.clone(), model);
        f.fold.efforts.insert(backend, effort);
    }
    let child = Some(ping["spawn"].as_u64().unwrap_or(0));
    let call = |req| owner::call(data, sid, req);
    let cid = format!("rt-{}", &system::uuid()[..8]);
    // Not taken, the next message restarts it on them.
    let _ = core::relevel(&spec, &f.fold, child, &call, &cid);
    true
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
    // Read saved jobs without the agents' models so daemon ticks never probe provider CLIs.
    let saved = super::read(&data.join(FILE));
    // A job without its mode yet has it from `current`, or who picked its model would flip.
    let moded = |a: &Vec<Value>| !a.is_empty() && a.iter().all(|j| j["mode"].is_string());
    let all = match saved["jobs"].as_array().is_some_and(moded) {
        true => jobs::all(&saved, &[]),
        false => list(&super::current(data), "jobs"),
    };
    let now = known(data, &all);
    if in_flight && knows(&state["sent"], &now) {
        return true;
    }
    if knows(&state, &now) {
        save_state(&path, &state);
        return true;
    }
    let cid = format!("rt-{}", &system::uuid()[..8]);
    let note = diff_note(data, &state, &now, &all);
    let reply =
        crate::control::steer_turn(data, &spec, &note, &Value::Null, &cid, "system", "next");
    match reply {
        Ok(v) if v["ok"] == true => {
            state["sent"] = told_now(&state, &now);
            state["sent"]["cid"] = cid.into();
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
