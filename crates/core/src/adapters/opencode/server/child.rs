//! A subagent's own session, as OpenCode's server reports it to the helper.

use super::super::http::Server;
use super::{Shared, State};
use serde_json::{Value, json};

/// A background subagent's report waking its parent: the line that ends the call that ran it.
pub(super) fn report(st: &State, v: &Value) -> Option<Value> {
    let p = &v["data"]["item"]["payload"];
    let child = p["metadata"]["childID"].as_str().unwrap_or("");
    let key = st.children.get(child)?;
    let ok = p["metadata"]["state"] == "completed";
    let t = st.tools.get(key).cloned().unwrap_or_default();
    Some(
        json!({"type": if ok { "session.tool.success" } else { "session.tool.failed" },
        "created": v["created"], "data": {"sessionID": st.session, "id": key,
        "name": t["name"], "input": t["input"], "metadata": {"sessionID": child},
        "content": [{"type": "text", "text": p["text"]}],
        "error": {"message": p["text"]}}}),
    )
}

/// A tool event of a subagent's session (`child`), named by the call that runs it, for its side
/// panel [D115]; false when there's nothing to pass on yet.
pub(super) fn step(st: &mut State, child: &str, k: &str, v: &mut Value) -> bool {
    let d = &v["data"];
    let call = st.children[child].clone();
    // A subagent's own: its steps and asks go to the same side panel.
    if let Some(inner) = d["metadata"]["sessionID"].as_str() {
        st.children.insert(inner.into(), call.clone());
    }
    let msg = d["assistantMessageID"].as_str().unwrap_or("");
    let key = format!("{child}/{msg}/{}", d["id"].as_str().unwrap_or(""));
    match k {
        "session.tool.input.started" => {
            st.tools.insert(key, json!({"name": d["name"]}));
            return false;
        }
        "session.tool.called" => {
            st.tools.entry(key.clone()).or_default()["input"] = d["input"].clone();
        }
        "session.tool.success" | "session.tool.failed" => {}
        _ => return false,
    }
    let t = st.tools.get(&key).cloned().unwrap_or_default();
    v["data"]["id"] = key.into();
    v["data"]["name"] = t["name"].clone();
    v["data"]["input"] = t["input"].clone();
    v["data"]["parent"] = call.into();
    true
}

/// Follows which subagents run, from OpenCode's events; true for one that starts after the user's
/// Stop, as its parent was still starting it.
pub(super) fn late(st: &mut State, kind: &str, d: &Value) -> bool {
    let at = |k: &str| d[k].as_str().unwrap_or("");
    let (id, parent) = (at("sessionID"), at("parentID"));
    if kind == "session.created" {
        if !parent.is_empty() && (parent == st.session || st.subs.contains_key(parent)) {
            st.subs.insert(id.into(), false);
        }
        return false;
    }
    let Some(runs) = st.subs.get_mut(id) else {
        return false;
    };
    match kind {
        "session.execution.started" => *runs = true,
        "session.execution.succeeded"
        | "session.execution.failed"
        | "session.execution.interrupted" => *runs = false,
        _ => return false,
    }
    *runs && st.stopped
}

/// The user's Stop, for every subagent that runs.
pub(super) fn stop(server: &Server, state: &Shared) {
    let subs = state.lock().unwrap().subs.clone();
    for (id, _) in subs.iter().filter(|(_, runs)| **runs) {
        interrupt(server, id);
    }
}

pub(super) fn interrupt(server: &Server, id: &str) {
    let path = format!("/api/session/{id}/interrupt");
    let done = server.request("POST", &path, &Value::Null);
    if !done.as_ref().is_ok_and(|(code, _)| *code < 300) {
        eprintln!("OpenCode didn't stop subagent {id}: {done:?}");
    }
}
