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

/// The last sample of each window of one account; `account` "" = the computer's login. A window
/// whose reset has passed, or with no reset said and a sample older than `STALE_MS`, is unknown
/// until a fresh report: never kept as exhausted past its reset, never assumed full. Use only
/// rises inside a window, so a sample whose reset is ahead still holds.
pub(crate) fn of(data: &Path, agent: &str, account: &str) -> Vec<Window> {
    let now = now_ms();
    let mut found = windows(&load(data)[key(agent, account)]);
    for w in &mut found {
        if w.resets
            .map_or(now.saturating_sub(w.at) > STALE_MS, |r| r <= now)
        {
            w.used = None;
        }
    }
    found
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
/// window kept to say when: each of the model's windows read since has room, and one began since.
/// Use only rises inside a window, so whichever ran out has renewed: the reading's word, not a
/// guess [D74, D182].
pub(crate) fn renewed(data: &Path, agent: &str, account: &str, model: &str, since: u64) -> bool {
    let windows: Vec<_> = (of(data, agent, account).into_iter())
        .filter(|w| (w.models.as_ref()).is_none_or(|m| m.iter().any(|x| x == model)))
        .collect();
    let room = |w: &Window| w.at > since && w.used.is_some_and(|u| u < 100);
    let begun = |w: &Window| {
        (w.resets.zip(w.minutes)).is_some_and(|(r, m)| r.saturating_sub(m * 60_000) > since)
    };
    !windows.is_empty() && windows.iter().all(room) && windows.iter().any(begun)
}

/// Whether an account's last check found work can run on it (`accounts::usable`); None before.
pub(crate) fn usable(data: &Path, agent: &str, account: &str) -> Option<bool> {
    load(data)[key(agent, account)]["usable"].as_bool()
}

/// The same word only when read within `STALE_MS`; older, or with no time kept, None [C97].
pub(crate) fn usable_lately(data: &Path, agent: &str, account: &str) -> Option<bool> {
    let e = &load(data)[key(agent, account)];
    let at = e["usable_at"].as_u64()?;
    (now_ms().saturating_sub(at) <= STALE_MS)
        .then(|| e["usable"].as_bool())
        .flatten()
}

/// Resets this close name the same window: each CLI rounds its reset its own way (proposed).
const SAME_WINDOW_MS: u64 = 10 * 60 * 1000;

/// Whether a sample `l` is older than the kept `w` of its name whenever it was read: of an earlier
/// window, or of the same one reading less, since use only rises inside a window; never while `w`'s
/// window has passed, whose next one may reset within the margin. A CLI may answer a check from a
/// cache of its own, so a check's time alone doesn't make it newer than a run's report.
fn behind(l: &Limit, w: &Window, now: u64) -> bool {
    match (l.resets, w.resets, w.used) {
        (Some(new), Some(old), Some(used)) if old > now => {
            new + SAME_WINDOW_MS < old || (new.abs_diff(old) <= SAME_WINDOW_MS && l.used < used)
        }
        _ => false,
    }
}

/// Who a check found: signed in, email, usable, organisation.
type Who<'a> = (Option<bool>, Option<&'a str>, bool, Option<&'a str>);

/// Keeps a sample read at `at`: each window replaces the one of its name unless that one is newer
/// or the sample is `behind` it, and a check's whole list all but those; `who` (signed in, email,
/// usable, organisation) where a check said it; the windows of each entry on the same login too. One writer at a
/// time, across processes.
fn record(
    data: &Path,
    agent: &str,
    account: &str,
    limits: Option<&[Limit]>,
    at: u64,
    who: Option<Who>,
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
    if let Some(limits) = limits {
        let whole = who.is_some();
        merge(entry, limits, at, whole, other);
        // One login under two homes reads as one: its twins take the same sample.
        let ids = accounts::accounts_of(&accounts::load(data), agent);
        let twins: Vec<String> = (ids.into_iter().map(|(id, _)| id))
            .filter(|id| id != account && same_login(&v, agent, id, account))
            .collect();
        for id in twins {
            // Never emptied by what one home's cache lacks: it only gains windows.
            merge(&mut v[key(agent, &id)], limits, at, false, false);
        }
    }
    core::write_atomic(&data.join("usage.json"), v.to_string().as_bytes())
}

/// Whether two entries of an agent are one login under two homes (the computer's login also
/// added here, a profile linked twice): signed in to the same email and organisation, so they
/// share one usage and one limit.
pub(crate) fn same_login(v: &Value, agent: &str, x: &str, y: &str) -> bool {
    let who = |id: &str| {
        let e = &v[key(agent, id)];
        let email = e["email"].as_str().filter(|_| e["signed_in"] == true)?;
        // An entry no check has kept its organisation on yet goes by its last whole check's.
        let org = e.get("org").unwrap_or(&e["check"]["org"]);
        Some((email.to_lowercase(), org.clone()))
    };
    x == y || who(x).is_some_and(|w| who(y) == Some(w))
}

/// Merges a sample read at `at` into one entry's windows by `record`'s rule; `other`: the entry
/// was another login's until this check.
fn merge(entry: &mut Value, limits: &[Limit], at: u64, whole: bool, other: bool) {
    let mut kept = windows(entry);
    let now = now_ms();
    kept.retain_mut(|w| {
        let named = limits.iter().find(|l| l.name == w.name);
        if w.at > at {
            return true;
        }
        match named {
            None => !whole,
            // Kept over a check's older reading, it still meters the models that check lists now.
            Some(l) if !other && behind(l, w, now) => {
                if whole {
                    w.models = l.models.clone();
                }
                true
            }
            Some(_) => false,
        }
    });
    let fresh: Vec<&Limit> = (limits.iter())
        .filter(|l| !kept.iter().any(|w| w.name == l.name))
        .collect();
    kept.extend(fresh.into_iter().map(|l| Window {
        name: l.name.clone(),
        minutes: l.minutes,
        models: l.models.clone(),
        used: Some(l.used),
        resets: l.resets,
        at,
    }));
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

/// Keeps what a check on one account read: who, and its limits where it read them.
pub(crate) fn checked(data: &Path, agent: &str, account: &str, c: &Check) {
    let usable = c.signed_in == Some(true)
        && core::adapters::get(agent).is_some_and(|a| accounts::kept_apart(a, account, &c.how));
    let who = Some((
        c.signed_in,
        c.who.email.as_deref(),
        usable,
        c.who.org.as_deref(),
    ));
    if let Err(e) = record(data, agent, account, c.usage.as_deref(), now_ms(), who) {
        eprintln!("brigadier: usage of {agent}/{account} not kept: {e}");
    }
}

/// The UI's limits: `[{name, used, resets}]`, `used` null when unknown.
pub(crate) fn limits(windows: &[Window]) -> Value {
    (windows.iter())
        .map(|w| json!({"name": w.name, "used": w.used, "resets": w.resets, "at": w.at}))
        .collect()
}

/// An agent's usage for its picker group: each signed-in account in Providers' order, named as
/// Providers names it [D24], with its limits; null when no account is known signed in.
pub(crate) fn of_agent(data: &Path, agent: &str) -> Value {
    let v = load(data);
    let rows = accounts::accounts_of(&accounts::load(data), agent);
    let email = |id: &str| {
        let e = &v[key(agent, id)]["email"];
        e.as_str().map(str::to_lowercase)
    };
    // The computer's login signed in to an account also added: one entry, the added one's.
    let own = email("");
    let twin = |id: &str| {
        id.is_empty()
            && own.is_some()
            && (rows.iter()).any(|(x, _)| {
                !x.is_empty() && email(x) == own && v[key(agent, x)]["signed_in"] == true
            })
    };
    let found: Vec<Value> = (rows.iter())
        .filter(|(id, _)| v[key(agent, id)]["signed_in"] == true && !twin(id))
        .map(|(id, given)| {
            let email = v[key(agent, id)]["email"].as_str();
            let name = match (given.as_str(), email) {
                (g, e) if !g.is_empty() && Some(g) != e => g,
                (_, Some(e)) => e,
                _ if id.is_empty() => "This computer's login",
                _ => "New account",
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
        let Some(at) = l["at"].as_u64() else {
            continue;
        };
        if kept.get(id) == Some(&at) {
            continue;
        }
        let found: Vec<Limit> = serde_json::from_value(l["limits"].clone()).unwrap_or_default();
        let (agent, account) = (
            l["backend"].as_str().unwrap_or(""),
            l["account"].as_str().unwrap_or(""),
        );
        match record(data, agent, account, Some(&found), at, None) {
            Ok(()) => drop(kept.insert(id.clone(), at)),
            Err(e) => eprintln!("brigadierd: usage of {agent}/{account} not kept: {e}"),
        }
    }
}
