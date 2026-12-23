use super::lock;
use brigadier_frames::log;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant};

/// Moves a session at its limit on by itself, only where the user turned that on [D51]. Off costs
/// one small read a pass while a session is at its limit, and does nothing else. The switch runs off this loop; the host and
/// the limit's fixed cid keep it to one, whoever else acts on the same limit.
pub fn auto_switch(data: &Path, rows: &BTreeMap<String, Value>, seen: &mut HashMap<String, Value>) {
    seen.retain(|id, _| rows.contains_key(id));
    lock(&SETTLED).retain(|id, _| rows.contains_key(id));
    let mut settings = None; // read once a pass, and only with a session at its limit
    for (id, row) in rows {
        let Some(why) = switchable(row) else {
            // Its attempt is over too: a retry still asleep finds no row to switch on waking.
            seen.remove(id);
            lock(&SETTLED).remove(id);
            continue;
        };
        let settings = settings.get_or_insert_with(|| brigadier::switch_settings(data));
        // Asked again at a new limit or a settings change; a failure's own note isn't one.
        let at = key(row, settings);
        if seen.get(id) == Some(&at) {
            continue;
        }
        seen.insert(id.clone(), at.clone());
        if !moves(data, row, why) {
            continue;
        }
        // This attempt is the row's now, whatever an earlier one still running ends with; its row
        // goes out again with the hold, also when nothing in it changed (a settings change).
        let n = ATTEMPTS.fetch_add(1, Ordering::Relaxed);
        lock(&SETTLED).insert(id.clone(), (n, at.clone(), None));
        redo(id);
        let (data, id) = (data.to_path_buf(), id.clone());
        thread::spawn(move || {
            let settle = |ok| {
                let mut settled = lock(&SETTLED);
                let Some(e) = settled.get_mut(&id).filter(|e| e.0 == n) else {
                    return false;
                };
                e.2 = ok;
                redo(&id);
                true
            };
            let (mut tries, mut waits) = (0, 0);
            loop {
                // The last try tells its failure on the limit's row; earlier ones go again quietly.
                let last = tries == RETRIES;
                let args = ["switch", &id, "--auto", if last { "" } else { "--retry" }];
                let r = brigadier::run(&data, &args.map(String::from));
                if r.as_ref().is_ok_and(|r| r["ok"] == true) {
                    settle(Some(true));
                    return;
                }
                match &r {
                    Ok(r) => eprintln!("brigadierd: switch {id}: {}", r["error"]),
                    Err(e) => eprintln!("brigadierd: switch {id}: {e}"),
                }
                // A host that didn't answer, a log that moved or a stop that left work: a while
                // later, the row still switching. No room: told, and tried again once the soonest
                // target out of room frees, a few times at most.
                let quiet = !last && brigadier::retryable(&r);
                let wait = match &r {
                    _ if quiet => Some(15 << tries),
                    Ok(r) if r["error"] == "no_target" && waits < WAITS => {
                        let now = log::now_ms(); // a reset already past is no wait
                        (r["until"].as_u64())
                            .filter(|&at| at > now)
                            .map(|at| (at - now) / 1000 + 60)
                    }
                    _ => None,
                };
                if !settle((!quiet).then_some(false)) {
                    return;
                }
                let Some(wait) = wait else { return };
                match quiet {
                    true => tries += 1,
                    false => (tries, waits) = (0, waits + 1),
                }
                // Sleep against the wall clock in short steps so macOS sleep doesn't miss a reset
                // and a superseded attempt exits promptly.
                let until_ms = log::now_ms().saturating_add(wait.saturating_mul(1000));
                while log::now_ms() < until_ms {
                    if !lock(&SETTLED).get(&id).is_some_and(|e| e.0 == n) {
                        return;
                    }
                    let left_ms = until_ms.saturating_sub(log::now_ms());
                    thread::sleep(Duration::from_millis(left_ms.min(30_000)));
                }
                // Switching again, unless a newer attempt owns the row now: that one decides.
                if !settle(None) {
                    return;
                }
            }
        });
    }
}

