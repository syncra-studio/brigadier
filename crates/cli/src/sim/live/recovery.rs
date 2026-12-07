//! Simulator.app and Device Hub can shut down an attached device when they quit. Wait for the
//! shutdown to finish before booting it, with a limit of two attempts per device in ten minutes.

use super::{LAST, NATIVE, WATCHES, event, holder, lock, push, tell, watched};
use crate::sim::{
    create::{Booting, booting},
    simctl,
};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

const SHUTDOWN: Duration = Duration::from_secs(60);
const WINDOW: Duration = Duration::from_secs(600);
static REQUESTED: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);
static ATTEMPTS: Mutex<Option<HashMap<String, Vec<Instant>>>> = Mutex::new(None);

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

pub(super) fn host_quit() {
    let mut devices = holder::in_use();
    devices.extend(lock(&WATCHES).iter().flat_map(|all| {
        all.values()
            .filter(|w| w.target.get("grpc").is_none())
            .map(|w| w.udid.clone())
    }));
    if !devices.is_empty() {
        thread::spawn(move || recover(devices));
    }
}

fn recover(mut devices: HashSet<String>) {
    let until = Instant::now() + SHUTDOWN;
    while !devices.is_empty() && Instant::now() < until {
        if let Ok(list) = simctl::device_list() {
            let used = holder::in_use();
            devices.retain(|id| used.contains(id) || watched(id));
            for d in list["devices"]
                .as_object()
                .into_iter()
                .flat_map(|runtimes| runtimes.values())
            {
                for d in d.as_array().into_iter().flatten() {
                    let Some(id) = d["udid"].as_str() else {
                        continue;
                    };
                    if d["state"] == "Shutdown" && devices.remove(id) {
                        let id = id.to_string();
                        thread::spawn(move || reboot(&id));
                    }
                }
            }
        }
        if !devices.is_empty() {
            thread::sleep(Duration::from_secs(1));
        }
    }
}

fn reboot(id: &str) {
    let busy = holder::one_at_a_time(id);
    let _one = lock(&busy);
    if requested(id)
        || (!holder::in_use().contains(id) && !watched(id))
        || device_state(id).as_deref() != Some("Shutdown")
    {
        return;
    }
    {
        let mut all = lock(&ATTEMPTS);
        let runs = all.get_or_insert_default().entry(id.into()).or_default();
        runs.retain(|at| at.elapsed() < WINDOW);
        if runs.len() >= 2 {
            end_views(id, Err("Automatic boot reached its limit.".into()));
            return;
        }
        runs.push(Instant::now());
    }
    reconnecting(id);
    let booting = Booting::start(id);
    let result = simctl::up(id).map_err(|e| e.reason);
    drop(booting);
    end_views(id, result);
}

fn end_views(id: &str, result: Result<(), String>) {
    let streams: HashSet<String> = lock(&WATCHES)
        .iter()
        .flat_map(|all| all.values())
        .filter(|w| w.udid == id)
        .map(|w| w.stream.clone())
        .collect();
    for stream in streams {
        ended(&stream, &result);
    }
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
