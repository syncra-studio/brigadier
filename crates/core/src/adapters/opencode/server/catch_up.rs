//! The helper's catch-up after its event stream reconnects.

use super::super::http::Server;
use super::{Shared, event, say};
use serde_json::{Value, json};
use std::sync::Arc;

/// After a reconnect: what the session recorded meanwhile (from its messages, its own record),
/// printed once each, the turn's real outcome if it ended, then the requests still waiting.
pub(super) fn catch_up(server: &Arc<Server>, state: &Shared) {
    let session = state.lock().unwrap().session.clone();
    if session.is_empty() {
        return;
    }
    let get = |rest: &str| -> Vec<Value> {
        let path = format!("/api/session/{session}{rest}");
        let v: Value = (server.request("GET", &path, &Value::Null).ok())
            .and_then(|(_, body)| serde_json::from_str(&body).ok())
            .unwrap_or_default();
        v["data"].as_array().cloned().unwrap_or_default()
    };
    let newest = state.lock().unwrap().newest.clone();
    let mut messages = get("/message?limit=50");
    messages.reverse();
    for m in messages
        .iter()
        .filter(|m| m["id"].as_str().unwrap_or("") >= newest.as_str())
    {
        let msg = m["id"].as_str().unwrap_or("");
        let base = json!({"sessionID": session, "assistantMessageID": msg});
        match m["type"].as_str() {
            // A message sent while away began a turn [D5, D251].
            Some("user") => state.lock().unwrap().busy = true,
            Some("assistant") => {
                for (i, part) in m["content"].as_array().into_iter().flatten().enumerate() {
                    let mut d = base.clone();
                    let kind = match part["type"].as_str() {
                        Some("text") => "session.text.ended",
                        Some("reasoning") => "session.reasoning.ended",
                        Some("tool") => {
                            let s = &part["state"];
                            d["id"] = part["id"].clone();
                            let started = json!({"sessionID": session, "assistantMessageID": msg, "id": part["id"], "name": part["name"]});
                            event(
                                server,
                                state,
                                json!({"type": "session.tool.input.started", "data": started}),
                            );
                            d["input"] = s["input"].clone();
                            event(
                                server,
                                state,
                                json!({"type": "session.tool.called", "data": d.clone()}),
                            );
                            let end = match s["status"].as_str() {
                                Some("completed") => "session.tool.success",
                                Some("error") => "session.tool.failed",
                                _ => continue,
                            };
                            d["content"] = s["content"].clone();
                            d["metadata"] = s["metadata"].clone();
                            d["error"] = s["error"].clone();
                            event(server, state, json!({"type": end, "data": d}));
                            continue;
                        }
                        _ => continue,
                    };
                    d["ordinal"] = i.into();
                    d["text"] = part["text"].clone();
                    event(server, state, json!({"type": kind, "data": d}));
                }
            }
            // The turn ended while away: its outcome as the session recorded it, never guessed.
            Some("idle") if state.lock().unwrap().busy => {
                let outcome = m["outcome"].as_str().unwrap_or("failed");
                let mut d = base;
                d["error"] = m["error"].clone();
                event(
                    server,
                    state,
                    json!({"type": format!("session.execution.{outcome}"), "data": d}),
                );
            }
            // A background subagent's report, which ends the call that ran it.
            Some("synthetic") => report(server, state, &session, m),
            _ => {}
        }
    }
    // One not yet taken in, still in its inbox.
    for item in super::inbox::waiting(server, &session).unwrap_or_default() {
        report(server, state, &session, &item["payload"]);
    }
    super::inbox::took_while_away(server, state);
    // Its subagents' too. A list that couldn't be read proves none of its requests gone.
    let children: Vec<String> = state.lock().unwrap().children.keys().cloned().collect();
    let (mut permissions, mut forms, mut unread) = (vec![], vec![], false);
    for s in std::iter::once(&session).chain(&children) {
        for (kind, list) in [("permission", &mut permissions), ("form", &mut forms)] {
            let path = format!("/api/session/{s}/{kind}");
            let read = (server.request("GET", &path, &Value::Null).ok())
                .filter(|(code, _)| *code < 300)
                .and_then(|(_, body)| serde_json::from_str::<Value>(&body).ok())
                .and_then(|v| v["data"].as_array().cloned());
            unread |= read.is_none();
            list.extend(read.unwrap_or_default());
        }
    }
    forms.retain(|f| f["metadata"]["kind"] == "question");
    let gone: Vec<String> = {
        let st = state.lock().unwrap();
        let listed = |id: &String| {
            permissions
                .iter()
                .chain(&forms)
                .any(|r| r["id"] == id.as_str())
        };
        st.asked
            .keys()
            .chain(&st.forms)
            .filter(|id| !unread && !listed(id))
            .cloned()
            .collect()
    };
    for id in gone {
        let mut st = state.lock().unwrap();
        st.asked.remove(&id);
        st.forms.remove(&id);
        drop(st);
        say(json!({"type": "brigadier.gone", "data": {"id": id}}));
    }
    for p in permissions {
        if !state
            .lock()
            .unwrap()
            .asked
            .contains_key(p["id"].as_str().unwrap_or(""))
        {
            event(
                server,
                state,
                json!({"type": "permission.asked", "data": p}),
            );
        }
    }
    for f in forms {
        if !state
            .lock()
            .unwrap()
            .forms
            .contains(f["id"].as_str().unwrap_or(""))
        {
            event(
                server,
                state,
                json!({"type": "form.created", "data": {"form": f}}),
            );
        }
    }
}

/// A background subagent's report (`payload`) its stream missed, as that stream gives it.
fn report(server: &Arc<Server>, state: &Shared, session: &str, payload: &Value) {
    if payload["metadata"]["source"] == "subagent" {
        let item = json!({"payload": payload});
        let data = json!({"sessionID": session, "item": item});
        let created = &payload["time"]["created"];
        event(
            server,
            state,
            json!({"type": "session.inbox.enqueued", "created": created, "data": data}),
        );
    }
}