/// Why a row's limit could move on: a worker's only at its usage limit, by its own routing row
/// whatever the session settings [D2037, D2041]; nothing else moves it.
fn switchable(row: &Value) -> Option<&str> {
    let w = &row["worker"];
    // An archived session moves on only once restored; a reviewer's limit is its end, and a held
    // worker waits on the user's call: never moved [D3026, D2028].
    let archived = !matches!(row["archived"], Value::Null | Value::Bool(false));
    let held = !w["reviews"].is_null() || !w["due"].is_null() || row["state"] == "waiting_answer";
    (row["switchable"].as_str())
        .filter(|s| !archived && (w.is_null() || *s == "unresumable" || (*s == "limited" && !held)))
}

/// Whether the daemon's own move of session `id` is under way: what's queued for it waits on that.
pub fn going(id: &str) -> bool {
    lock(&SETTLED).get(id).is_some_and(|e| e.2.is_none())
}

/// Whether the daemon moves this limit on itself.
fn moves(data: &Path, row: &Value, why: &str) -> bool {
    // The account its limit came on, read only where nothing cheaper says yes.
    let on = || {
        let dir = brigadier_core::session_dir(data, row["id"].as_str().unwrap_or(""));
        brigadier_core::fold(&dir, true)
            .ok()
            .and_then(|f| f.fold.limit_on)
    };
    let backend = row["backend"].as_str().unwrap_or("");
    // The user's waiting pick moves it whatever the settings.
    !row["worker"].is_null()
        || !row["picked"].is_null()
        || brigadier::wants(data, backend, why, None)
        || brigadier::wants(data, backend, why, on().as_deref())
}

/// One limit as `auto_switch` looks at it: its turn's end, the switching settings, the user's
/// waiting pick and, for a worker, whether a message waits for it: a fix turn's limit never moves it, a send past that
/// does, as any worker's limit [D3026].
fn key(row: &Value, settings: &Value) -> Value {
    let items = row["queue"]["items"].as_array();
    let waits = !row["worker"].is_null() && items.is_some_and(|i| !i.is_empty());
    json!([row["finished"], settings, waits, row["picked"]])
}

/// Each session's latest automatic switch: its number, its key, and once it settled whether it
/// moved on.
static SETTLED: Mutex<BTreeMap<String, Attempt>> = Mutex::new(BTreeMap::new());

/// Evicts a deleted session from the switch retry tracker.
pub(super) fn evict(id: &str) {
    lock(&SETTLED).remove(id);
}
type Attempt = (u64, Value, Option<bool>);
static ATTEMPTS: AtomicU64 = AtomicU64::new(0);
/// Quiet tries again of a switch that may go another time, 15 s, 30 s, then 60 s apart (proposed).
const RETRIES: u32 = 3;
/// How often one with no target waits for the soonest to free (proposed).
const WAITS: u32 = 3;
/// Sessions whose automatic switch started or failed since the loop last asked: their rows go out again.
static AGAIN: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// The sessions whose automatic switch started or failed, or whose rebirth failed, since the last
/// call, for the next pass to look at again: neither a settings change nor a refusal that writes
/// nothing to the log changes their rows.
pub fn again() -> Vec<String> {
    std::mem::take(&mut *lock(&AGAIN))
}

/// Marks `id` to look at again, and wakes the loop to.
fn redo(id: &str) {
    lock(&AGAIN).push(id.into());
    brigadier::queue::wake::now();
}

/// What the daemon's switches and rebirths add to a pass's rows.
pub struct Hooks<'a> {
    data: &'a Path,
    /// The switching settings, read once a pass and only with a session at its limit.
    settings: Option<Value>,
}

impl<'a> Hooks<'a> {
    pub fn new(data: &'a Path) -> Self {
        Hooks {
            data,
            settings: None,
        }
    }
}

impl brigadier::index::Hooks for Hooks<'_> {
    fn switching(&mut self, row: &Value) -> bool {
        holds(self.data, row, &mut self.settings)
    }
    fn rebirth_failed(&self, id: &str) -> bool {
        rebirth_failed(id)
    }
}

/// While the daemon's own switch of a limit is due or under way, its row says so and stays
/// working, and its "stopped with an error" notice waits: told once if the switch fails, never if
/// the work goes on (proposed) [C6, D51]. A question or a sign-in still goes out [D2028].
pub fn holds(data: &Path, row: &Value, settings: &mut Option<Value>) -> bool {
    let Some(why) = switchable(row) else {
        return false;
    };
    if !moves(data, row, why) {
        return false;
    }
    let settings = settings.get_or_insert_with(|| brigadier::switch_settings(data));
    let id = row["id"].as_str().unwrap_or("");
    let settled = lock(&SETTLED).get(id).cloned();
    !settled.is_some_and(|(_, at, ok)| ok == Some(false) && at == key(row, settings))
}

