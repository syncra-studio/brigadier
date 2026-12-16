//! A device that goes down: its view waits a while for a reboot, and ends at once when it was
//! shut down on purpose or Simulator.app or Device Hub quit with it.

use super::{LAST, NATIVE, WATCHES, event, lock, push, tell};
use crate::sim::{create::booting, simctl};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

const SHUTDOWN: Duration = Duration::from_secs(60);
static REQUESTED: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);

pub(in crate::sim) fn shutting_down(udid: &str) {
    let mut requested = lock(&REQUESTED);
    let requested = requested.get_or_insert_default();
    requested.retain(|_, at| at.elapsed() < SHUTDOWN);
    requested.insert(udid.into(), Instant::now());
}

fn requested(id: &str) -> bool {
    lock(&REQUESTED)
        .as_ref()
        .and_then(|r| r.get(id))
        .is_some_and(|at| at.elapsed() < SHUTDOWN)
}

/// Keep the watch in place while an outside reboot is under way, so its view keeps the last frame.
pub(super) fn device_down(stream: String) {
    let watch = lock(&WATCHES)
        .iter()
        .flat_map(|all| all.values())
        .find(|w| w.stream == stream)
        .map(|w| w.udid.clone());
    let Some(id) = watch else { return };
    if !requested(&id) {
        reconnecting(&id);
    }
    thread::spawn(move || {
        let until = Instant::now() + SHUTDOWN;
        let result = loop {
            if requested(&id) || Instant::now() >= until {
                break Err("The simulator shut down.".into());
            }
            if !lock(&WATCHES)
                .iter()
                .flat_map(|all| all.values())
                .any(|w| w.stream == stream)
            {
                return;
            }
            if booting(&id).is_none() && device_state(&id).as_deref() == Some("Booted") {
                break Ok(());
            }
            thread::sleep(Duration::from_millis(500));
        };
        ended(&stream, &result);
    });
}

fn device_state(id: &str) -> Option<String> {
    let list = simctl::device_list().ok()?;
    list["devices"]
        .as_object()?
        .values()
        .filter_map(Value::as_array)
        .flatten()
        .find(|d| d["udid"] == id)?["state"]
        .as_str()
        .map(str::to_owned)
}

fn reconnecting(id: &str) {
    tell(
        id,
        json!({"ev": "state", "state": {"kind": "reconnecting"}}),
    );
}

/// Simulator.app or Device Hub quit, and shuts down the devices it had: their views end, and none
/// boots again behind the owner's back.
pub(super) fn host_quit() {
    let devices: HashSet<String> = (lock(&WATCHES).iter())
        .flat_map(|all| all.values())
        .filter(|w| w.target.get("grpc").is_none())
        .map(|w| w.udid.clone())
        .collect();
    devices.iter().for_each(|id| shutting_down(id));
}

fn ended(stream: &str, result: &Result<(), String>) {
    event(json!({
        "ev": "ended", "watch": stream,
        "error": result.as_ref().err().map(String::as_str).unwrap_or("The simulator restarted."),
        "retry": result.is_ok()
    }));
}

/// A helper died: each view ends so its page can reopen the stream.
pub(in crate::sim) fn helper_gone(android: bool) {
    let mut all = lock(&WATCHES);
    let mut last = lock(&LAST);
    let mut native = lock(&NATIVE);
    all.get_or_insert_default().retain(|id, w| {
        let its = w.target.get("grpc").is_some() == android;
        if its {
            last.get_or_insert_default().remove(&w.stream);
            native.get_or_insert_default().remove(&w.stream);
            push(
                w,
                id,
                json!({"ev": "ended", "error": "Brigadier Simulator stopped."}),
            );
        }
        !its
    });
}
