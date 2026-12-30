//! One-shot non-interactive Claude prompt (`Adapter::ask_once`) for hand-off retrieval/selection.

use crate::Run;
use brigadier_frames::system::s;
use serde_json::{Value, json};
use std::path::Path;

/// Print-mode run in the session's env, with tools/settings/session persistence disabled and
/// 5-minute prompt caching forced so helper calls never pay 1-hour cache writes.
pub fn ask_once(
    spec: &Run,
    exe: &Path,
    cwd: &Path,
    system: &Path,
    text: &str,
    secs: u64,
    stop: &std::sync::atomic::AtomicBool,
) -> super::super::AskResult {
    let mut env = super::control::env(spec, exe);
    env.retain(|(k, _)| !k.starts_with("CLAUDE") || k == "CLAUDE_CONFIG_DIR");
    env.push(("FORCE_PROMPT_CACHING_5M".into(), "1".into()));
    let mut run = brigadier_frames::spawn::windowless(exe);
    run.args(["-p", "--model", spec.model.as_deref().unwrap_or_default()])
        .args(["--effort", spec.effort.as_deref().unwrap_or_default()])
        .args([
            "--tools",
            "",
            "--strict-mcp-config",
            "--setting-sources",
            "",
        ])
        .args(["--no-session-persistence", "--output-format", "json"])
        .arg("--system-prompt-file")
        .arg(system)
        .env_clear()
        .envs(env)
        .current_dir(cwd);
    let out = brigadier_frames::system::run_fed(&mut run, secs, stop, Some(text))?;
    let v: Value = serde_json::from_slice(&out.stdout).map_err(|_| {
        let said = String::from_utf8_lossy(&[out.stdout, out.stderr].concat()).into_owned();
        format!("no JSON: {}", said.chars().take(200).collect::<String>())
    })?;
    // `modelUsage` has every request the run made; only `usage` says which cache writes were 1-hour.
    let mut hour = v["usage"]["cache_creation"]["ephemeral_1h_input_tokens"]
        .as_u64()
        .unwrap_or(0);
    let mut used = json!({});
    for (model, u) in v["modelUsage"].as_object().into_iter().flatten() {
        let n = |k: &str| u[k].as_u64().unwrap_or(0);
        let wrote = n("cacheCreationInputTokens");
        let long = hour.min(wrote);
        hour -= long;
        used[model] = json!({
            "input": n("inputTokens"),
            "cache_read": n("cacheReadInputTokens"),
            "cache_write": wrote - long,
            "cache_write_1h": long,
            "output": n("outputTokens"),
        });
    }
    let reply = s(&v, &["result"]).to_string();
    let reply = match v["is_error"] == true {
        true => Err(format!(
            "error: {}",
            reply.chars().take(200).collect::<String>()
        )),
        false => Ok(reply),
    };
    Ok((reply, used))
}
