//! Handles incoming ACP `session/update` notifications (streaming text/thoughts, tool calls,
//! context usage, plans, and slash commands) and flushes buffered chunks at boundaries.

use super::{State, emit};
use crate::adapters::s;
use serde_json::{Value, json};

pub(super) fn flush_buffers(st: &mut State) {
    if !st.thinking.is_empty() {
        let t = std::mem::take(&mut st.thinking);
        emit("brigadier.reasoning", json!({"text": t}));
    }
    if !st.writing.is_empty() {
        let t = std::mem::take(&mut st.writing);
        emit("brigadier.text", json!({"text": t}));
    }
}

pub(super) fn handle_notification(st: &mut State, v: Value) {
    if v["method"] != "session/update" {
        return;
    }
    let u = &v["params"]["update"];
    if st.compacting {
        return;
    }
    match s(u, &["sessionUpdate"]) {
        "agent_thought_chunk" => {
            if let Some(t) = u["content"]["text"].as_str() {
                st.thinking.push_str(t);
                emit("brigadier.reasoning_delta", json!({"text": t}));
            }
        }
        "agent_message_chunk" => {
            if !st.thinking.is_empty() {
                let t = std::mem::take(&mut st.thinking);
                emit("brigadier.reasoning", json!({"text": t}));
            }
            // What agy prints of its question waiting is the card's already.
            if let Some(t) = u["content"]["text"].as_str().filter(|_| !st.asked) {
                st.writing.push_str(t);
                emit("brigadier.text_delta", json!({"text": t}));
            }
        }
        "tool_call" | "tool_call_update" => handle_tool(st, u),
        "usage_update" => {
            flush_buffers(st);
            emit(
                "brigadier.context",
                json!({"used": u["used"], "size": u["size"]}),
            );
        }
        "plan" => emit("brigadier.plan", u.clone()),
        "available_commands_update" => {
            emit("brigadier.commands", u["availableCommands"].clone());
        }
        _ => {}
    }
}

fn handle_tool(st: &mut State, u: &Value) {
    let id = s(u, &["toolCallId"]).to_string();
    if id.is_empty() {
        return;
    }
    if super::question::asked(st, &id, u) {
        return;
    }
    let name = s(u, &["name"]);
    if name == "update_steps" && u["rawInput"]["steps"].is_array() {
        emit("brigadier.plan", json!({"steps": u["rawInput"]["steps"]}));
        return;
    }
    if !st.seen_tools.contains(&id) {
        flush_buffers(st);
        st.seen_tools.insert(id.clone());
        emit(
            "brigadier.tool_start",
            json!({
                "id": id, "name": name, "kind": u["kind"], "title": u["title"],
                "rawInput": u["rawInput"], "server": u["_meta"]["mcpServerName"]
            }),
        );
    }
    let status = s(u, &["status"]);
    let is_bg = (u["kind"] == "execute" && u["rawInput"]["IsDaemon"] != true)
        || matches!(s(u, &["title"]), "Run schedule" | "Running schedule");
    if matches!(status, "completed" | "failed" | "cancelled") {
        st.open_bg.remove(&id);
        emit(
            "brigadier.tool_end",
            json!({"id": id, "status": status, "rawOutput": u["rawOutput"], "content": u["content"]}),
        );
    } else if is_bg {
        st.open_bg.insert(id);
    }
}
