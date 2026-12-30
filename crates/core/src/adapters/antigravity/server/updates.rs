//! Handles incoming ACP `session/update` notifications (streaming text/thoughts, tool calls,
//! context usage, plans, slash commands, config and mode changes) and flushes buffered chunks at
//! boundaries. Work agy starts by itself after a turn settled opens a turn of its own.

use super::super::models::placeholder;
use super::notices::{self, Notice};
use super::{State, emit, settle};
use brigadier_frames::system::s;
use serde_json::{Value, json};

/// Below this a drop in context isn't read as a compaction.
const FLOOR: u64 = 50_000;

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
    let kind = s(u, &["sessionUpdate"]);
    match kind {
        "config_option_update" => return config(st, u),
        "current_mode_update" => return mode(st, s(u, &["currentModeId"])),
        _ => {}
    }
    // Stale usage and replay while compacting are the old conversation's; a failure notice isn't.
    if st.compacting {
        if kind == "agent_message_chunk"
            && let Some(Notice::Failure(n)) = notices::read(s(u, &["content", "text"]))
        {
            st.notice = Some(n);
        }
        return;
    }
    // A background call, subagent or schedule agy picks up after the turn settled (a wakeup).
    if !st.in_turn
        && !st.stopped
        && !st.session_id.is_empty()
        && matches!(
            kind,
            "agent_message_chunk" | "agent_thought_chunk" | "tool_call"
        )
    {
        st.in_turn = true;
        st.wake = true;
        st.seen_tools.clear();
        emit("brigadier.turn_start", json!({}));
    }
    // What a Stopped prompt still streams after its turn ended goes nowhere, not into the next.
    if !st.in_turn
        && st.stopped
        && matches!(
            kind,
            "agent_message_chunk" | "agent_thought_chunk" | "tool_call"
        )
    {
        return;
    }
    match kind {
        "agent_thought_chunk" => {
            super::steer::output(st);
            super::question::flush_held(st);
            // Text before a new thought block ends there, so the two keep their order.
            if !st.writing.is_empty() {
                let t = std::mem::take(&mut st.writing);
                emit("brigadier.text", json!({"text": t}));
            }
            if let Some(t) = u["content"]["text"].as_str() {
                st.thinking.push_str(t);
                emit("brigadier.reasoning_delta", json!({"text": t}));
            }
        }
        "agent_message_chunk" => {
            super::steer::output(st);
            super::question::flush_held(st);
            message(st, u["content"]["text"].as_str().unwrap_or(""));
        }
        "tool_call" | "tool_call_update" => handle_tool(st, u),
        // Not a boundary for text: agy may report usage mid-reply, which would split it in two.
        "usage_update" => {
            super::steer::step_end(st);
            // agy says nothing of its own compaction: what's left falls to under half.
            let used = u["used"].as_u64().unwrap_or(0);
            if used > 0 && used < st.used / 2 && st.used >= FLOOR {
                emit("brigadier.compaction", json!({"state": "done"}));
            }
            if used > 0 {
                st.used = used;
            }
            emit(
                "brigadier.context",
                json!({"used": u["used"], "size": u["size"]}),
            );
            // agy reports usage once per model step: a wakeup's last one ends its turn.
            let busy = st
                .running
                .iter()
                .any(|id| !st.schedules.contains(id) && st.seen_tools.contains(id))
                || st.asked
                || st.pending_ask.is_some()
                || st.elicit.is_some()
                || !st.awaiting.is_empty();
            if st.wake && st.prompts == 0 && !busy {
                flush_buffers(st);
                st.wake = false;
                let end = (st.notice.take()).map_or(json!({"ok": true}), |n| notices::ending(&n));
                settle::end_turn(st, end);
            }
        }
        "plan" => emit("brigadier.plan", u.clone()),
        "available_commands_update" => {
            emit("brigadier.commands", u["availableCommands"].clone());
        }
        _ => {}
    }
}

fn message(st: &mut State, t: &str) {
    if !st.thinking.is_empty() {
        let t = std::mem::take(&mut st.thinking);
        emit("brigadier.reasoning", json!({"text": t}));
    }
    // agy's own notices aren't the reply: a retry shows as one, a failure ends the turn.
    match notices::read(t) {
        Some(Notice::Retry) => return emit("brigadier.retrying", json!({})),
        Some(Notice::Failure(n)) => {
            st.notice = Some(n);
            return;
        }
        None => {}
    }
    // What agy prints of its question waiting is the card's already.
    if !t.is_empty() && !st.asked {
        st.writing.push_str(t);
        emit("brigadier.text_delta", json!({"text": t}));
    }
}

