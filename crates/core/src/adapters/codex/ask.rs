//! One-shot non-interactive Codex prompt (`Adapter::ask_once`) for hand-off retrieval/selection.

use super::super::{Adapter, base_env};
use crate::Run;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::atomic::AtomicBool;

/// Ephemeral `codex exec` on `spec`'s login with no saved session, read-only sandbox, all sealed
/// tools (shell, multi-agent, apps, plugins, etc.) and web search disabled, and `system` passed as
/// `model_instructions_file`.
pub fn ask_once(
    spec: &Run,
    exe: &Path,
    cwd: &Path,
    system: &Path,
    text: &str,
    secs: u64,
    stop: &AtomicBool,
) -> super::super::AskResult {
    let fallback = std::env::temp_dir();
    let dir = if cwd.is_dir() {
        cwd
    } else {
        fallback.as_path()
    };
    let mut run = brigadier_frames::spawn::windowless(exe);
    run.args([
        "exec",
        "--ephemeral",
        "--ignore-user-config",
        "--skip-git-repo-check",
        "--no-subagents",
        "--json",
        "-s",
        "read-only",
        "-c",
        r#"approval_policy="never""#,
        "-c",
        r#"web_search="disabled""#,
        "-c",
        "tools.update_plan.enabled=false",
    ]);
    for feat in super::control::SEALED {
        run.args(["-c", &format!("features.{feat}=false")]);
    }
    if let Some(model) = spec.model.as_deref().filter(|m| !m.is_empty()) {
        run.args(["-m", model]);
    }
    if let Some(effort) = spec.effort.as_deref().filter(|e| !e.is_empty()) {
        let q = serde_json::to_string(effort).unwrap_or_else(|_| format!(r#""{effort}""#));
        run.args(["-c", &format!("model_reasoning_effort={q}")]);
    }
    if system.is_file() {
        let p = system.display().to_string();
        let q = serde_json::to_string(&p).unwrap_or_else(|_| format!(r#""{p}""#));
        run.args(["-c", &format!("model_instructions_file={q}")]);
    }
    run.arg("-C")
        .arg(dir)
        .arg("-")
        .env_clear()
        .envs(base_env(spec, exe, &super::Codex.login_keys(spec)))
        .current_dir(dir);
    let out = brigadier_frames::system::run_fed(&mut run, secs, stop, Some(text))?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    let (mut reply, mut final_reply, mut err) = (None, None, None);
    let mut used = json!({});
    let model_key = spec.model.as_deref().unwrap_or("codex");
    for line in stdout.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        match v["type"].as_str().unwrap_or("") {
            "item.completed" if v["item"]["type"] == "agent_message" => {
                if let Some(t) = v["item"]["text"].as_str() {
                    if v["item"]["phase"] == "final_answer" {
                        final_reply = Some(t.to_string());
                    } else {
                        reply = Some(t.to_string());
                    }
                }
            }
            "turn.failed" => {
                let m = v["error"]["message"]
                    .as_str()
                    .unwrap_or("Codex turn failed");
                err = Some(m.to_string());
            }
            "error" if err.is_none() => {
                if let Some(m) = v["message"].as_str() {
                    err = Some(m.to_string());
                }
            }
            "turn.completed" => {
                let u = &v["usage"];
                let cache_read = u["cached_input_tokens"].as_u64().unwrap_or(0);
                let cache_write = u["cache_write_input_tokens"].as_u64().unwrap_or(0);
                let input = u["input_tokens"]
                    .as_u64()
                    .unwrap_or(0)
                    .saturating_sub(cache_read)
                    .saturating_sub(cache_write);
                let output = u["output_tokens"].as_u64().unwrap_or(0);
                used[model_key] = json!({
                    "input": input,
                    "cache_read": cache_read,
                    "cache_write": cache_write,
                    "cache_write_1h": 0,
                    "output": output,
                });
            }
            _ => {}
        }
    }
    // Never accept earlier commentary/partial output after a failed turn or non-zero exit.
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
            "Codex exited {}: {}",
            out.status,
            said.chars().take(200).collect::<String>()
        ));
    }
    if let Some(ans) = final_reply.or(reply) {
        return Ok((Ok(ans), used));
    }
    let said = String::from_utf8_lossy(&[out.stdout, out.stderr].concat()).into_owned();
    Err(format!(
        "no Codex reply: {}",
        said.chars().take(200).collect::<String>()
    ))
}
