//! Antigravity's ACP helper: holds `agy acp` for one session in the session's host, speaks ACP
//! JSON-RPC 2.0 over stdio, and emits Brigadier helper lines on stdout.

mod perm;
mod question;
mod updates;
use updates::flush_buffers;

use crate::adapters::{s, uuid};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io::{self, BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{self, ChildStdin, Stdio};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread;

enum Pending {
    Wait(Sender<Result<Value, (i64, String)>>),
    Reply(String),
    Prompt { cid: String, compact: bool },
}

pub(super) struct State {
    pub(super) server: ChildStdin,
    next: u64,
    pending: HashMap<u64, Pending>,
    pub(super) nonce: String,
    session_id: String,
    pub(super) session_dir: PathBuf,
    pub(super) level: String,
    model: String,
    effort: String,
    auto_available: bool,
    current_mode: String,
    pub(super) summary: bool,
    pub(super) sealed: bool,
    in_turn: bool,
    pub(super) compacting: bool,
    pub(super) writing: String,
    pub(super) thinking: String,
    pub(super) seen_tools: HashSet<String>,
    pub(super) open_bg: HashSet<String>,
    pub(super) grants: Vec<Value>,
    supports_system_append: bool,
    /// Turn prompts agy hasn't answered: a steer's ends the one before it, not the turn.
    prompts: u32,
    /// agy waits on its `ask_question`: its next prompt is the answer.
    asked: bool,
    /// Its `ask_question` calls, shown as cards and never as steps.
    asks: HashSet<String>,
    /// What goes to agy once its question is answered, kept across a Stop for the next prompt.
    held: Vec<Value>,
    /// Stop was asked this turn: a question no longer holds it open.
    stopped: bool,
}

type Shared = Arc<Mutex<State>>;

pub fn run(args: &[String]) -> Result<(), String> {
    let exe = args
        .first()
        .ok_or("usage: brigadier helper antigravity <agy>")?;
    let mut child = brigadier_frames::spawn::windowless(exe)
        .arg("acp")
        .args(&args[1..])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Antigravity didn't start: {e}"))?;
    let out = BufReader::new(child.stdout.take().ok_or("no stdout")?);
    let state: Shared = Arc::new(Mutex::new(State {
        server: child.stdin.take().ok_or("no stdin")?,
        next: 0,
        pending: HashMap::new(),
        nonce: uuid()[..8].into(),
        session_id: String::new(),
        session_dir: PathBuf::new(),
        level: "ask".into(),
        model: String::new(),
        effort: String::new(),
        auto_available: false,
        current_mode: "default".into(),
        summary: false,
        sealed: false,
        in_turn: false,
        compacting: false,
        writing: String::new(),
        thinking: String::new(),
        seen_tools: HashSet::new(),
        open_bg: HashSet::new(),
        grants: vec![],
        supports_system_append: false,
        prompts: 0,
        asked: false,
        asks: HashSet::new(),
        held: vec![],
        stopped: false,
    }));
    let st = state.clone();
    thread::spawn(move || {
        for line in out.lines().map_while(Result::ok) {
            if let Ok(v) = serde_json::from_str::<Value>(&line) {
                from_server(&st, v);
            }
        }
        let status = child.wait().ok().and_then(|s| s.code());
        process::exit(status.unwrap_or(1));
    });
    let init = call(
        &state,
        "initialize",
        json!({
            "protocolVersion": 1,
            "clientInfo": {"name": "brigadier", "title": "Brigadier", "version": env!("CARGO_PKG_VERSION")},
            "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false}
        }),
    )
    .map_err(|(_, m)| m)?;
    let append = init["agentCapabilities"]["_meta"]["antigravity"]["systemPrompt"]["append"]
        .as_bool()
        .unwrap_or(false);
    state.lock().unwrap().supports_system_append = append;

    for line in io::stdin().lock().lines() {
        let line = line.map_err(|e| e.to_string())?;
        if let Ok(c) = serde_json::from_str::<Value>(&line) {
            command(&state, &c)?;
        }
    }
    Ok(())
}

pub(super) fn emit(kind: &str, data: Value) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{}", json!({"type": kind, "data": data})).and_then(|_| out.flush());
}

fn reply(id: &str, error: Option<String>, level: Option<&str>) {
    if !id.is_empty() {
        emit(
            "brigadier.reply",
            json!({"id": id, "error": error, "level": level}),
        );
    }
}

pub(super) fn write_rpc(st: &mut State, v: Value) {
    if let Err(e) = writeln!(st.server, "{v}").and_then(|_| st.server.flush()) {
        eprintln!("Antigravity server: {e}");
    }
}

fn ask(st: &mut State, method: &str, params: Value, then: Pending) {
    st.next += 1;
    let id = st.next;
    st.pending.insert(id, then);
    write_rpc(
        st,
        json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}),
    );
}

fn notify(st: &mut State, method: &str, params: Value) {
    write_rpc(
        st,
        json!({"jsonrpc": "2.0", "method": method, "params": params}),
    );
}

