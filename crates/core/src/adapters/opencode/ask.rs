//! One-shot non-interactive OpenCode prompt (`Adapter::ask_once`) for hand-off retrieval.

use super::control;
use crate::Run;
use brigadier_frames::system::home_path;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;

pub(super) static DELETE_LOCK: Mutex<()> = Mutex::new(());

/// Ephemeral `opencode run --standalone --archived --format json` reading its prompt from stdin
/// (avoiding Windows' 32 KB command-line limit and Unix argv exposure), with user providers
/// preserved, tools denied (`"permission": "deny"`), `system` loaded via `instructions`, and the
/// archived session always deleted afterward.
#[allow(clippy::too_many_arguments)]
pub fn ask_once(
    spec: &Run,
    exe: &Path,
    cwd: &Path,
    system: &Path,
    text: &str,
    secs: u64,
    keys: &[String],
    stop: &AtomicBool,
) -> super::super::AskResult {
    let fallback = std::env::temp_dir();
    let dir = if cwd.is_dir() {
        cwd
    } else {
        fallback.as_path()
    };
    let mut env = control::probe_env(exe, keys);
    let mut config: Value = env
        .iter()
        .find(|(k, _)| k == "OPENCODE_CONFIG_CONTENT")
        .and_then(|(_, v)| serde_json::from_str(v).ok())
        .unwrap_or_else(|| json!({"plugins": ["-opencode.config.compatibility"]}));
    if system.is_file() {
        config["instructions"] = json!([system.display().to_string()]);
    }
    config["permission"] = json!("deny");
    env.retain(|(k, _)| {
        !matches!(
            k.as_str(),
            "OPENCODE_CONFIG_CONTENT" | "XDG_DATA_HOME" | "XDG_STATE_HOME" | "OPENCODE_DB"
        )
    });
    env.push(("OPENCODE_CONFIG_CONTENT".into(), config.to_string()));
    env.push((
        "XDG_DATA_HOME".into(),
        dir.join("oc-data").display().to_string(),
    ));
    env.push((
        "XDG_STATE_HOME".into(),
        dir.join("oc-state").display().to_string(),
    ));
    let db = home_path(".local/share/opencode/opencode.db");
    let use_real_db = db.is_file();
    if use_real_db {
        env.push(("OPENCODE_DB".into(), db.display().to_string()));
    }

    let mut run = brigadier_frames::spawn::windowless(exe);
    run.args(["run", "--standalone", "--archived", "--format", "json"]);
    if let Some(model) = spec.model.as_deref().filter(|m| !m.is_empty()) {
        let m = match spec.effort.as_deref().filter(|e| !e.is_empty()) {
            Some(e) => format!("{model}#{e}"),
            None => model.to_string(),
        };
        run.args(["-m", &m]);
    }
    run.env_clear()
        .envs(env.iter().map(|(k, v)| (k, v)))
        .current_dir(dir);
    // Feed prompt via stdin so 70 KB retrieval prompts never hit Windows' 32 KB argv cap or leak in `ps`.
    let out = brigadier_frames::system::run_fed(&mut run, secs, stop, Some(text))?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    let mut reply = String::new();
    let mut err: Option<String> = None;
    let mut sid: Option<String> = None;
    let mut used = json!({});
    let model_key = spec.model.as_deref().unwrap_or("opencode");
    for line in stdout.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if sid.is_none()
            && let Some(s) = v["sessionID"].as_str().filter(|s| !s.is_empty())
        {
            sid = Some(s.to_string());
        }
        match v["type"].as_str().unwrap_or("") {
            "text" => {
                if let Some(t) = v["part"]["text"].as_str() {
                    reply.push_str(t);
                }
            }
            "step_finish" => {
                let t = &v["part"]["tokens"];
                if t.is_object() {
                    let prev = &used[model_key];
                    let add = |k: &str, v: u64| prev[k].as_u64().unwrap_or(0) + v;
                    let n = |val: &Value| val.as_u64().unwrap_or(0);
                    used[model_key] = json!({
                        "input": add("input", n(&t["input"])),
                        "cache_read": add("cache_read", n(&t["cache"]["read"])),
                        "cache_write": add("cache_write", n(&t["cache"]["write"])),
                        "cache_write_1h": 0,
                        "output": add("output", n(&t["output"]) + n(&t["reasoning"])),
                    });
                }
            }
            "error" if err.is_none() => {
                let m = v["error"]["message"]
                    .as_str()
                    .or_else(|| v["error"]["data"]["message"].as_str())
                    .unwrap_or("OpenCode request failed");
                err = Some(m.to_string());
            }
            _ => {}
        }
    }
    if use_real_db && let Some(id) = sid {
        let _guard = DELETE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut del = brigadier_frames::spawn::windowless(exe);
        del.args(["session", "delete", &id, "--standalone"])
            .env_clear()
            .envs(env.iter().map(|(k, v)| (k, v)))
            .current_dir(dir);
        let _ = brigadier_frames::system::run(&mut del, 15);
    }
    // Never accept partial streamed text after a reported error or non-zero exit.
    if let Some(e) = err {
        return Ok((
            Err(format!(
                "error: {}",
                e.chars().take(200).collect::<String>()
            )),
            used,
        ));
    }
    if !out.status.success() {
        let said = String::from_utf8_lossy(&[out.stdout, out.stderr].concat()).into_owned();
        return Err(format!(
            "OpenCode exited {}: {}",
            out.status,
            said.chars().take(200).collect::<String>()
        ));
    }
    if !reply.is_empty() {
        return Ok((Ok(reply), used));
    }
    let said = String::from_utf8_lossy(&[out.stdout, out.stderr].concat()).into_owned();
    Err(format!(
        "no OpenCode reply: {}",
        said.chars().take(200).collect::<String>()
    ))
}
