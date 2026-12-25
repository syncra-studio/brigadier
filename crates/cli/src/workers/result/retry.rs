//! Per-worker end-snapshot cache and retry backoff for `result::written`.

use serde_json::Value;
use std::collections::HashMap;
use std::io;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Each worker's end last looked at, so a pass folds only one that changed.
static SEEN: Mutex<Option<HashMap<String, Value>>> = Mutex::new(None);
/// Backoff for workers whose check waits on background work or errored:
/// `(end snapshot, next allowed check, consecutive error count)`.
type RetryMap = HashMap<String, (Value, Instant, u32)>;
static RETRY_AFTER: Mutex<Option<RetryMap>> = Mutex::new(None);

/// Clears cached end snapshot and backoff for `wid` so the next pass re-checks immediately.
pub(super) fn clear(wid: &str) {
    if let Some(seen) = SEEN.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        seen.remove(wid);
    }
    if let Some(retry) = RETRY_AFTER
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_mut()
    {
        retry.remove(wid);
    }
}

/// Claims `wid` at snapshot `at` if unchanged or backed-off checks should not skip it.
pub(super) fn claim(wid: &str, at: &Value) -> bool {
    let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    if seen.as_ref().and_then(|s| s.get(wid)) == Some(at) {
        return false;
    }
    if RETRY_AFTER
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .and_then(|r| r.get(wid))
        .is_some_and(|(prev, until, _)| prev == at && Instant::now() < *until)
    {
        return false;
    }
    seen.get_or_insert_with(HashMap::new)
        .insert(wid.into(), at.clone());
    true
}

/// Records the outcome of `write_ended` for `wid` at snapshot `at`.
pub(super) fn finish(
    wid: &str,
    at: Value,
    outcome: Result<io::Result<bool>, Box<dyn std::any::Any + Send>>,
) {
    match outcome {
        Ok(Ok(false)) => {
            if let Some(r) = RETRY_AFTER
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_mut()
            {
                r.remove(wid);
            }
        }
        Ok(Ok(true)) => {
            // Waiting on background work: re-check on a short cadence unless its row changes.
            SEEN.lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_mut()
                .map(|s| s.remove(wid));
            RETRY_AFTER
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get_or_insert_with(HashMap::new)
                .insert(wid.into(), (at, Instant::now() + Duration::from_secs(2), 0));
        }
        Ok(Err(_)) | Err(_) => {
            // Back off persistent errors so a broken worker never spins the daemon loop.
            SEEN.lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_mut()
                .map(|s| s.remove(wid));
            let mut retry = RETRY_AFTER.lock().unwrap_or_else(|e| e.into_inner());
            let map = retry.get_or_insert_with(HashMap::new);
            let tries = map
                .get(wid)
                .filter(|(prev, _, _)| *prev == at)
                .map_or(0, |(_, _, n)| *n)
                .saturating_add(1);
            let delay = (5u64 << (tries - 1).min(4)).min(60);
            map.insert(
                wid.into(),
                (at, Instant::now() + Duration::from_secs(delay), tries),
            );
        }
    }
}
