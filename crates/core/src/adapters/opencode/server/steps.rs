//! What the helper follows beside a turn's reply: its commands in the background, and the
//! window its context readings measure.

use super::super::http::Server;
use super::{Shared, State, say};
use serde_json::{Value, json};

/// A command it sent to the background by its shell id, from call `call`: the list with it, once;
/// its end at once where it exited first, and then true.
pub(super) fn shell(st: &mut State, id: Option<&str>, call: &str) -> bool {
    let Some(id) = id else { return false };
    if let Some(v) = st.exited.get(id).cloned() {
        ended(st, id, call, &v);
        return true;
    }
    if st.shells.insert(id.into(), call.into()).is_none() {
        pending(st);
    }
    false
}

/// A background command's end (`shell.exited`), which its session wakes on: the list without it
/// [D118], then its call's end with its exit.
pub(super) fn exited(st: &mut State, v: &Value) {
    let id = v["data"]["id"].as_str().unwrap_or("").to_string();
    if let Some(call) = st.shells.remove(&id) {
        pending(st);
        ended(st, &id, &call, v);
    }
    st.exited.insert(id, v.clone());
}

fn ended(st: &mut State, id: &str, call: &str, v: &Value) {
    if st.seen.insert(format!("{id}:exited")) {
        let d = &v["data"];
        say(json!({"type": "brigadier.ended", "created": v["created"],
                   "data": {"id": call, "shell": id, "exit": d["exit"], "status": d["status"]}}));
    }
}

fn pending(st: &State) {
    let ids: Vec<&String> = st.shells.keys().collect();
    say(json!({"type": "brigadier.pending", "data": ids}));
}

/// The session's step: its start names its model; its end gets that model's window, asked of its
/// server once per model, for its context reading.
pub(super) fn window(server: &Server, state: &Shared, v: &mut Value) {
    let d = &v["data"];
    let model = {
        let mut st = state.lock().unwrap();
        if d["sessionID"] != st.session.as_str() {
            return;
        }
        if v["type"] == "session.step.started" {
            st.model = id(&d["model"]);
            return;
        }
        if v["type"] != "session.step.ended" || st.model.is_empty() {
            return;
        }
        if let Some(w) = st.windows.get(&st.model) {
            v["data"]["window"] = (*w).into();
            return;
        }
        st.model.clone()
    };
    let Ok((200, body)) = server.request("GET", "/api/model", &Value::Null) else {
        return;
    };
    let list: Value = serde_json::from_str(&body).unwrap_or_default();
    let found = (list["data"].as_array()).and_then(|all| all.iter().find(|m| id(m) == model));
    let w = found.and_then(super::super::control::window);
    state.lock().unwrap().windows.insert(model, w);
    v["data"]["window"] = w.into();
}

/// A model as `provider/model`.
fn id(m: &Value) -> String {
    let at = |k: &str| m[k].as_str().unwrap_or("").to_string();
    format!("{}/{}", at("providerID"), at("id"))
}
