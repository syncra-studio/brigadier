//! The session's open, resumed or new, and its live model, thinking level and mode. A resume
//! agy refuses never quietly becomes a new conversation, and a setting shows only once agy took it.

use super::super::models::{auth_needed, placeholder};
use super::{Shared, WAIT, call, emit, notices, reply};
use crate::adapters::s;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// How long the session's open may take: agy starts its MCP servers first.
pub(super) const OPEN: u64 = 120;

pub(super) fn open_session(state: &Shared, c: &Value) -> Result<(), String> {
    let o = &c["open"];
    let cid = c["id"].as_str().unwrap_or("");
    let cwd = s(o, &["cwd"]);
    let mcp = o["mcpServers"].clone();
    let supports_append = state.lock().unwrap().supports_system_append;
    let mut params = json!({"cwd": cwd, "mcpServers": mcp});
    if supports_append && let Some(append) = o["systemAppend"].as_str() {
        params["_meta"] = json!({"antigravity": {"systemPrompt": {"append": append}}});
    }
    let resume = o["resume"].as_str().filter(|r| !r.is_empty());
    let opened = match resume {
        Some(id) => {
            params["sessionId"] = id.into();
            call(state, "session/resume", params, OPEN)
        }
        None => call(state, "session/new", params, OPEN),
    };
    let opened = opened.map_err(|(code, msg)| {
        // Signed out, or a conversation agy lost: each says so; anything else just fails the open.
        if auth_needed(code, &msg) {
            emit("brigadier.sign_in", json!({"message": msg}));
        } else if resume.is_some() && (code == -32002 || notices::lost(&msg)) {
            emit("brigadier.unresumable", json!({"message": msg}));
        }
        reply(cid, Some(msg.clone()), None);
        msg
    })?;

    let sid = opened["sessionId"]
        .as_str()
        .or(resume)
        .unwrap_or("")
        .to_string();
    // agy offers its own Auto only where its sandbox runs (not on stock Ubuntu 24.04): else Auto
    // approves the edits, and every command still asks.
    let modes = opened["modes"]["availableModes"].as_array();
    let auto_mode = (["auto", "accept-edits"].into_iter())
        .find(|id| modes.is_some_and(|a| a.iter().any(|m| m["id"] == *id)))
        .unwrap_or("");
    let cur_mode = opened["modes"]["currentModeId"]
        .as_str()
        .unwrap_or("default")
        .to_string();
    let cur_model = config_val(&opened, "model")
        .or_else(|| {
            opened["models"]["currentModelId"]
                .as_str()
                .map(String::from)
        })
        .filter(|m| !placeholder(m))
        .unwrap_or_default();
    let cur_effort = config_val(&opened, "thought_level").unwrap_or_default();
    {
        let mut st = state.lock().unwrap();
        st.session_id = sid.clone();
        st.session_dir = PathBuf::from(s(o, &["dir"]));
        st.fences = crate::adapters::antigravity::worker::fences(&st.session_dir);
        st.auto_mode = auto_mode;
        st.current_mode = cur_mode;
        st.model = cur_model;
        st.effort = cur_effort;
        st.summary = o["summary"] == true;
        st.sealed = o["sealed"] == true;
        if let Some(grants) = c["grants"].as_array() {
            st.grants = grants.clone();
        }
    }
    if !supports_append && o["systemAppend"].is_string() {
        outdated(Path::new(s(o, &["dir"])));
    }
    if let Err(e) = apply_settings(state, o) {
        reply(cid, Some(e.clone()), None);
        return Err(e);
    }
    let (level, model) = {
        let st = state.lock().unwrap();
        (st.level.clone(), st.model.clone())
    };
    emit(
        "brigadier.session",
        json!({"id": sid, "model": model, "level": level}),
    );
    if c["warm"] == true {
        reply(cid, None, Some(&level));
    }
    Ok(())
}

/// Tells the user, once per chat, that this agy can't take our start text; the chat goes on.
fn outdated(dir: &Path) {
    let text = "The installed Antigravity is too old to take Brigadier's instructions, so this agent works without them. Update it with `agy update`, then start a new chat.";
    let note =
        json!({"op": "note", "data": {"event": "account", "id": "no_start_text", "text": text}});
    let told = brigadier_frames::wire::connect(&dir.join("s"), Duration::from_secs(3))
        .and_then(|mut host| host.call(&note));
    if let Err(e) = told {
        eprintln!("Antigravity: {text} ({e})");
    }
}

