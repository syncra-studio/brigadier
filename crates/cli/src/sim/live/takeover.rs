//! The owner's take-over (live.rs): their first touch while an agent holds the device pauses that
//! agent's actions until Continue, as the browser's takeover does.

use super::{state, tell};
use crate::sim::{holder, lock};
use serde_json::json;
use std::collections::HashSet;
use std::sync::{Condvar, Mutex};
use std::time::Duration;

/// Devices the owner took over, by UDID, and the agents' calls waiting on them.
static PAUSED: Mutex<Option<HashSet<String>>> = Mutex::new(None);
static RESUMED: Condvar = Condvar::new();
/// How long an agent's action waits for Continue before it answers that the owner has the device.
const PAUSE_WAIT: Duration = Duration::from_secs(50);

/// `udid`'s holder changed: its views show who drives it now. A pause ends with the turn that held it.
pub(in crate::sim) fn held(udid: &str) {
    if holder::holder(udid).is_none() && lock(&PAUSED).get_or_insert_default().remove(udid) {
        RESUMED.notify_all();
    }
    tell(
        udid,
        json!({"ev": "state", "state": state(udid), "lease": holder::lease_of(udid)}),
    );
}

pub(super) fn pause(udid: &str) {
    if lock(&PAUSED).get_or_insert_default().insert(udid.into()) {
        tell(udid, json!({"ev": "state", "state": state(udid)}));
    }
}

/// The owner pressed something outside the live stream (a menu row through `sim_control`).
pub(in crate::sim) fn owner_pressed(udid: &str) {
    if holder::holder(udid).is_some() {
        pause(udid);
    }
}

/// Continue (`false`), or Take over from the driver's tag (`true`): the owner has it, as at a first touch.
pub(super) fn set_paused(udid: &str, paused: bool) {
    if paused {
        owner_pressed(udid)
    } else {
        resume(udid)
    }
}

fn resume(udid: &str) {
    if lock(&PAUSED).get_or_insert_default().remove(udid) {
        RESUMED.notify_all();
        tell(udid, json!({"ev": "state", "state": state(udid)}));
    }
}

/// The owner has `udid` now: an agent's input already on its way isn't sent (act.rs).
pub(in crate::sim) fn taken(udid: &str) -> bool {
    lock(&PAUSED).as_ref().is_some_and(|p| p.contains(udid))
}

/// Before an agent acts on `udid`: waits while the owner has it. Its refs aren't reset; the
/// action reads the screen afresh after Continue, so a ref that went is refused (act.rs).
pub(in crate::sim) fn wait_for_owner(udid: &str) -> Result<(), String> {
    let paused = lock(&PAUSED);
    let (paused, wait) = RESUMED
        .wait_timeout_while(paused, PAUSE_WAIT, |p| {
            p.as_ref().is_some_and(|p| p.contains(udid))
        })
        .unwrap_or_else(|e| e.into_inner());
    drop(paused);
    match wait.timed_out() {
        true => Err("Not sent: the owner is using this device. Wait for them to press Continue, then snapshot again.".into()),
        false => Ok(()),
    }
}
