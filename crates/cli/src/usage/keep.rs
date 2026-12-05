//! The daemon keeps every account's check current, so Providers, the sidebar's Usage and the
//! picker read `usage.json` at once and are right when they do [D213]. An account is checked again
//! once its last check is old (`IN_USE` for the one new work starts on, which the sidebar shows,
//! and the computer's login, `OTHER` for the rest), a turn on it ended since, or one of its windows reset since: use spent
//! outside Brigadier (the CLI in a terminal) has no event, so only a check finds it. Each agent's
//! own card (installed, signed in, its models: `agents --cached`) is checked again every `OTHER`.

use super::{key, load};
use crate::{accounts, settings};
use brigadier_core::adapters;
use brigadier_frames::log::now_ms;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;

/// How old a check may get before the keeper takes it again (proposed).
const IN_USE: u64 = 60 * 1000;
const OTHER: u64 = 5 * 60 * 1000;

/// One keeper at a time.
static BUSY: AtomicBool = AtomicBool::new(false);
/// When the keeper last checked each account, kept or not: a check that fails isn't asked again
/// at every pass.
static TRIED: Mutex<BTreeMap<String, u64>> = Mutex::new(BTreeMap::new());
/// What the keeper does for an agent.
enum Job {
    /// Its card checked again.
    Card,
    /// An account checked again.
    Check(String),
    /// An account's sign-in that ended well but no screen closed (the phone shows none once it
    /// has): closed and the account settled, as the desktop's close would [D221].
    Settle(String),
}

/// How long an ended sign-in waits for a screen to close it (and show its note) first.
const UNCLOSED: u64 = 30 * 1000;

/// When the keeper last checked each agent's card.
static CARDS: Mutex<BTreeMap<String, u64>> = Mutex::new(BTreeMap::new());

/// Starts a keeper off the pass for the accounts due a check, unless one still runs.
pub fn pass(data: &Path, rows: &BTreeMap<String, Value>) {
    if BUSY.swap(true, Ordering::AcqRel) {
        return;
    }
    let due = due(data, rows, now_ms());
    if due.is_empty() {
        BUSY.store(false, Ordering::Release);
        return;
    }
    let data: PathBuf = data.into();
    thread::spawn(move || {
        let home = adapters::home_path("");
        thread::scope(|s| {
            for (agent, id) in &due {
                let (data, home) = (&data, &home);
                s.spawn(move || {
                    let Ok(a) = accounts::agent(agent) else {
                        return;
                    };
                    match id {
                        Job::Check(id) => {
                            drop(accounts::check(a, data, id, &home.display().to_string()))
                        }
                        Job::Card => drop(crate::setup::agents(data, home, vec![a], false)),
                        Job::Settle(id) if ended_well(data, a, id) => {
                            if crate::setup::close(data, &accounts::sign_in_id(agent, id)).is_ok()
                                && let Err(e) = accounts::settle(data, a, id)
                            {
                                // Its run is gone, so no screen would say: the note does.
                                let _ = accounts::noted(
                                    data,
                                    agent,
                                    &format!("A new account couldn't be settled: {e}"),
                                );
                            }
                        }
                        Job::Settle(_) => {}
                    }
                });
            }
        });
        BUSY.store(false, Ordering::Release);
    });
}

/// Each enabled agent's card and installed agent's accounts that are due, marked tried now, and its
/// sign-ins ended well but left unclosed.
fn due(data: &Path, rows: &BTreeMap<String, Value>, now: u64) -> Vec<(String, Job)> {
    let (kept, list) = (load(data), accounts::load(data));
    // The last turn end on each account.
    let mut ended: HashMap<String, u64> = HashMap::new();
    for row in rows.values() {
        let (agent, id) = (
            row["backend"].as_str().unwrap_or(""),
            row["account"].as_str().unwrap_or(""),
        );
        let at = ended.entry(key(agent, id)).or_default();
        *at = (*at).max(row["finished"].as_u64().unwrap_or(0));
    }
    let (mut tried, mut cards) = (TRIED.lock().unwrap(), CARDS.lock().unwrap());
    let mut due = vec![];
    for a in accounts::agents().filter(|a| settings::enabled(data, a.name())) {
        // A card is checked installed or not, so one removed or installed outside Brigadier shows.
        if now.saturating_sub(cards.get(a.name()).copied().unwrap_or(0)) >= OTHER {
            cards.insert(a.name().to_string(), now);
            due.push((a.name().to_string(), Job::Card));
        }
        if a.exe().is_none() {
            continue;
        }
        let in_use = list["use"][a.name()].as_str().unwrap_or("");
        let ids = match a.accounts() {
            Some(_) => accounts::accounts_of(&list, a.name())
                .into_iter()
                .map(|(id, _)| id)
                .collect(),
            None => vec![String::new()],
        };
        for id in ids {
            // The computer's login too: the terminal changes it (`/login`) with no event to hear.
            let every = if id == in_use || id.is_empty() {
                IN_USE
            } else {
                OTHER
            };
            let k = key(a.name(), &id);
            let s = format!("settle:{k}");
            let e = &kept[&k];
            let last =
                (e["usable_at"].as_u64().unwrap_or(0)).max(tried.get(&k).copied().unwrap_or(0));
            let reset = (e["windows"].as_array().into_iter().flatten())
                .filter_map(|w| w["resets"].as_u64())
                .any(|r| r > last && r <= now);
            if now.saturating_sub(last) >= every
                || ended.get(&k).is_some_and(|&t| t > last)
                || reset
            {
                tried.insert(k, now);
                due.push((a.name().to_string(), Job::Check(id.clone())));
            }
            // Asked of its host off the pass (a ping can wait seconds), at most every `UNCLOSED`.
            if !id.is_empty()
                && unclosed(data, a, &id, now)
                && now.saturating_sub(tried.get(&s).copied().unwrap_or(0)) >= UNCLOSED
            {
                tried.insert(s, now);
                due.push((a.name().to_string(), Job::Settle(id)));
            }
        }
    }
    due
}

/// Whether an account's sign-in is still open with nothing written for `UNCLOSED`: a file's age
/// only, cheap on the pass.
fn unclosed(data: &Path, a: &dyn adapters::Adapter, id: &str, now: u64) -> bool {
    let run = accounts::sign_in_id(a.name(), id);
    let log = brigadier_core::session_dir(data, &run).join("log");
    let Some(at) = fs::metadata(&log).and_then(|m| m.modified()).ok() else {
        return false;
    };
    let at = at
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64);
    now.saturating_sub(at) >= UNCLOSED
}

/// Whether that sign-in ended well, asked of its host (off the pass).
fn ended_well(data: &Path, a: &dyn adapters::Adapter, id: &str) -> bool {
    let state = crate::setup::run_state(data, &accounts::sign_in_id(a.name(), id), Some(a));
    state["running"] == false && state["code"] == 0
}
