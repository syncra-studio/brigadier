//! Handles incoming ACP requests: `elicitation/create` forms go to their own module, and
//! `session/request_permission`: summary/sealed veto, D28
//! computer-use, agent-spawn, device and kill-by-name guards, native `interaction_*` questions, live Full/Auto grants,
//! and interactive approval forwarding.

use super::{State, emit, write_rpc};
use crate::adapters::{claude, guard, s, unwrap_shell};
use serde_json::{Value, json};

pub(super) fn handle_request(st: &mut State, v: Value) {
    let method = s(&v, &["method"]);
    let rid = v["id"].clone();
    if method == "elicitation/create" {
        return super::elicitation::create(st, rid, &v["params"]);
    }
    if method != "session/request_permission" {
        let err = json!({"code": -32601, "message": "Brigadier doesn't handle this request."});
        let _ = write_rpc(st, json!({"jsonrpc": "2.0", "id": rid, "error": err}));
        return;
    }
    let p = &v["params"];
    let tc = &p["toolCall"];
    let opts = p["options"].as_array().cloned().unwrap_or_default();
    let allow_id = pick_option(&opts, &["allow_once", "allow_always"]).unwrap_or("allow");
    let deny_id = pick_option(&opts, &["reject_once", "reject_always"]).unwrap_or("deny");

    // Summary or sealed turn: deterministically veto every tool call without touching user config.
    if st.summary
        || st.sealed
        || (!st.session_dir.as_os_str().is_empty() && crate::summary::running(&st.session_dir))
    {
        emit("brigadier.denied", json!({}));
        respond_perm(st, rid, deny_id);
        return;
    }
    // A read of a file past agy's 24 MB inline media budget per request would end this
    // conversation and every later turn of it: refused before it runs, whatever the level.
    if too_big(tc) {
        emit("brigadier.denied", json!({}));
        respond_perm(st, rid, deny_id);
        return;
    }
    // Computer-use (osascript/cliclick) and raw agent CLI spawn guards.
    let cmd = tc["rawInput"]["CommandLine"]
        .as_str()
        .or_else(|| tc["rawInput"]["command"].as_str())
        .unwrap_or("");
    // A device's screen driven past `brigadier sim`, while Simulators is on; a kill by name.
    let sims = || {
        let data = st.session_dir.parent().and_then(|p| p.parent());
        data.is_none_or(|d| {
            crate::mods::load_state(&crate::mods::mod_dir(d, "simulators")).is_none_or(|s| s.on)
        })
    };
    if !cmd.is_empty()
        && (claude::hooks::drives(cmd)
            || guard::starts_agent(cmd).is_some()
            || guard::steer::kills(cmd).is_some()
            || (guard::device::drives(cmd).is_some() && sims()))
    {
        emit("brigadier.denied", json!({}));
        respond_perm(st, rid, deny_id);
        return;
    }
    // Native questions share session/request_permission with toolCallId starting with `interaction_`.
    if s(tc, &["toolCallId"]).starts_with("interaction_") {
        let key = rid_str(&rid);
        let id = format!("{}-{}", st.nonce, key);
        st.awaiting.insert(key, (rid.clone(), id.clone()));
        let cli = json!({"rid": rid, "options": opts});
        emit(
            "brigadier.question",
            json!({"id": id, "toolCall": tc, "options": opts, "cli": cli}),
        );
        return;
    }
    // Live Full level, pure `brigadier` CLI calls in Auto, or an existing session grant.
    if st.level == "full"
        || (st.level == "auto" && !cmd.is_empty() && guard::line::calls(cmd))
        || grant_covers(&st.grants, tc, cmd)
    {
        respond_perm(st, rid, allow_id);
        return;
    }
    let key = rid_str(&rid);
    let id = format!("{}-{}", st.nonce, key);
    st.awaiting.insert(key, (rid.clone(), id.clone()));
    let cli = json!({"rid": rid, "allow_id": allow_id, "deny_id": deny_id});
    emit(
        "brigadier.approval",
        json!({"id": id, "toolCall": tc, "options": opts, "cli": cli}),
    );
}

/// Pending approvals or `interaction_*` questions dropped on Stop: agy hears each cancelled and its
/// card closes.
pub(super) fn cancel(st: &mut State) {
    for (_, (rid, id)) in std::mem::take(&mut st.awaiting) {
        let _ = write_rpc(
            st,
            json!({"jsonrpc": "2.0", "id": rid, "result": {"outcome": {"outcome": "cancelled"}}}),
        );
        emit("brigadier.resolved", json!({"id": id}));
    }
}

/// Whether this asks to read a media file bigger than agy's inline media budget (25165824
/// bytes); text is read in slices, never inlined.
fn too_big(tc: &Value) -> bool {
    let read = tc["kind"] == "read" || matches!(s(tc, &["name"]), "read_file" | "view_file");
    let raw = &tc["rawInput"];
    let path = ["Path", "AbsolutePath", "path", "file_path"]
        .iter()
        .find_map(|k| raw[k].as_str())
        .or_else(|| tc["locations"][0]["path"].as_str());
    let media = |p: &str| {
        let ext = std::path::Path::new(p)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("");
        [
            "mov", "mp4", "m4v", "webm", "avi", "mkv", "png", "jpg", "jpeg", "gif", "webp", "heic",
            "tiff", "bmp", "mp3", "wav", "m4a", "aac", "flac", "ogg", "pdf",
        ]
        .iter()
        .any(|m| ext.eq_ignore_ascii_case(m))
    };
    read && path
        .is_some_and(|p| media(p) && std::fs::metadata(p).is_ok_and(|m| m.len() > 25_165_824))
}

fn pick_option<'a>(opts: &'a [Value], kinds: &[&str]) -> Option<&'a str> {
    for k in kinds {
        if let Some(id) = opts
            .iter()
            .find(|o| o["kind"].as_str() == Some(*k))
            .and_then(|o| o["optionId"].as_str())
        {
            return Some(id);
        }
    }
    None
}

fn respond_perm(st: &mut State, rid: Value, option_id: &str) {
    let result = json!({"outcome": {"outcome": "selected", "optionId": option_id}});
    let _ = write_rpc(st, json!({"jsonrpc": "2.0", "id": rid, "result": result}));
}

pub(super) fn rid_str(rid: &Value) -> String {
    rid.as_str().map_or_else(|| rid.to_string(), String::from)
}

fn grant_covers(grants: &[Value], tc: &Value, cmd: &str) -> bool {
    let unwrapped = if cmd.is_empty() {
        String::new()
    } else {
        unwrap_shell(cmd)
    };
    let path = tc["rawInput"]["Path"]
        .as_str()
        .or_else(|| tc["rawInput"]["TargetFile"].as_str())
        .or_else(|| tc["rawInput"]["path"].as_str())
        .unwrap_or("");
    grants.iter().any(|g| {
        let pat = g["grant"]["pattern"].as_str().unwrap_or("");
        match g["grant"]["scope"].as_str() {
            Some("command") => !unwrapped.is_empty() && unwrapped == pat,
            Some("edits") => {
                !path.is_empty() && !pat.is_empty() && std::path::Path::new(path).starts_with(pat)
            }
            _ => false,
        }
    })
}
