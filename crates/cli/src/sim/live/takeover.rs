//! The owner's take-over (live.rs): their first touch while an agent holds the device pauses that
//! agent's actions until Resume agent, as the browser's takeover does.

use super::{state, tell};
use crate::sim::{holder, lock};
use serde_json::json;
use std::collections::HashMap;
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

/// Devices the owner took over, by UDID, with their last input, and the agents' calls waiting on them.
static PAUSED: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);
static RESUMED: Condvar = Condvar::new();
/// How long one agent call waits for Resume agent before it hears the owner still has the device: under the
/// agents' shell time limits. The take-over itself lasts across its calls.
const PAUSE_WAIT: Duration = Duration::from_secs(50);
/// The owner's take-over ends by itself once they've left the device this long, as a remote desktop's
/// idle hand-back does: no input, no Resume agent.
const IDLE: Duration = Duration::from_secs(10 * 60);

/// `udid`'s holder changed: its views show who drives it now. A pause ends with the turn that held it.
pub(in crate::sim) fn held(udid: &str) {
    if !holder::driven(udid) && lock(&PAUSED).get_or_insert_default().remove(udid).is_some() {
        RESUMED.notify_all();
    }
    tell(
        udid,
        json!({"ev": "state", "state": state(udid), "lease": holder::lease_of(udid)}),
    );
}

pub(super) fn pause(udid: &str) {
    if (lock(&PAUSED)
        .get_or_insert_default()
        .insert(udid.into(), Instant::now()))
    .is_none()
    {
        tell(udid, json!({"ev": "state", "state": state(udid)}));
    }
}

/// The owner's input on a device they have: its idle time starts again.
pub(super) fn still_using(udid: &str) {
    if let Some(at) = lock(&PAUSED).get_or_insert_default().get_mut(udid) {
        *at = Instant::now();
    }
}

/// The owner pressed something outside the live stream (a menu row through `sim_control`).
pub(in crate::sim) fn owner_pressed(udid: &str) {
    if holder::driven(udid) {
        pause(udid);
    }
}

/// Resume agent (`false`), or Take over from the driver's tag (`true`): the owner has it, as at a first touch.
pub(super) fn set_paused(udid: &str, paused: bool) {
    if paused {
        owner_pressed(udid)
    } else {
        resume(udid)
    }
}

fn resume(udid: &str) {
    if lock(&PAUSED).get_or_insert_default().remove(udid).is_some() {
        RESUMED.notify_all();
        tell(udid, json!({"ev": "state", "state": state(udid)}));
    }
}

/// The owner has `udid` now: an agent's input already on its way isn't sent (act.rs).
pub(in crate::sim) fn taken(udid: &str) -> bool {
    lock(&PAUSED).as_ref().is_some_and(|p| p.contains_key(udid))
}

/// Before an agent acts on `udid`: waits while the owner has it, a call's wait at most; past their idle
/// time it's handed back. Whether it waited: the screen may not be the one the agent last read.
pub(in crate::sim) fn wait_for_owner(udid: &str) -> Result<bool, String> {
    let mut waited = false;
    let until = Instant::now() + PAUSE_WAIT;
    let mut paused = lock(&PAUSED);
    loop {
        let Some(&last) = paused.as_ref().and_then(|p| p.get(udid)) else {
            return Ok(waited);
        };
        let now = Instant::now();
        if now >= last + IDLE {
            drop(paused);
            resume(udid);
            return Ok(true);
        }
        if now >= until {
            return Err("Not sent: the owner took this device over and is still using it. Don't retry: end your turn saying you need them to press Resume agent under the device, and snapshot again when you go on.".into());
        }
        waited = true;
        let wait = (last + IDLE).min(until) - now;
        paused = RESUMED
            .wait_timeout(paused, wait)
            .unwrap_or_else(|e| e.into_inner())
            .0;
    }
}