/// The model and thinking level agy says it runs now.
fn config(st: &mut State, u: &Value) {
    let opened = json!({"configOptions": u["configOptions"]});
    if let Some(m) = super::config_val(&opened, "model").filter(|m| !placeholder(m)) {
        st.model = m;
    }
    if let Some(e) = super::config_val(&opened, "thought_level") {
        st.effort = e;
    }
    emit(
        "brigadier.session",
        json!({"id": "", "model": st.model, "level": st.level}),
    );
}

/// The mode agy says it runs in: out of Auto, the level is Ask again.
fn mode(st: &mut State, id: &str) {
    // A sealed turn runs in default mode on purpose.
    if id.is_empty() || st.sealed {
        return;
    }
    st.current_mode = id.into();
    st.level = match (id, st.level.as_str()) {
        ("auto", _) | ("accept-edits", "auto") => "auto".into(),
        (_, "auto") => "ask".into(),
        (_, level) => level.into(),
    };
    emit(
        "brigadier.session",
        json!({"id": "", "model": st.model, "level": st.level}),
    );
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
        super::steer::tool(st);
        st.seen_tools.insert(id.clone());
        st.running.insert(id.clone());
        if matches!(name, "invoke_subagent" | "swarm") {
            st.subagents.insert(id.clone(), Value::Null);
        }
        emit(
            "brigadier.tool_start",
            json!({
                "id": id, "name": name, "kind": u["kind"], "title": u["title"],
                "rawInput": u["rawInput"], "server": u["_meta"]["mcpServerName"],
                "locations": u["locations"]
            }),
        );
    }
    let status = s(u, &["status"]);
    let is_schedule =
        name == "schedule" || matches!(s(u, &["title"]), "Run schedule" | "Running schedule");
    let is_bg = (u["kind"] == "execute" && u["rawInput"]["IsDaemon"] != true) || is_schedule;
    if matches!(status, "completed" | "failed" | "cancelled") {
        let was_bg = st.open_bg.remove(&id);
        st.schedules.remove(&id);
        st.running.remove(&id);
        // A status-only end keeps the output streamed before it.
        let mut raw = u["rawOutput"].clone();
        if let Some(last) = st.out.remove(&id).filter(|_| text_of(u).is_none()) {
            match raw.is_object() {
                true => raw["output"] = last.into(),
                false => raw = json!({"output": last}),
            }
        }
        // Words streamed while it ran come before its end, not after it.
        flush_buffers(st);
        let end = json!({"id": id, "status": status, "rawOutput": raw, "content": u["content"]});
        match st.subagents.get_mut(&id).filter(|_| status == "completed") {
            Some(held) => *held = end,
            None => emit("brigadier.tool_end", end),
        }
        if was_bg {
            let ids: Vec<&str> = st.open_bg.iter().map(String::as_str).collect();
            emit("brigadier.pending", json!(ids));
        }
        return;
    }
    if u["sessionUpdate"] == "tool_call_update" {
        output(st, &id, u);
    }
    if is_schedule {
        st.schedules.insert(id.clone());
    }
    if is_bg && st.open_bg.insert(id) && is_schedule {
        let ids: Vec<&str> = st.open_bg.iter().map(String::as_str).collect();
        emit("brigadier.pending", json!(ids));
    }
}

/// A running call's output so far, sent on as only what's new since its last update.
fn output(st: &mut State, id: &str, u: &Value) {
    let Some(text) = text_of(u) else { return };
    let sent = st.out.get(id).map_or(0, String::len);
    if let Some(delta) = text.get(sent..).filter(|d| !d.is_empty()) {
        emit("brigadier.tool_delta", json!({"id": id, "delta": delta}));
        st.out.insert(id.into(), text);
    }
}

fn text_of(u: &Value) -> Option<String> {
    u["rawOutput"]["output"]
        .as_str()
        .or_else(|| u["rawOutput"].as_str())
        .map(String::from)
        .or_else(|| {
            let parts: Vec<&str> = (u["content"].as_array().into_iter().flatten())
                .filter_map(|c| c["content"]["text"].as_str())
                .collect();
            (!parts.is_empty()).then(|| parts.join("\n"))
        })
}
