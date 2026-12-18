//! Usage kept per account and window [D28, D41, D2039]: `usage.json` in the data folder, keyed
//! `<agent>/<account>` ("" the computer's login) as `accounts.json`'s `limited` is, from each
//! check's read and each run's reports, so Providers, the sidebar's Usage, the picker and routing
//! read one source. Nothing here names a provider [D43].

use crate::accounts;
use brigadier_core::{self as core, adapters::Check, adapters::Limit};
use brigadier_frames::log::now_ms;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io;
use std::path::Path;
use std::sync::Mutex;

mod keep;
pub use keep::pass as keep;

/// A sample older than this says nothing of now (proposed).
pub(crate) const STALE_MS: u64 = 60 * 60 * 1000;

#[derive(Serialize, Deserialize, Clone)]
pub(crate) struct Window {
    /// "5-hour", "Weekly", "Weekly · Opus": the words D28 already uses.
    pub name: String,
    /// The window's length, where its CLI says.
    pub minutes: Option<u64>,
    /// Model ids this window meters; None = every model of the agent.
    pub models: Option<Vec<String>>,
    /// Whole percent; None = unknown.
    pub used: Option<u32>,
    /// Unix ms, where said.
    pub resets: Option<u64>,
    /// When this sample was read (Unix ms).
    pub at: u64,
    /// Since when its reading is known newer (`since`); none: `at`.
    #[serde(default)]
    pub since: Option<u64>,
    /// When a reading with room replaced a full one before its reset: a limit reset early.
    #[serde(default)]
    pub freed: Option<u64>,
}

pub(crate) fn key(agent: &str, account: &str) -> String {
    format!("{agent}/{account}")
}

/// The email an account's last check read, from `load`'s map.
pub(crate) fn email<'a>(v: &'a Value, agent: &str, account: &str) -> Option<&'a str> {
    v[key(agent, account)]["email"]
        .as_str()
        .filter(|e| !e.is_empty())
}

