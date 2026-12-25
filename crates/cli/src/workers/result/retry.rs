//! Deduplication and retry backoff for worker result checks: avoids repeating failed writes
//! without delay or spinning while a finished turn waits on background work or a peer answer.

use serde_json::Value;
use std::any::Any;
use std::collections::HashMap;
use std::io;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Cooldown while a finished turn waits on live background work or a peer answer.
const WAIT: Duration = Duration::from_secs(2);

struct Entry {
    at: Value,
    tries: u32,
    next: Instant,
}

#[derive(Default)]
struct State {
    seen: HashMap<String, Value>,
    retry: HashMap<String, Entry>,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);

/// Claims `wid` at snapshot `at` for a check; false if already seen or cooling down.
pub(super) fn claim(wid: &str, at: &Value) -> bool {
    let mut guard = STATE.lock().unwrap_or_else(|e| e.into_inner());
    let state = guard.get_or_insert_with(State::default);
    if let Some(r) = state.retry.get(wid) {
        if &r.at != at {
            state.retry.remove(wid);
        } else if Instant::now() < r.next {
            return false;
        }
    }
    state.seen.insert(wid.into(), at.clone()) != Some(at.clone())
}

/// Clears the cached end snapshot for `wid` without bypassing an active failure/wait cooldown.
pub(super) fn recheck(wid: &str) {
    if let Some(state) = STATE.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        state.seen.remove(wid);
    }
}

/// Records `write_ended`'s outcome for `wid` at `at`. Returns whether `Writing` should wake the
/// daemon loop (true only on a clean finish; false when waiting or backing off after an error).
pub(super) fn finish(
    wid: &str,
    at: Value,
    outcome: Result<io::Result<bool>, Box<dyn Any + Send>>,
) -> bool {
    match outcome {
        Ok(Ok(false)) => {
            done(wid);
            true
        }
        Ok(Ok(true)) => {
            wait(wid, at);
            false
        }
        Ok(Err(e)) => {
            eprintln!("brigadierd: worker result for {wid}: {e}");
            failed(wid, at);
            false
        }
        Err(_) => {
            failed(wid, at);
            false
        }
    }
}

/// Clears any retry state after `wid` finishes cleanly.
fn done(wid: &str) {
    if let Some(state) = STATE.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        state.retry.remove(wid);
    }
}

/// Delays the next check of `wid` while it waits on live background work or a peer answer.
fn wait(wid: &str, at: Value) {
    let mut guard = STATE.lock().unwrap_or_else(|e| e.into_inner());
    let state = guard.get_or_insert_with(State::default);
    state.seen.remove(wid);
    state.retry.insert(
        wid.into(),
        Entry {
            at,
            tries: 0,
            next: Instant::now() + WAIT,
        },
    );
}

/// Exponential backoff after `write_ended` errors or panics: 5s, 15s, 45s, 120s, 300s.
fn failed(wid: &str, at: Value) {
    let mut guard = STATE.lock().unwrap_or_else(|e| e.into_inner());
    let state = guard.get_or_insert_with(State::default);
    state.seen.remove(wid);
    let tries = match state.retry.get(wid) {
        Some(e) if e.at == at => e.tries.saturating_add(1),
        _ => 1,
    };
    let secs = match tries {
        1 => 5,
        2 => 15,
        3 => 45,
        4 => 120,
        _ => 300,
    };
    state.retry.insert(
        wid.into(),
        Entry {
            at,
            tries,
            next: Instant::now() + Duration::from_secs(secs),
        },
    );
}
