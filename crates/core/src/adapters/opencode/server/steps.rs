//! What the helper follows beside a turn's reply: its commands in the background, and the
//! window its context readings measure.

use super::super::http::Server;
use super::{Shared, State, say};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

/// Unmatched shell exits kept for fast commands whose `shell.exited` lands before `tool.progress`.
const MAX_EXITED: usize = 64;
/// Wait before retrying `GET /api/model` after a failure or empty catalogue.
const RETRY_BACKOFF: Duration = Duration::from_secs(30);

pub(super) struct ShellExit {
    created: Option<u64>,
    exit: Option<i64>,
    status: String,
}

#[derive(Default)]
pub(super) struct Steps {
    /// Its commands running in the background, by shell id → the call that sent it there: each
    /// one's end wakes the session.
    shells: BTreeMap<String, String>,
    /// Unmatched shell exits, newest last, bounded so foreground shells never accumulate.
    exited: VecDeque<(String, ShellExit)>,
    /// The model of its latest step, and each one's window as its server gives it.
    model: String,
    windows: HashMap<String, Option<u64>>,
    fetching: bool,
    retry_at: Option<Instant>,
}

/// A command it sent to the background by its shell id, from call `call`: the list with it, once;
/// its end at once where it exited first, and then true.
pub(super) fn shell(st: &mut State, id: Option<&str>, call: &str) -> bool {
    let Some(id) = id else { return false };
    if st.seen.contains(&format!("{id}:exited")) {
        return true;
    }
    if let Some(at) = st.steps.exited.iter().position(|(k, _)| k == id) {
        let (_, info) = st.steps.exited.remove(at).unwrap();
        ended(st, id, call, &info);
        return true;
    }
    if st.steps.shells.insert(id.into(), call.into()).is_none() {
        pending(st);
    }
    false
}

/// A background command's end (`shell.exited`), which its session wakes on: the list without it
/// [D118], then its call's end with its exit.
pub(super) fn exited(st: &mut State, v: &Value) {
    let id = v["data"]["id"].as_str().unwrap_or("").to_string();
    let info = ShellExit {
        created: v["created"].as_u64(),
        exit: v["data"]["exit"].as_i64(),
        status: v["data"]["status"].as_str().unwrap_or("").into(),
    };
    if let Some(call) = st.steps.shells.remove(&id) {
        pending(st);
        ended(st, &id, &call, &info);
        return;
    }
    if !st.seen.contains(&format!("{id}:exited")) {
        st.steps.exited.retain(|(k, _)| k != &id);
        st.steps.exited.push_back((id, info));
        while st.steps.exited.len() > MAX_EXITED {
            st.steps.exited.pop_front();
        }
    }
}

fn ended(st: &mut State, id: &str, call: &str, info: &ShellExit) {
    if st.seen.insert(format!("{id}:exited")) {
        say(json!({"type": "brigadier.ended", "created": info.created,
                   "data": {"id": call, "shell": id, "exit": info.exit, "status": info.status}}));
    }
}

fn pending(st: &State) {
    let ids: Vec<&String> = st.steps.shells.keys().collect();
    say(json!({"type": "brigadier.pending", "data": ids}));
}

/// Loads all model windows off the event loop, at most one request in flight and backed off on
/// failure so a slow or failing `/api/model` never stalls the stream.
pub(super) fn warm(server: &Arc<Server>, state: &Shared, want: Option<String>) {
    {
        let mut st = state.lock().unwrap();
        if st.steps.fetching || st.steps.retry_at.is_some_and(|t| Instant::now() < t) {
            return;
        }
        st.steps.fetching = true;
    }
    let (server, state) = (server.clone(), state.clone());
    thread::spawn(move || {
        let fetched = server.request("GET", "/api/model", &Value::Null);
        let mut st = state.lock().unwrap();
        st.steps.fetching = false;
        let Ok((200, body)) = fetched else {
            st.steps.retry_at = Some(Instant::now() + RETRY_BACKOFF);
            return;
        };
        let list: Value = serde_json::from_str(&body).unwrap_or_default();
        let Some(all) = list["data"].as_array().filter(|a| !a.is_empty()) else {
            st.steps.retry_at = Some(Instant::now() + RETRY_BACKOFF);
            return;
        };
        for m in all {
            st.steps
                .windows
                .insert(id(m), super::super::control::window(m));
        }
        if let Some(model) = want {
            st.steps.windows.entry(model).or_insert(None);
        }
        st.steps.retry_at = None;
    });
}

/// The session's step: its start names its model; its end attaches the cached window without
/// blocking the event stream, kicking off a background refresh on a cache miss.
pub(super) fn window(server: &Arc<Server>, state: &Shared, v: &mut Value) {
    let d = &v["data"];
    let miss = {
        let mut st = state.lock().unwrap();
        if d["sessionID"] != st.session.as_str() {
            return;
        }
        if v["type"] == "session.step.started" {
            let model = id(&d["model"]);
            let miss = (!model.is_empty() && !st.steps.windows.contains_key(&model))
                .then(|| model.clone());
            st.steps.model = model;
            miss
        } else if v["type"] == "session.step.ended" && !st.steps.model.is_empty() {
            if let Some(w) = st.steps.windows.get(&st.steps.model) {
                v["data"]["window"] = (*w).into();
                return;
            }
            Some(st.steps.model.clone())
        } else {
            return;
        }
    };
    if let Some(model) = miss {
        warm(server, state, Some(model));
    }
}

/// A model as `provider/model`.
fn id(m: &Value) -> String {
    let at = |k: &str| m[k].as_str().unwrap_or("").to_string();
    format!("{}/{}", at("providerID"), at("id"))
}