/// Each account's entry: `{signed_in, usable, email, windows}`, the first three as its last check
/// said.
pub(crate) fn load(data: &Path) -> Value {
    fs::read(data.join("usage.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_else(|| json!({}))
}

fn windows(entry: &Value) -> Vec<Window> {
    serde_json::from_value(entry["windows"].clone()).unwrap_or_default()
}

/// `of` on an already-loaded `usage.json` map at timestamp `now`.
pub(crate) fn of_in(u: &Value, agent: &str, account: &str, now: u64) -> Vec<Window> {
    let mut found = windows(&u[key(agent, account)]);
    for w in &mut found {
        if w.resets
            .map_or(now.saturating_sub(w.at) > STALE_MS, |r| r <= now)
        {
            w.used = None;
        }
    }
    found
}

/// The last sample of each window of one account; `account` "" = the computer's login. A window
/// whose reset has passed, or with no reset said and a sample older than `STALE_MS`, is unknown
/// until a fresh report: never kept as exhausted past its reset, never assumed full. A sample
/// whose reset is ahead holds until a newer one.
pub(crate) fn of(data: &Path, agent: &str, account: &str) -> Vec<Window> {
    of_in(&load(data), agent, account, now_ms())
}

/// When an account at its limit frees for `model`, by its kept samples: the latest reset after
/// `since` of the windows it used up, passed already or not, so a reset gone by before anyone
/// asked still frees it; none where no sample says [D74].
pub(crate) fn frees(
    data: &Path,
    agent: &str,
    account: &str,
    model: &str,
    since: u64,
) -> Option<u64> {
    (windows(&load(data)[key(agent, account)]).into_iter())
        .filter(|w| w.used.is_some_and(|u| u >= 100))
        .filter(|w| (w.models.as_ref()).is_none_or(|m| m.iter().any(|x| x == model)))
        .filter_map(|w| w.resets)
        .filter(|&r| r > since)
        .max()
}

/// Whether a reading says `account`'s limit hit at `since` has reset for `model`, with no full
/// window kept to say when: each of the model's windows read since has room, and one began since
/// or was freed early since. Whichever ran out has renewed: the reading's word, not a guess [D74, D182].
pub(crate) fn renewed(data: &Path, agent: &str, account: &str, model: &str, since: u64) -> bool {
    let windows: Vec<_> = (of(data, agent, account).into_iter())
        .filter(|w| (w.models.as_ref()).is_none_or(|m| m.iter().any(|x| x == model)))
        .collect();
    let room = |w: &Window| w.at > since && w.used.is_some_and(|u| u < 100);
    let begun = |w: &Window| {
        (w.resets.zip(w.minutes)).is_some_and(|(r, m)| r.saturating_sub(m * 60_000) > since)
            || w.freed.is_some_and(|f| f > since)
    };
    !windows.is_empty() && windows.iter().all(room) && windows.iter().any(begun)
}

/// `usable` on an already-loaded `usage.json` map.
pub(crate) fn usable_in(u: &Value, agent: &str, account: &str) -> Option<bool> {
    u[key(agent, account)]["usable"].as_bool()
}

/// Whether an account's last check found work can run on it (`accounts::usable`); None before.
pub(crate) fn usable(data: &Path, agent: &str, account: &str) -> Option<bool> {
    usable_in(&load(data), agent, account)
}

/// The same word only when read within `STALE_MS`; older, or with no time kept, None [C97].
pub(crate) fn usable_lately(data: &Path, agent: &str, account: &str) -> Option<bool> {
    let e = &load(data)[key(agent, account)];
    let at = e["usable_at"].as_u64()?;
    (now_ms().saturating_sub(at) <= STALE_MS)
        .then(|| e["usable"].as_bool())
        .flatten()
}

/// Since when each of a check's readings is known newer, and what it read kept as the entry's
/// `seen` for the next check. A CLI may answer a check from a snapshot of its own while its usage
/// request fails, so the check's time alone doesn't make a reading newer than a run's report: one
/// that changed was read after the last check that read usage, one that didn't since whenever
/// that one was. Never by which reads more: use can drop inside a window (a limit reset early, a
/// plan changed).
fn since(entry: &mut Value, limits: &[Limit], at: u64) -> Vec<u64> {
    let was = entry["seen"].take();
    let last = was["at"].as_u64().unwrap_or(0);
    let mut read = json!({});
    let found = (limits.iter())
        .map(|l| {
            let w = &was["read"][&l.name];
            let same = w["used"] == l.used && w["resets"] == json!(l.resets);
            let since = if same {
                w["since"].as_u64().unwrap_or(last)
            } else {
                at
            };
            read[&l.name] = json!({"used": l.used, "resets": l.resets, "since": since});
            since
        })
        .collect();
    entry["seen"] = json!({"at": at, "read": read});
    found
}

/// Who a check found: signed in, email, usable, organisation.
type Who<'a> = (Option<bool>, Option<&'a str>, bool, Option<&'a str>);

/// Keeps a sample read at `at`: each window replaces the one of its name unless that one is known
/// newer (a run's report since its time, a check's reading by `since`), and a check's whole list
/// all but those; `who` (signed in, email, usable, organisation) where a check said it; the windows
/// of each entry on the same login too. One writer at a time, across processes.
fn record(
    data: &Path,
    agent: &str,
    account: &str,
    limits: Option<&[Limit]>,
    at: u64,
    who: Option<Who>,
    check_json: Option<&Value>,
) -> io::Result<()> {
    let _lock = locked(data)?;
    // A late read of an account removed meanwhile doesn't bring its entry back [C40].
    if core::gone(data, account) {
        return Ok(());
    }
    let mut v = load(data);
    let entry = &mut v[key(agent, account)];
    // A check naming another login than the kept one, by email or organisation as `same_login`
    // tells them: the kept windows were that login's. An organisation one side doesn't name
    // changes nothing.
    let other = who.is_some_and(|(_, email, _, org)| {
        let kept = entry.get("org").unwrap_or(&entry["check"]["org"]).as_str();
        let mail = |e: &str| !(entry["email"].as_str()).is_some_and(|k| k.eq_ignore_ascii_case(e));
        let moved = org.zip(kept).is_some_and(|(o, k)| o != k);
        email.is_some_and(mail) || (email.is_some() && moved)
    });
    // Nothing of that login's stays, whether or not this check read usage.
    if other {
        (entry["windows"], entry["seen"]) = (json!([]), Value::Null);
    }
    let since = match (limits, who) {
        (Some(l), Some(_)) => since(entry, l, at),
        (Some(l), None) => vec![at; l.len()],
        (None, _) => vec![],
    };
    if let Some((signed_in, email, usable, org)) = who {
        entry["signed_in"] = signed_in.into();
        // Its organisation with its email, so a sample shared below goes by who read it now.
        entry["org"] = org.into();
        // A login gone (expired, revoked) keeps who it was, so its row still says which to sign in again;
        // one signed in is who it says, none when it names nobody (an API key).
        if email.is_some() || signed_in == Some(true) {
            entry["email"] = email.into();
        }
        // Signed in once: a later Cancel of its sign-in never takes it for an abandoned add.
        if signed_in == Some(true) {
            entry["ever"] = true.into();
        }
        entry["usable"] = usable.into();
        // When it was read: an old word is unknown to placement, which checks again [C97].
        entry["usable_at"] = at.into();
    }
    if let Some(check_json) = check_json {
        entry["check"] = check_json.clone();
    }
    if let Some(limits) = limits {
        let whole = who.is_some();
        merge(entry, limits, &since, at, whole);
        // One login under two homes reads as one, a linked one too: its twins take the same sample.
        for id in twins(&accounts::load(data), &v, agent, account) {
            // Never emptied by what one home's cache lacks: it only gains windows.
            merge(&mut v[key(agent, &id)], limits, &since, at, false);
        }
    }
    core::write_atomic(&data.join("usage.json"), v.to_string().as_bytes())
}

/// Whether two entries of an agent are one login under two managed/default homes (same email and
/// organisation, neither a linked external profile whose folder differs).
pub(crate) fn same_login(data: &Path, v: &Value, agent: &str, x: &str, y: &str) -> bool {
    let linked = |id: &str| core::account::external_home(data, id).is_some();
    x == y || (!linked(x) && !linked(y) && one_quota(v, agent, x, y))
}

/// `agent`'s other entries on `id`'s quota: a removed login's too, its limits still hold [#1056].
pub(crate) fn twins(v: &Value, u: &Value, agent: &str, id: &str) -> Vec<String> {
    let all = accounts::accounts_of(&json!({"accounts": v["accounts"]}), agent);
    let twin = |x: &String| x != id && one_quota(u, agent, x, id);
    all.into_iter().map(|(x, _)| x).filter(twin).collect()
}

/// Whether two entries draw on one quota: same email and organisation, a linked one's too [#1056].
pub(crate) fn one_quota(v: &Value, agent: &str, x: &str, y: &str) -> bool {
    let who = |id: &str| {
        let e = &v[key(agent, id)];
        let email = e["email"].as_str().filter(|_| e["signed_in"] == true)?;
        let org = (e.get("org").filter(|o| !o.is_null())).unwrap_or(&e["check"]["org"]);
        Some((email.to_lowercase(), org.clone()))
    };
    x == y || who(x).is_some_and(|w| who(y) == Some(w))
}

/// Merges a sample read at `at` into one entry's windows by `record`'s rule, each of `limits` known
/// newer since its `since`. A kept window gives way to the same reading again (which takes its new
/// time), once its reset has passed, to a reading known newer, and after `STALE_MS` unread: no
/// sample outlives what checks read for longer.
fn merge(entry: &mut Value, limits: &[Limit], since: &[u64], at: u64, whole: bool) {
    let mut kept = windows(entry);
    let now = now_ms();
    // What each window replaced hands on: since when, freed when, and its time.
    let mut handed: BTreeMap<String, (u64, Option<u64>, u64)> = BTreeMap::new();
    kept.retain_mut(|w| {
        let Some(i) = limits.iter().position(|l| l.name == w.name) else {
            return !whole || w.at > at;
        };
        let (l, known) = (&limits[i], w.since.unwrap_or(w.at));
        let passed = w.resets.is_some_and(|r| r <= now);
        let same = (w.used, w.resets) == (Some(l.used), l.resets);
        if !(passed || same || since[i] >= known || w.at + STALE_MS < at) {
            // Kept over a check's older reading, it still meters the models that check lists now.
            if whole {
                w.models = l.models.clone();
            }
            return true;
        }
        let freed = match w.used {
            _ if passed => None,
            Some(u) if u >= 100 && l.used < 100 => Some(at),
            _ => w.freed,
        };
        let known = if same { known.max(since[i]) } else { since[i] };
        let at = if same { at.max(w.at) } else { at };
        handed.insert(w.name.clone(), (known, freed, at));
        false
    });
    let fresh: Vec<Window> = (limits.iter().zip(since))
        .filter(|(l, _)| !kept.iter().any(|w| w.name == l.name))
        .map(|(l, s)| {
            let (since, freed, at) = handed.remove(&l.name).unwrap_or((*s, None, at));
            Window {
                name: l.name.clone(),
                minutes: l.minutes,
                models: l.models.clone(),
                used: Some(l.used),
                resets: l.resets,
                at,
                since: Some(since),
                freed,
            }
        })
        .collect();
    kept.extend(fresh);
    // The shortest window first, one that meters some models after the one for all.
    kept.sort_by_key(|w| (w.minutes.unwrap_or(u64::MAX), w.models.is_some()));
    entry["windows"] = json!(kept);
}

/// Under `usage.lock`, which every write of usage.json takes, across processes.
fn locked(data: &Path) -> io::Result<File> {
    fs::create_dir_all(data)?;
    let lock = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(data.join("usage.lock"))?;
    lock.lock()?;
    Ok(lock)
}

/// When the accounts as kept last changed: the newest of `usage.json`'s, `accounts.json`'s,
/// `settings.json`'s (an agent turned off) and `agents/`'s (a card saved, written by a rename) writes,
/// in ms; 0 before any.
pub fn stamp(data: &Path) -> u64 {
    let at = |f: &str| {
        let t = fs::metadata(data.join(f)).and_then(|m| m.modified()).ok()?;
        Some(t.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64)
    };
    ["usage.json", "accounts.json", "settings.json", "agents"]
        .into_iter()
        .filter_map(at)
        .max()
        .unwrap_or(0)
}

/// Drops a removed account's entry [C40].
pub(crate) fn forget(data: &Path, agent: &str, account: &str) -> io::Result<()> {
    let _lock = locked(data)?;
    let mut v = load(data);
    if v.as_object_mut()
        .and_then(|o| o.remove(&key(agent, account)))
        .is_some()
    {
        core::write_atomic(&data.join("usage.json"), v.to_string().as_bytes())?;
    }
    Ok(())
}

/// Keeps an account's whole check as Providers shows it, for a read that probes nothing [D30].
pub(crate) fn keep_check(data: &Path, agent: &str, account: &str, check: &Value) -> io::Result<()> {
    let _lock = locked(data)?;
    if core::gone(data, account) {
        return Ok(());
    }
    let mut v = load(data);
    v[key(agent, account)]["check"] = check.clone();
    core::write_atomic(&data.join("usage.json"), v.to_string().as_bytes())
}

/// An account's last check kept, with who its newest check of any kind said (the agents' check
/// reads the login too) and its limits as known now.
pub(crate) fn last_check(data: &Path, agent: &str, account: &str) -> Value {
    let e = &load(data)[key(agent, account)];
    let mut c = match e["check"].is_object() {
        true => e["check"].clone(),
        false => json!({"installed": true}),
    };
    for k in ["signed_in", "email"]
        .into_iter()
        .filter(|k| !e[k].is_null())
    {
        c[k] = e[k].clone();
    }
    with_known(data, agent, account, c)
}

/// `c` with the account's limits known now: an unknown one draws as not read yet; signed out, none,
/// as the model list says.
pub(crate) fn with_known(data: &Path, agent: &str, account: &str, mut c: Value) -> Value {
    if c["signed_in"] == false {
        c["usage"] = Value::Null;
        if c["email"].is_null() {
            c["email"] = load(data)[key(agent, account)]["email"].clone();
        }
        return c;
    }
    let known: Vec<_> = (of(data, agent, account).into_iter())
        .filter(|w| w.used.is_some())
        .collect();
    c["usage"] = limits(&known);
    c
}

/// Keeps what a check on one account read: who, its limits, and optionally its full check JSON in
/// one atomic `usage.json` write.
pub(crate) fn record_check(
    data: &Path,
    agent: &str,
    account: &str,
    c: &Check,
    check_json: Option<&Value>,
) {
    let usable = c.signed_in == Some(true)
        && core::adapters::get(agent).is_some_and(|a| accounts::kept_apart(a, account, &c.how));
    let who = Some((
        c.signed_in,
        c.who.email.as_deref(),
        usable,
        c.who.org.as_deref(),
    ));
    if let Err(e) = record(
        data,
        agent,
        account,
        c.usage.as_deref(),
        now_ms(),
        who,
        check_json,
    ) {
        eprintln!("brigadier: usage of {agent}/{account} not kept: {e}");
    }
}

pub(crate) fn checked(data: &Path, agent: &str, account: &str, c: &Check) {
    record_check(data, agent, account, c, None);
}

/// The UI's limits: `[{name, used, resets, at, scoped}]`, `used` null when unknown.
pub(crate) fn limits(windows: &[Window]) -> Value {
    (windows.iter())
        .map(|w| json!({"name": w.name, "used": w.used, "resets": w.resets, "at": w.at, "scoped": w.models.is_some()}))
        .collect()
}

/// An agent's usage for its picker group: each signed-in account in Providers' order, named as
/// Providers names it [D24], with its limits; null when no account is known signed in.
pub(crate) fn of_agent(data: &Path, agent: &str) -> Value {
    let v = load(data);
    let rows = accounts::accounts_of(&accounts::load(data), agent);
    // The computer's login signed in to an account also added: one entry, matching `accounts/list.rs`
    // (same email + org, never a linked external profile).
    let twin = |id: &str| {
        id.is_empty()
            && (rows.iter()).any(|(x, _)| !x.is_empty() && same_login(data, &v, agent, "", x))
    };
    let found: Vec<Value> = (rows.iter())
        .filter(|(id, _)| v[key(agent, id)]["signed_in"] == true && !twin(id))
        .map(|(id, given)| {
            let email = v[key(agent, id)]["email"].as_str();
            let name = match (given.as_str(), email) {
                (g, e) if !g.is_empty() && Some(g) != e => g,
                (_, Some(e)) => e,
                _ if id.is_empty() => "Default CLI login",
                _ => "Added account",
            };
            json!({"account": id, "name": name, "limits": limits(&of(data, agent, id))})
        })
        .collect();
    match found.is_empty() {
        true => Value::Null,
        false => found.into(),
    }
}

/// Sessions' newest run reports, by the sample time each was last kept at.
static KEPT: Mutex<BTreeMap<String, u64>> = Mutex::new(BTreeMap::new());

/// Keeps each session's newest run report on the account it ran on, once each [D2039].
pub fn pass(data: &Path, rows: &BTreeMap<String, Value>) {
    let mut kept = KEPT.lock().unwrap();
    kept.retain(|id, _| rows.contains_key(id));
    for (id, row) in rows {
        let l = &row["limits"];
        let Some(at) = l["at"].as_u64().filter(|at| kept.get(id) != Some(at)) else {
            continue;
        };
        let found: Vec<Limit> = serde_json::from_value(l["limits"].clone()).unwrap_or_default();
        let (agent, account) = (
            l["backend"].as_str().unwrap_or(""),
            l["account"].as_str().unwrap_or(""),
        );
        match record(data, agent, account, Some(&found), at, None, None) {
            Ok(()) => drop(kept.insert(id.clone(), at)),
            Err(e) => eprintln!("brigadierd: usage of {agent}/{account} not kept: {e}"),
        }
    }
}