/// Whether a message for `row`'s session waits for that switch: sent now, the agent at its limit
/// would take it and the switch give up. By its log, which `row` can be a beat behind.
pub fn due(data: &Path, row: &Value) -> bool {
    let dir = brigadier_core::session_dir(data, row["id"].as_str().unwrap_or(""));
    let Ok(f) = brigadier_core::fold(&dir, true) else {
        return false;
    };
    let Some(sw) = brigadier_core::fold::switchable(&f.fold) else {
        return false;
    };
    let mut row = row.clone();
    row["switchable"] = sw.into();
    row["finished"] = f.fold.finished.into();
    if !f.fold.backend.is_empty() {
        row["backend"] = f.fold.backend.clone().into();
    }
    holds(data, &row, &mut None)
}

/// Whether session `id`'s last rebirth failed and waits before its next try.
pub fn rebirth_failed(id: &str) -> bool {
    (lock(&FAILS).get(id)).is_some_and(|(_, _, at)| Instant::now() < *at)
}

/// Sessions with a rebirth under way in this daemon: one each at a time.
static REBIRTHS: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
/// Sessions whose last rebirth tries failed: its rebirth kind, how many in a row, and when the next may run.
static FAILS: Mutex<BTreeMap<String, (String, u32, Instant)>> = Mutex::new(BTreeMap::new());

/// Starts each rebirth Rust found due [D88, D108]: a last turn ended past its threshold, or one its
/// window refused. Its fixed command id keeps a repeat or a racing pass to one.
pub fn rebirth(data: &Path, rows: &BTreeMap<String, Value>) {
    // A renewal after a turn's end leaves a waiting message to start the fresh conversation [D10].
    let waits = |r: &Value| {
        r["queue"]["items"]
            .as_array()
            .is_some_and(|i| !i.is_empty())
            && r["queue"]["paused"] != true
    };
    // An archived session renews once restored, as its limit moves on.
    let archived = |r: &Value| !matches!(r["archived"], Value::Null | Value::Bool(false));
    let due = |r: &Value| {
        !r["rebirth"].is_null() && !archived(r) && !(r["rebirth"] == "renew" && waits(r))
    };
    // A stricter level ("switch") clears an earlier renew/cut backoff so its first try never waits [D17],
    // while repeated failures of the same kind still back off.
    lock(&FAILS).retain(|id, (k, _, _)| {
        rows.get(id)
            .is_some_and(|r| due(r) && r["rebirth"] == k.as_str())
    });
    for (id, row) in rows.iter().filter(|(_, r)| due(r)) {
        if rebirth_failed(id) || !lock(&REBIRTHS).insert(id.clone()) {
            continue;
        }
        let kind = row["rebirth"].as_str().unwrap_or("").to_string();
        let (data, id) = (data.to_path_buf(), id.clone());
        thread::spawn(move || {
            let why = match brigadier::run(&data, &["rebirth".into(), id.clone()]) {
                Ok(r) if r["ok"] == true || r["error"] == "not_due" => None,
                Ok(r) => Some(r["error"].to_string()),
                Err(e) => Some(e.to_string()),
            };
            // A failed try waits before the next, 15 s doubling to an hour, not a try every pass:
            // a gone folder can't renew till the user acts (proposed).
            if let Some(why) = &why {
                eprintln!("brigadierd: rebirth {id}: {why}");
            }
            let mut fails = lock(&FAILS);
            if why.is_some() {
                let n = fails
                    .get(&id)
                    .filter(|(k, ..)| k == &kind)
                    .map_or(0, |(_, n, _)| n + 1);
                let wait = Duration::from_secs((15 << n.min(8)).min(3600));
                fails.insert(id.clone(), (kind, n, Instant::now() + wait));
                redo(&id); // its row stops holding on it
            } else {
                fails.remove(&id);
            }
            drop(fails);
            lock(&REBIRTHS).remove(&id);
        });
    }
}

/// Sessions waiting in this daemon to resume a turn the network cut, each with the try it waits
/// for: one wait each, for the try its row says is due now.
static RECONNECTS: Mutex<BTreeMap<String, Value>> = Mutex::new(BTreeMap::new());
/// Sessions whose last reconnect tries failed: the try that failed, how many in a row, and when the next may run.
static RECONNECT_FAILS: Mutex<BTreeMap<String, (Value, u32, Instant)>> =
    Mutex::new(BTreeMap::new());

