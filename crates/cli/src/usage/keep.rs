//! The daemon keeps every account's check current, so Providers, the sidebar's Usage and the
//! picker read `usage.json` at once and are right when they do [D213]. An account is checked again
//! once its last check is old (`IN_USE` for the one new work starts on, which the sidebar shows,
//! and the computer's login, if it has limits to show and no added account is on its login,
//! `OTHER` for the rest), a turn on it ended since, or one of its windows reset since: use spent
//! outside Brigadier (the CLI in a terminal) has no event, so only a check finds it. Each agent's
//! own card (installed, signed in, its models: `agents --cached`) is checked again every `OTHER`.

use super::{key, load, same_login};
use crate::{accounts, settings};
use brigadier_core::{Spec, adapters};
use brigadier_frames::log::now_ms;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::thread;
use std::time::SystemTime;

/// How old a check may get before the keeper takes it again (proposed).
const IN_USE: u64 = 60 * 1000;
const OTHER: u64 = 5 * 60 * 1000;

/// Agents currently being refreshed by the keeper: per-agent, so one slow provider never blocks
/// another's 60s or post-turn usage refreshes.
static RUNNING: Mutex<Option<HashSet<String>>> = Mutex::new(None);
/// When the keeper last checked each account, kept or not: a check that fails isn't asked again
/// at every pass.
static TRIED: Mutex<BTreeMap<String, u64>> = Mutex::new(BTreeMap::new());
/// What the keeper does for an agent.
enum Job {
    /// Its card checked again (also refreshes the active `use` account's check and usage).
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

type FileStamp = Option<(SystemTime, u64)>;

#[derive(PartialEq, Eq)]
struct PassKey {
    data: PathBuf,
    files: [FileStamp; 4],
    max_finished: u64,
    running_len: usize,
}

/// Fast-path gate for `pass`: skips disk reads, PATH scans and O(N) row scans on idle 500 ms ticks
/// when no relevant file changed, no turn finished, no running refresh ended, and nothing is due yet.
static LAST_PASS: Mutex<Option<(PassKey, u64)>> = Mutex::new(None);
/// Upper bound on how long the fast-path can skip before rechecking time-based jobs (like `UNCLOSED`).
const RECHECK: u64 = 5_000;

fn file_stamp(path: PathBuf) -> FileStamp {
    let m = fs::metadata(path).ok()?;
    Some((m.modified().ok()?, m.len()))
}

/// Starts per-agent keeper threads off the pass for any agent with jobs due and not already busy.
pub fn pass(data: &Path, rows: &BTreeMap<String, Value>) {
    let now = now_ms();
    let max_finished = rows
        .values()
        .filter_map(|r| r["finished"].as_u64())
        .max()
        .unwrap_or(0);
    let running_len = RUNNING
        .lock()
        .unwrap()
        .as_ref()
        .map_or(0, HashSet::len);
    let pass_key = PassKey {
        data: data.to_path_buf(),
        files: [
            file_stamp(data.join("usage.json")),
            file_stamp(data.join("accounts.json")),
            file_stamp(data.join("settings.json")),
            file_stamp(data.join("routing.json")),
        ],
        max_finished,
        running_len,
    };
    if let Some((last, next_at)) = LAST_PASS.lock().unwrap().as_ref()
        && *last == pass_key
        && now < *next_at
    {
        return;
    }
    let due = due(data, rows, now);
    let next_at = if due.is_empty() {
        now.saturating_add(RECHECK)
    } else {
        0
    };
    *LAST_PASS.lock().unwrap() = Some((pass_key, next_at));
    if due.is_empty() {
        return;
    }
    let mut by_agent: BTreeMap<String, Vec<Job>> = BTreeMap::new();
    for (agent, job) in due {
        by_agent.entry(agent).or_default().push(job);
    }
    for (agent, jobs) in by_agent {
        let data: PathBuf = data.into();
        thread::spawn(move || {
            let home = adapters::home_path("");
            if let Ok(a) = accounts::agent(&agent) {
                thread::scope(|s| {
                    for job in &jobs {
                        let (data, home, agent_name) = (&data, &home, &agent);
                        s.spawn(move || match job {
                            Job::Check(id) => {
                                drop(accounts::check(a, data, id, &home.display().to_string()));
                                TRIED.lock().unwrap().insert(key(agent_name, id), now_ms());
                            }
                            Job::Card => {
                                drop(crate::setup::agents(data, home, vec![a], false));
                                CARDS.lock().unwrap().insert(agent_name.clone(), now_ms());
                            }
                            Job::Settle(id) if ended_well(data, a, id) => {
                                if crate::setup::close(data, &accounts::sign_in_id(agent_name, id))
                                    .is_ok()
                                    && let Err(e) = accounts::settle(data, a, id, false)
                                {
                                    let _ = accounts::noted(
                                        data,
                                        agent_name,
                                        &format!("A new account couldn't be settled: {e}"),
                                    );
                                }
                            }
                            Job::Settle(_) => {}
                        });
                    }
                });
            }
            if let Some(set) = RUNNING.lock().unwrap().as_mut() {
                set.remove(&agent);
            }
        });
    }
}

/// Each agent's card and installed accounts that are due, skipping agents already mid-refresh so
/// slow providers never stall fast ones and `Job::Card` never duplicates `Job::Check(active)`.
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
    let mut running_guard = RUNNING.lock().unwrap();
    let running = running_guard.get_or_insert_with(HashSet::new);
    let (mut tried, mut cards) = (TRIED.lock().unwrap(), CARDS.lock().unwrap());
    let mut due = vec![];
    for a in accounts::agents() {
        if running.contains(a.name()) {
            continue;
        }
        let enabled = settings::enabled(data, a.name());
        let mut jobs = vec![];
        let mut card_covers: Option<String> = None;
        // Enabled cards are checked installed or not; disabled agents only refresh accounts with ended turns.
        if enabled && now.saturating_sub(cards.get(a.name()).copied().unwrap_or(0)) >= OTHER {
            cards.insert(a.name().to_string(), now);
            jobs.push(Job::Card);
            card_covers = Some(accounts::base(data, &list, a.name()));
        }
        if a.exe().is_some() {
            let base = accounts::base(data, &list, a.name());
            let spec = Spec {
                backend: a.name().into(),
                ..Default::default()
            };
            let routed = crate::routing::starts_on(data, a, "", &base, "", false, &|id| {
                crate::models::fits(data, &spec, id)
            });
            let ids = match a.accounts() {
                Some(_) => accounts::accounts_of(&list, a.name())
                    .into_iter()
                    .map(|(id, _)| id)
                    .collect(),
                None => vec![String::new()],
            };
            for id in ids.clone() {
                let k = key(a.name(), &id);
                let s = format!("settle:{k}");
                let e = &kept[&k];
                let last =
                    (e["usable_at"].as_u64().unwrap_or(0)).max(tried.get(&k).copied().unwrap_or(0));
                let turn_ended = ended.get(&k).is_some_and(|&t| t > last);
                if enabled || turn_ended {
                    // One that works and has no windows has no use to keep current.
                    let unmetered = brigadier_core::account::entry_usable(e) == Some(true)
                        && e["windows"].as_array().is_none_or(|w| w.is_empty());
                    // The computer's login on an added account's login is that account's twin:
                    // one login, checked at the pace of one [D213].
                    let twin = id.is_empty()
                        && (ids.iter())
                            .any(|x| !x.is_empty() && same_login(data, &kept, a.name(), "", x));
                    let used = id == base || id == routed || (id.is_empty() && !twin);
                    let every = if used && !unmetered { IN_USE } else { OTHER };
                    let reset = (e["windows"].as_array().into_iter().flatten())
                        .filter_map(|w| w["resets"].as_u64())
                        .any(|r| r > last && r <= now);
                    if card_covers.as_deref() == Some(id.as_str()) {
                        tried.insert(k, now);
                    } else if now.saturating_sub(last) >= every || turn_ended || reset {
                        tried.insert(k, now);
                        jobs.push(Job::Check(id.clone()));
                    }
                }
                if !id.is_empty()
                    && unclosed(data, a, &id, now)
                    && now.saturating_sub(tried.get(&s).copied().unwrap_or(0)) >= UNCLOSED
                {
                    tried.insert(s, now);
                    jobs.push(Job::Settle(id));
                }
            }
        }
        if !jobs.is_empty() {
            running.insert(a.name().to_string());
            for job in jobs {
                due.push((a.name().to_string(), job));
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