pub(super) fn config_val(opened: &Value, id: &str) -> Option<String> {
    opened["configOptions"]
        .as_array()?
        .iter()
        .find(|o| o["id"] == id || o["category"] == id)
        .and_then(|o| o["currentValue"].as_str())
        .map(String::from)
}

/// Applies live model, thinking level, and permission mode changes via ACP without restarting;
/// each is kept only once agy confirms it, and a refusal is the error.
pub(super) fn apply_settings(state: &Shared, cfg: &Value) -> Result<(), String> {
    let (sid, cur_model, cur_mode, auto_mode, prev_level, worker) = {
        let st = state.lock().unwrap();
        (
            st.session_id.clone(),
            st.model.clone(),
            st.current_mode.clone(),
            st.auto_mode,
            st.level.clone(),
            !st.fences.is_empty(),
        )
    };
    if sid.is_empty() {
        return Ok(());
    }
    let set = |id: &str, value: &str| {
        let params = json!({"sessionId": sid, "configId": id, "value": value});
        call(state, "session/set_config_option", params, WAIT).map_err(|(_, m)| m)
    };
    let mut model_res = None;
    if let Some(model) = cfg["model"]
        .as_str()
        .filter(|m| !m.is_empty() && *m != cur_model && !placeholder(m))
    {
        let res = set("model", model)
            .map_err(|e| format!("Antigravity didn't switch to {model}: {e}"))?;
        let mut st = state.lock().unwrap();
        st.model = model.into();
        if let Some(e) = config_val(&res, "thought_level") {
            st.effort = e;
        }
        model_res = Some(res);
    }
    let cur_effort = state.lock().unwrap().effort.clone();
    // An effort the new model lacks fails alone, after the rest is set, naming the one it runs at.
    let mut effort_err = None;
    if let Some(effort) = cfg["effort"]
        .as_str()
        .filter(|e| !e.is_empty() && *e != cur_effort)
    {
        if model_res
            .as_ref()
            .is_none_or(|r| supports_effort(r, effort))
        {
            set("thought_level", effort)
                .map_err(|e| format!("Antigravity didn't set thinking to {effort}: {e}"))?;
            state.lock().unwrap().effort = effort.into();
        } else {
            let model = cfg["model"].as_str().unwrap_or_default();
            let runs = match cur_effort.as_str() {
                "" => String::new(),
                e => format!(": it thinks at {e}"),
            };
            effort_err = Some(format!(
                "Antigravity's {model} can't think at {effort}{runs}"
            ));
        }
    }
    let next_level = cfg["level"].as_str().unwrap_or(&prev_level).to_string();
    let effective = if next_level == "auto" && auto_mode.is_empty() && !worker {
        "ask"
    } else {
        next_level.as_str()
    };
    // A worker stays in agy's default mode so its own settings ask Brigadier for every command and
    // fenced edit without agy's auto sandbox, which breaks git in a linked worktree.
    let want_mode =
        if effective == "auto" && !worker && cfg["summary"] != true && cfg["sealed"] != true {
            auto_mode
        } else {
            "default"
        };
    if want_mode != cur_mode {
        let params = json!({"sessionId": sid, "modeId": want_mode});
        call(state, "session/set_mode", params, WAIT)
            .map_err(|(_, m)| format!("Antigravity didn't switch to {want_mode} mode: {m}"))?;
        state.lock().unwrap().current_mode = want_mode.into();
    }
    let mut st = state.lock().unwrap();
    st.level = effective.into();
    // Auto isn't offered here: the UI hears it runs at Ask.
    if effective != next_level {
        emit(
            "brigadier.session",
            json!({"id": "", "model": st.model, "level": st.level}),
        );
    }
    effort_err.map_or(Ok(()), Err)
}

/// Whether `res`'s `configOptions` offers `effort` under `thought_level` (true when omitted).
fn supports_effort(res: &Value, effort: &str) -> bool {
    let Some(opts) = res["configOptions"].as_array() else {
        return true;
    };
    let Some(opt) = opts
        .iter()
        .find(|o| o["id"] == "thought_level" || o["category"] == "thought_level")
    else {
        return false;
    };
    opt["options"]
        .as_array()
        .is_none_or(|a| a.iter().any(|o| o["value"].as_str() == Some(effort)))
}
