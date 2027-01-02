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

/// How far the user's Stop has come.
#[derive(Default, PartialEq)]
pub(super) enum Stop {
    #[default]
    No,
    Asked,
    /// The turn it stopped has ended.
    Ended,
}

/// A Stop, or a message after one.
pub(super) fn told(state: &Shared, c: &Value) {
    if c["interrupt"] == true {
        state.lock().unwrap().stop = Stop::Asked;
    } else if ["prompt", "command", "synthetic"]
        .iter()
        .any(|k| c[*k].is_object())
    {
        state.lock().unwrap().stop = Stop::No;
    }
}

/// Follows which subagents run, from OpenCode's events. Past the user's Stop: Some(true) for what
/// still starts, to be stopped unseen: a subagent its parent was starting, or the session itself,
/// woken by a stopped subagent's report. Some(false) for the rest of such a turn.
pub(super) fn late(st: &mut State, kind: &str, d: &Value) -> Option<bool> {
    let at = |k: &str| d[k].as_str().unwrap_or("");
    let (id, parent) = (at("sessionID"), at("parentID"));
    if kind == "session.created" {
        if !parent.is_empty() && (parent == st.session || st.subs.contains_key(parent)) {
            st.subs.insert(id.into(), false);
        }
        return None;
    }
    let starts = kind == "session.execution.started";
    let ends = matches!(
        kind,
        "session.execution.succeeded"
            | "session.execution.failed"
            | "session.execution.interrupted"
    );
    if let Some(runs) = st.subs.get_mut(id) {
        *runs = starts || (*runs && !ends);
        return (starts && st.stop != Stop::No).then_some(true);
    }
    if id != st.session || id.is_empty() {
        return None;
    }
    if st.stop == Stop::Ended {
        let turn = ["execution", "step", "text", "reasoning"];
        let part = kind.split('.').nth(1).unwrap_or("");
        return turn.contains(&part).then_some(starts);
    }
    if ends && st.stop == Stop::Asked {
        st.stop = Stop::Ended;
    }
    None
}

/// The user's Stop, for every subagent that runs.
pub(super) fn stop(server: &Server, state: &Shared) {
    let subs = state.lock().unwrap().subs.clone();
    for (id, _) in subs.iter().filter(|(_, runs)| **runs) {
        interrupt(server, Some(id));
    }
}

pub(super) fn interrupt(server: &Server, session: Option<&str>) {
    let Some(id) = session else { return };
    let path = format!("/api/session/{id}/interrupt");
    let done = server.request("POST", &path, &Value::Null);
    if !done.as_ref().is_ok_and(|(code, _)| *code < 300) {
        eprintln!("OpenCode didn't stop {id}: {done:?}");
    }
}