fn call(state: &Shared, method: &str, params: Value) -> Result<Value, (i64, String)> {
    let (tx, rx) = channel();
    ask(
        &mut state.lock().unwrap(),
        method,
        params,
        Pending::Wait(tx),
    );
    rx.recv()
        .map_err(|_| (-1, format!("Antigravity didn't answer {method}")))?
}

fn command(state: &Shared, c: &Value) -> Result<(), String> {
    if c["open"].is_object() {
        return open_session(state, c);
    }
    let cid = c["id"].as_str().unwrap_or("").to_string();
    if c["interrupt"] == true {
        let mut st = state.lock().unwrap();
        let sid = st.session_id.clone();
        if !sid.is_empty() {
            notify(&mut st, "session/cancel", json!({"sessionId": sid}));
        }
        st.stopped = true;
        // Waiting on its question, agy runs no prompt to cancel: the turn ends here.
        if st.asked && st.prompts == 0 && st.in_turn {
            st.in_turn = false;
            emit("brigadier.turn_end", json!({"ok": false}));
        }
        reply(&cid, None, None);
        return Ok(());
    }
    if c["compact"] == true {
        let mut st = state.lock().unwrap();
        let sid = st.session_id.clone();
        st.compacting = true;
        st.in_turn = true;
        emit("brigadier.compaction", json!({"state": "running"}));
        ask(
            &mut st,
            "session/prompt",
            json!({"sessionId": sid, "prompt": [{"type": "text", "text": "/compact"}]}),
            Pending::Prompt { cid, compact: true },
        );
        return Ok(());
    }
    if let Some(text) = c["answer"]["text"].as_str() {
        let mut st = state.lock().unwrap();
        reply(&cid, None, None);
        question::send(
            &mut st,
            vec![json!({"type": "text", "text": text})],
            String::new(),
        );
        return Ok(());
    }
    if c["answer"].is_object() {
        let (rid, result) = (c["answer"]["rid"].clone(), c["answer"]["result"].clone());
        let mut st = state.lock().unwrap();
        if c["grant"].is_object() {
            st.grants.push(c["grant"].clone());
        }
        write_rpc(
            &mut st,
            json!({"jsonrpc": "2.0", "id": rid, "result": result}),
        );
        reply(&cid, None, None);
        if let Some(after) = c["after"].as_str() {
            let sid = st.session_id.clone();
            ask(
                &mut st,
                "session/prompt",
                json!({"sessionId": sid, "prompt": [{"type": "text", "text": after}]}),
                Pending::Reply(String::new()),
            );
        }
        return Ok(());
    }
    let (payload, is_steer) = if c["steer"].is_object() {
        (&c["steer"], true)
    } else if c["turn"].is_object() {
        (&c["turn"], false)
    } else {
        return Ok(());
    };
    apply_settings(state, payload)?;
    let mut st = state.lock().unwrap();
    st.summary = payload["summary"] == true;
    st.sealed = payload["sealed"] == true;
    let prompt = payload["prompt"].as_array().cloned().unwrap_or_default();
    if is_steer && st.in_turn {
        flush_buffers(&mut st);
        if question::held(&mut st, &payload["prompt"]) {
            reply(&cid, None, None);
        } else {
            question::send(&mut st, prompt, cid);
        }
        return Ok(());
    }
    st.in_turn = true;
    st.seen_tools.clear();
    st.stopped = false;
    emit("brigadier.turn_start", json!({}));
    reply(&cid, None, Some(&st.level.clone()));
    question::send(&mut st, prompt, String::new());
    Ok(())
}

fn open_session(state: &Shared, c: &Value) -> Result<(), String> {
    let o = &c["open"];
    let cid = c["id"].as_str().unwrap_or("");
    let cwd = s(o, &["cwd"]);
    let mcp = o["mcpServers"].clone();
    let supports_append = state.lock().unwrap().supports_system_append;
    let mut params = json!({"cwd": cwd, "mcpServers": mcp});
    if supports_append && let Some(append) = o["systemAppend"].as_str() {
        params["_meta"] = json!({"antigravity": {"systemPrompt": {"append": append}}});
    }
    let opened = if let Some(resume) = o["resume"].as_str().filter(|r| !r.is_empty()) {
        let mut rparams = params.clone();
        rparams["sessionId"] = resume.into();
        call(state, "session/resume", rparams).or_else(|_| call(state, "session/new", params))
    } else {
        call(state, "session/new", params)
    }
    .map_err(|(_, m)| {
        reply(cid, Some(m.clone()), None);
        m
    })?;

    let sid = opened["sessionId"]
        .as_str()
        .or_else(|| o["resume"].as_str())
        .unwrap_or("")
        .to_string();
    let auto_avail = opened["modes"]["availableModes"]
        .as_array()
        .is_some_and(|a| a.iter().any(|m| m["id"] == "auto"));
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
        .unwrap_or_default();
    let cur_effort = config_val(&opened, "thought_level").unwrap_or_default();
    {
        let mut st = state.lock().unwrap();
        st.session_id = sid.clone();
        st.session_dir = PathBuf::from(s(o, &["dir"]));
        st.auto_available = auto_avail;
        st.current_mode = cur_mode;
        st.model = cur_model;
        st.effort = cur_effort;
        st.summary = o["summary"] == true;
        st.sealed = o["sealed"] == true;
        if let Some(grants) = c["grants"].as_array() {
            st.grants = grants.clone();
        }
    }
    apply_settings(state, o)?;
    let (level, model) = {
        let st = state.lock().unwrap();
        (st.level.clone(), st.model.clone())
    };
    emit(
        "brigadier.session",
        json!({"id": sid, "model": model, "level": level}),
    );
    reply(cid, None, Some(&level));
    Ok(())
}