/// Resumes each turn the network cut, once its agent's API answers again [D339]: a wait that
/// doubles each try (15 s, 30 s, 60 s), then a connect to its API's host (its DNS and a route)
/// until one goes through, 5 s apart and doubling to a minute; a host that resolves but hasn't
/// answered in 3 minutes may not be the one its CLI reaches (a proxy, a cloud's own API), so it's
/// tried anyway. One that doesn't resolve means the Mac is offline or asleep: it keeps waiting, a
/// try then would only fail again. A wait whose try is no longer due (another
/// agent, a later try, the session went on) ends, and the row's own starts. Rust sends only the
/// try still due, under its own command id: a repeat finds it logged, a message sent meanwhile
/// made it not due.
pub fn reconnect(data: &Path, rows: &BTreeMap<String, Value>) {
    let archived = |r: &Value| !matches!(r["archived"], Value::Null | Value::Bool(false));
    let eligible = |r: &Value| r["reconnect"].is_object() && !archived(r);
    lock(&RECONNECTS).retain(|id, due| {
        rows.get(id)
            .is_some_and(|r| eligible(r) && r["reconnect"] == *due)
    });
    lock(&RECONNECT_FAILS).retain(|id, (due, ..)| {
        rows.get(id)
            .is_some_and(|r| eligible(r) && r["reconnect"] == *due)
    });
    for (id, row) in rows.iter().filter(|(_, r)| eligible(r)) {
        let due = row["reconnect"].clone();
        let failed = lock(&RECONNECT_FAILS).get(id).cloned();
        if failed
            .as_ref()
            .is_some_and(|(_, _, at)| Instant::now() < *at)
        {
            continue;
        }
        if lock(&RECONNECTS).insert(id.clone(), due.clone()).is_some() {
            continue;
        }
        let retry = failed.is_some();
        let data = data.to_path_buf();
        let id = id.clone();
        thread::spawn(move || {
            let current = || lock(&RECONNECTS).get(&id) == Some(&due);
            if !retry {
                let attempt = due["attempt"].as_u64().unwrap_or(1).clamp(1, 4);
                thread::sleep(Duration::from_secs(15 << (attempt - 1)));
            }
            let (mut wait, mut named) = (5, 0);
            while let Some(h) = due["host"].as_str().filter(|h| current() && !reachable(h)) {
                if h.to_socket_addrs().is_ok() {
                    named += wait;
                }
                if named > 180 {
                    break;
                }
                thread::sleep(Duration::from_secs(wait));
                wait = (wait * 2).min(60);
            }
            if !current() {
                return;
            }
            let why = match brigadier::run(&data, &["reconnect".into(), id.clone()]) {
                Ok(v) if v["ok"] == true || v["error"] == "not_due" => None,
                Ok(v) => Some(v["error"].to_string()),
                Err(e) => Some(e.to_string()),
            };
            // A failed or refused try waits before the next, 15 s doubling to an hour, so a lifted
            // rule or freed trust file resumes on its own without spinning every 15 s.
            if let Some(why) = &why {
                eprintln!("brigadierd: reconnect {id}: {why}");
                if current() {
                    let mut fails = lock(&RECONNECT_FAILS);
                    let n = fails
                        .get(&id)
                        .filter(|(d, ..)| d == &due)
                        .map_or(0, |(_, n, _)| n + 1);
                    let wait = Duration::from_secs((15 << n.min(8)).min(3600));
                    fails.insert(id.clone(), (due.clone(), n, Instant::now() + wait));
                }
            } else {
                let mut fails = lock(&RECONNECT_FAILS);
                if fails.get(&id).is_some_and(|(d, ..)| d == &due) {
                    fails.remove(&id);
                }
            }
            let mut waits = lock(&RECONNECTS);
            if waits.get(&id) == Some(&due) {
                waits.remove(&id);
            }
        });
    }
}

/// Whether `host:port` resolves and one of its addresses takes a connection within 5 s.
fn reachable(host: &str) -> bool {
    let mut addrs = host.to_socket_addrs().into_iter().flatten();
    addrs.any(|a| TcpStream::connect_timeout(&a, Duration::from_secs(5)).is_ok())
}
