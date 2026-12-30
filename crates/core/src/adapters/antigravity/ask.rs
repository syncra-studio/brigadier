//! One-shot non-interactive Antigravity prompt (`Adapter::ask_once`) for hand-off retrieval.

use crate::Run;
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::channel;
use std::thread;
use std::time::{Duration, Instant};

/// Short-lived grouped `agy acp` session on `spec`'s login with tools disabled, strict model/
/// effort config enforcement, watchdog timeout/cancellation via `kill_tree`, and conversation
/// cleanup (`agy conversations clean`) so helper sessions leave no persisted history.
pub fn ask_once(
    spec: &Run,
    exe: &Path,
    cwd: &Path,
    system: &Path,
    text: &str,
    secs: u64,
    stop: &AtomicBool,
) -> super::super::AskResult {
    if stop.load(Ordering::SeqCst) {
        return Err("stopped".into());
    }
    let env = super::control::env(spec, exe);
    let mut args = vec!["acp".to_string()];
    args.extend(super::control::account_flags(spec));
    let fallback = std::env::temp_dir();
    let dir = if cwd.is_dir() {
        cwd
    } else {
        fallback.as_path()
    };
    let sys_text = std::fs::read_to_string(system).unwrap_or_default();
    let mut cmd = brigadier_frames::spawn::windowless(exe);
    cmd.args(&args)
        .env_clear()
        .envs(env.iter().map(|(k, v)| (k, v)))
        .current_dir(dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = brigadier_frames::spawn::grouped(&mut cmd)
        .map_err(|e| format!("Antigravity didn't start: {e}"))?;
    let pid = child.id();
    let deadline = Instant::now() + Duration::from_secs(secs);
    let done = Arc::new(AtomicBool::new(false));
    let done_w = Arc::clone(&done);
    // Dedicated watchdog kills the entire process group / Windows job on timeout or Stop even if
    // a synchronous stdin write or RPC blocks.
    let cancel_seen = Arc::new(AtomicBool::new(false));
    let cancel_w = Arc::clone(&cancel_seen);
    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    let stdout = BufReader::new(child.stdout.take().ok_or("no stdout")?);
    let (tx, rx) = channel::<Value>();
    thread::spawn(move || {
        for v in stdout
            .lines()
            .map_while(Result::ok)
            .filter_map(|l| serde_json::from_str(&l).ok())
        {
            if tx.send(v).is_err() {
                break;
            }
        }
    });

    let mut created_sid: Option<String> = None;
    let result = thread::scope(|scope| {
        scope.spawn(move || {
            while !done_w.load(Ordering::Acquire) {
                if stop.load(Ordering::SeqCst) {
                    cancel_w.store(true, Ordering::Release);
                    brigadier_frames::spawn::kill_tree(pid);
                    return;
                }
                if Instant::now() >= deadline {
                    brigadier_frames::spawn::kill_tree(pid);
                    return;
                }
                thread::sleep(Duration::from_millis(50));
            }
        });

        let mut next_id = 0_u64;
        let mut call =
            |method: &str, params: Value, chunks: Option<&mut String>| -> Result<Value, String> {
                if stop.load(Ordering::SeqCst) {
                    return Err("stopped".into());
                }
                next_id += 1;
                let id = next_id;
                let req = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
                writeln!(stdin, "{req}")
                    .and_then(|_| stdin.flush())
                    .map_err(|e| e.to_string())?;
                let mut collect = chunks;
                loop {
                    if stop.load(Ordering::SeqCst) {
                        return Err("stopped".into());
                    }
                    let Some(left) = deadline.checked_duration_since(Instant::now()) else {
                        return Err(format!("Antigravity didn't answer {method}"));
                    };
                    let step = left.min(Duration::from_millis(100));
                    let v = match rx.recv_timeout(step) {
                        Ok(v) => v,
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
                        Err(_) => return Err(format!("Antigravity closed before {method}")),
                    };
                    if v.get("method").is_some() && v.get("id").is_some() {
                        let deny = json!({
                            "jsonrpc": "2.0",
                            "id": v["id"],
                            "error": {"code": -32601, "message": "tools disabled for helper call"}
                        });
                        let _ = writeln!(stdin, "{deny}").and_then(|_| stdin.flush());
                        continue;
                    }
                    if v.get("method").and_then(Value::as_str) == Some("session/update") {
                        if let Some(buf) = collect.as_deref_mut() {
                            let u = &v["params"]["update"];
                            if u["sessionUpdate"] == "agent_message_chunk"
                                && let Some(t) = u["content"]["text"].as_str()
                            {
                                buf.push_str(t);
                            }
                        }
                        continue;
                    }
                    if v["id"] != id {
                        continue;
                    }
                    if let Some(err) = v.get("error") {
                        return Err(err["message"].as_str().unwrap_or("request failed").into());
                    }
                    return v
                        .get("result")
                        .cloned()
                        .ok_or_else(|| format!("empty reply for {method}"));
                }
            };

        let mut run_prompt = || -> super::super::AskResult {
            call(
                "initialize",
                json!({
                    "protocolVersion": 1,
                    "clientInfo": {"name": "brigadier", "title": "Brigadier", "version": env!("CARGO_PKG_VERSION")},
                    "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false}
                }),
                None,
            )?;
            let mut new_params = json!({"cwd": dir.display().to_string(), "mcpServers": []});
            let no_tools = "IMPORTANT: Do NOT call any tools, read files, or run commands. Reply with text only.";
            let prompt_text = if sys_text.trim().is_empty() {
                new_params["_meta"] =
                    json!({"antigravity": {"systemPrompt": {"append": no_tools}}});
                text.to_string()
            } else if sys_text.len() <= 8_000 {
                let append = format!("{sys_text}\n\n{no_tools}");
                new_params["_meta"] = json!({"antigravity": {"systemPrompt": {"append": append}}});
                text.to_string()
            } else {
                new_params["_meta"] =
                    json!({"antigravity": {"systemPrompt": {"append": no_tools}}});
                format!("{sys_text}\n\n{text}")
            };
            let opened = call("session/new", new_params, None)?;
            let sid = opened["sessionId"]
                .as_str()
                .ok_or("Antigravity gave no sessionId")?
                .to_string();
            created_sid = Some(sid.clone());
            // Fail closed if model or thought_level selection is rejected so we never run an
            // unintended flagship/default model or misattribute usage.
            if let Some(model) = spec.model.as_deref().filter(|m| !m.is_empty())
                && let Err(e) = call(
                    "session/set_config_option",
                    json!({"sessionId": sid, "configId": "model", "value": model}),
                    None,
                )
            {
                let _ = call("session/close", json!({"sessionId": sid}), None);
                return Err(format!("Antigravity refused model {model}: {e}"));
            }
            if let Some(effort) = spec.effort.as_deref().filter(|e| !e.is_empty())
                && let Err(e) = call(
                    "session/set_config_option",
                    json!({"sessionId": sid, "configId": "thought_level", "value": effort}),
                    None,
                )
            {
                let _ = call("session/close", json!({"sessionId": sid}), None);
                return Err(format!("Antigravity refused effort {effort}: {e}"));
            }
            let mut reply = String::new();
            let prompted = call(
                "session/prompt",
                json!({"sessionId": sid, "prompt": [{"type": "text", "text": prompt_text}]}),
                Some(&mut reply),
            );
            let _ = call("session/close", json!({"sessionId": sid}), None);
            let model_key = spec.model.as_deref().unwrap_or("antigravity");
            match prompted {
                Ok(res) => {
                    let u = &res["usage"];
                    let mut used = json!({});
                    if u.is_object() {
                        // Antigravity's `outputTokens` already includes `thoughtTokens`.
                        used[model_key] = json!({
                            "input": u["inputTokens"].as_u64().unwrap_or(0),
                            "cache_read": u["cachedReadTokens"].as_u64().unwrap_or(0),
                            "cache_write": u["cachedWriteTokens"].as_u64().unwrap_or(0),
                            "cache_write_1h": 0,
                            "output": u["outputTokens"].as_u64().unwrap_or(0),
                        });
                    }
                    Ok((Ok(reply), used))
                }
                Err(e) => Ok((
                    Err(format!(
                        "error: {}",
                        e.chars().take(200).collect::<String>()
                    )),
                    json!({}),
                )),
            }
        };

        let out = run_prompt();
        done.store(true, Ordering::Release);
        drop(stdin);
        brigadier_frames::spawn::kill_tree(pid);
        let _ = child.wait();
        out
    });

    // Delete the ephemeral helper conversation so no history survives outside `sessions/<id>/`.
    if let Some(sid) = created_sid {
        if let Some((_, home)) = &spec.account {
            let app = home.join("antigravity-acp");
            for rel in [
                format!("conversations/{sid}.db"),
                format!("conversations/{sid}.db-wal"),
                format!("conversations/{sid}.db-shm"),
                format!("annotations/{sid}.pbtxt"),
                format!("implicit/{sid}.pb"),
            ] {
                let _ = std::fs::remove_file(app.join(rel));
            }
            let _ = crate::os::remove_tree(&app.join("brain").join(&sid));
        } else {
            let mut clean = brigadier_frames::spawn::windowless(exe);
            clean
                .args(["conversations", "clean", "-y", &sid])
                .env_clear()
                .envs(super::control::usage_env(spec, exe))
                .current_dir(dir);
            let _ = brigadier_frames::system::run(&mut clean, 15);
        }
    }
    if cancel_seen.load(Ordering::Acquire) {
        return Err("stopped".into());
    }
    result
}
