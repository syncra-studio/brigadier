//! A subagent's own thread, as Codex's app-server reports it to the helper.

use super::{Pending, State, ask, say};
use serde_json::{Value, json};
use std::sync::mpsc::channel;

/// A subagent's own thread: its latest words are kept, its answer once it ends; its steps go on,
/// named by its thread, which is its row's id, for its side panel [D115].
pub(super) fn child(st: &mut State, method: &str, v: &mut Value) {
    let p = &v["params"];
    if method == "item/completed" && p["item"]["type"] == "agentMessage" {
        let id = p["threadId"].as_str().unwrap_or("");
        st.said
            .insert(id.into(), p["item"]["text"].as_str().unwrap_or("").into());
    }
    let step = matches!(
        p["item"]["type"].as_str(),
        Some("commandExecution" | "mcpToolCall" | "fileChange" | "webSearch" | "subAgentActivity")
    );
    if step && matches!(method, "item/started" | "item/completed") {
        // Its own subagent, a row under its row; its end carries what that one said.
        let item = &mut v["params"]["item"];
        if method == "item/completed"
            && item["type"] == "subAgentActivity"
            && item["kind"] != "started"
        {
            let id = item["agentThreadId"].as_str().unwrap_or("");
            item["output"] = st.said.remove(id).unwrap_or_default().into();
        }
        v["params"]["parent"] = v["params"]["threadId"].clone();
        say(v.take());
    }
}

/// A subagent started or ended, on its parent's thread; an end carries its answer. Codex leaves an
/// idle parent asleep when its subagents end, so the last one's end wakes it, as other CLIs do [D106].
pub(super) fn activity(st: &mut State, item: &mut Value) {
    let id = item["agentThreadId"].as_str().unwrap_or("").to_string();
    match item["kind"].as_str() {
        Some("started") => drop(st.running.insert(id)),
        Some("completed" | "interrupted") => {
            item["output"] = st.said.remove(&id).unwrap_or_default().into();
            if st.running.remove(&id) && st.running.is_empty() && st.turn.is_empty() && !st.stopped
            {
                wake(
                    st,
                    "Your subagents have finished. Carry on with their results.",
                );
            }
        }
        _ => {}
    }
}

/// Its turn ended done: the commands it left running, which Codex finishes after it but never wakes
/// it for, are listed while it's still open, so its result waits for the wake [D124, D118]. Stopped
/// or failed, none of its commands or subagents is waited on any more: one that never says its end
/// would block every later wake.
pub(super) fn left(st: &mut State, done: bool) {
    if !done {
        st.commands.clear();
        st.running.clear();
        if !std::mem::take(&mut st.left).is_empty() {
            say(json!({"type": "brigadier.pending", "data": []}));
        }
    } else if !st.commands.is_empty() {
        st.left.clone_from(&st.commands);
        say(json!({"type": "brigadier.pending", "data": st.left}));
    }
}

/// A command started or ended. The last one a done turn left running wakes the idle thread, as a
/// subagent's end does; one that never ends, such as a dev server, never wakes it [D124].
pub(super) fn command(st: &mut State, method: &str, item: &Value) {
    let id = item["id"].as_str().unwrap_or("").to_string();
    if method == "item/started" {
        st.commands.insert(id);
        return;
    }
    st.commands.remove(&id);
    if method != "item/completed" || !st.left.remove(&id) {
        return;
    }
    let out = item["aggregatedOutput"].as_str().unwrap_or("").trim_end();
    let tail = &out[out.floor_char_boundary(out.len().saturating_sub(2000))..];
    st.finished.push(format!(
        "`{}` exited with code {}. Its output ends:\n```\n{tail}\n```",
        item["command"].as_str().unwrap_or(""),
        item["exitCode"]
    ));
    say(json!({"type": "brigadier.pending", "data": st.left}));
    if st.left.is_empty() && st.turn.is_empty() && st.running.is_empty() && !st.stopped {
        wake(st, "Your background command finished. Carry on.");
    }
}

/// One turn on the idle thread, on its last turn's settings, carrying what each command that ended
/// since the last wake said.
fn wake(st: &mut State, text: &str) {
    let mut text = [vec![text.to_string()], std::mem::take(&mut st.finished)].concat();
    text.push(crate::fold::WAKE.into());
    let params = super::steer::own_turn(st, input(&text.join("\n\n").into()));
    ask(st, "turn/start", params, Pending::Wait(channel().0));
}

/// A steer's input as the adapter built it, or a plain text's.
pub(super) fn input(text: &Value) -> Value {
    if text.is_array() {
        return text.clone();
    }
    json!([{"type": "text", "text": text}])
}