fn config_val(opened: &Value, id: &str) -> Option<String> {
    opened["configOptions"]
        .as_array()?
        .iter()
        .find(|o| o["id"] == id || o["category"] == id)
        .and_then(|o| o["currentValue"].as_str())
        .map(String::from)
}

/// Applies live model, thinking level, and permission mode changes via ACP without restarting.
fn apply_settings(state: &Shared, cfg: &Value) -> Result<(), String> {
    let (sid, cur_model, cur_effort, cur_mode, auto_avail, prev_level) = {
        let st = state.lock().unwrap();
        (
            st.session_id.clone(),
            st.model.clone(),
            st.effort.clone(),
            st.current_mode.clone(),
            st.auto_available,
            st.level.clone(),
        )
    };
    if sid.is_empty() {
        return Ok(());
    }
    if let Some(model) = cfg["model"]
        .as_str()
        .filter(|m| !m.is_empty() && *m != cur_model)
    {
        let res = call(
            state,
            "session/set_config_option",
            json!({"sessionId": sid, "configId": "model", "value": model}),
        );
        if res.is_ok() {
            state.lock().unwrap().model = model.into();
        }
    }
    if let Some(effort) = cfg["effort"]
        .as_str()
        .filter(|e| !e.is_empty() && *e != cur_effort)
    {
        let res = call(
            state,
            "session/set_config_option",
            json!({"sessionId": sid, "configId": "thought_level", "value": effort}),
        );
        if res.is_ok() {
            state.lock().unwrap().effort = effort.into();
        }
    }
    let next_level = cfg["level"].as_str().unwrap_or(&prev_level).to_string();
    let effective = if next_level == "auto" && !auto_avail {
        "ask"
    } else {
        next_level.as_str()
    };
    let want_mode = if effective == "auto" && cfg["summary"] != true && cfg["sealed"] != true {
        "auto"
    } else {
        "default"
    };
    if want_mode != cur_mode {
        let _ = call(
            state,
            "session/set_mode",
            json!({"sessionId": sid, "modeId": want_mode}),
        );
        state.lock().unwrap().current_mode = want_mode.into();
    }
    state.lock().unwrap().level = effective.into();
    Ok(())
}

fn from_server(state: &Shared, v: Value) {
    if v["method"].is_string() {
        if v.get("id").is_some() {
            perm::handle_request(&mut state.lock().unwrap(), v);
        } else {
            updates::handle_notification(&mut state.lock().unwrap(), v);
        }
        return;
    }
    let mut st = state.lock().unwrap();
    let Some(then) = v["id"].as_u64().and_then(|id| st.pending.remove(&id)) else {
        return;
    };
    let result = if let Some(err) = v.get("error") {
        let code = err["code"].as_i64().unwrap_or(-1);
        let msg = err["message"].as_str().unwrap_or("request failed").into();
        Err((code, msg))
    } else {
        Ok(v["result"].clone())
    };
    match then {
        Pending::Wait(tx) => drop(tx.send(result)),
        Pending::Reply(cid) => reply(&cid, result.err().map(|(_, m)| m), None),
        Pending::Prompt { cid, compact } => {
            flush_buffers(&mut st);
            if compact {
                st.in_turn = false;
                st.compacting = false;
                emit("brigadier.compaction", json!({"state": "done"}));
                reply(&cid, result.err().map(|(_, m)| m), None);
                return;
            }
            st.prompts = st.prompts.saturating_sub(1);
            reply(&cid, result.as_ref().err().map(|(_, m)| m.clone()), None);
            // A later prompt carries the turn on; a question holds it for its answer.
            let asking = st.asked
                && !st.stopped
                && result
                    .as_ref()
                    .is_ok_and(|r| r["stopReason"] != "cancelled");
            if st.prompts > 0 || asking {
                return;
            }
            st.in_turn = false;
            match result {
                Ok(r) => {
                    let stop = s(&r, &["stopReason"]);
                    let ok = matches!(stop, "" | "end_turn" | "max_tokens");
                    let err = (!ok && stop != "cancelled").then(|| format!("Stopped: {stop}"));
                    emit(
                        "brigadier.turn_end",
                        json!({"ok": ok, "usage": r["usage"], "error": err}),
                    );
                }
                Err((code, msg)) => {
                    emit(
                        "brigadier.turn_end",
                        json!({"ok": false, "code": code, "error": msg}),
                    );
                }
            }
            if !st.open_bg.is_empty() {
                let ids: Vec<&str> = st.open_bg.iter().map(String::as_str).collect();
                emit("brigadier.pending", json!(ids));
            }
        }
    }
}
