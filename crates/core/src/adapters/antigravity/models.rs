//! Antigravity CLI probe: short-lived `agy acp` handshake for models, thinking levels, and plan,
//! plus `agy usage --json` for account quota buckets.

use super::super::{
    Access, Check, Limit, ModelInfo, Who, is_free_plan, iso_ms, mark_superseded, s,
    setup::{newer, run as bounded},
    version,
};
use crate::Spec;
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::Stdio;
use std::sync::mpsc::channel;
use std::thread;
use std::time::{Duration, Instant};

/// First release offering all entitled models to any ACP client and mid-turn prompt steering.
pub const MIN_VERSION: &str = "1.5.1";
/// First release providing `agy usage --json`.
const USAGE_MIN_VERSION: &str = "1.5.22";

const EFFORT_ORDER: [&str; 6] = ["none", "low", "medium", "high", "xhigh", "max"];

/// Vendor owning `model`, for cross-company review routing (Title Case, matching every adapter;
/// `None` when unknown so an unidentifiable model is never treated as another company).
pub fn maker(model: &str) -> Option<&'static str> {
    let m = model.to_ascii_lowercase();
    if m.starts_with("claude") || m.contains("opus") || m.contains("sonnet") || m.contains("haiku")
    {
        Some("Anthropic")
    } else if m.starts_with("gpt")
        || m.starts_with("o1")
        || m.starts_with("o3")
        || m.starts_with("o4")
    {
        Some("OpenAI")
    } else if m.starts_with("gemini")
        || m.starts_with("gemma")
        || m.starts_with("imagen")
        || m.starts_with("veo")
        || m.starts_with("nano")
    {
        Some("Google")
    } else {
        None
    }
}

/// Fast/cheap model for quick one-shots, onboarding test prompts, and light jobs.
pub fn cheap(models: &[ModelInfo]) -> Option<String> {
    let find = |needle: &str| {
        models
            .iter()
            .find(|m| !m.legacy && m.id.to_ascii_lowercase().contains(needle))
            .map(|m| m.id.clone())
    };
    find("hydrogen")
        .or_else(|| find("flash"))
        .or_else(|| find("carbon"))
        .or_else(|| models.first().map(|m| m.id.clone()))
}

/// How the user's sign-in pays for running a model, from Antigravity's status check.
pub fn access(check: &Value, model: &Value) -> Access {
    if model["local"] == true {
        return Access::Local;
    }
    if s(check, &["how"]) == "API key" {
        return Access::PayPerUse;
    }
    match check["plan"].as_str().filter(|p| !p.is_empty()) {
        Some(p) if is_free_plan(p) => Access::Free,
        Some(_) => Access::Covered,
        None => Access::Unknown,
    }
}

/// Probes `agy` version, sign-in state, entitled models/efforts, plan tier, and usage limits.
pub fn check(spec: &Spec, exe: &Path, cwd: &Path) -> Result<Check, String> {
    let ver = version(exe, cwd)?;
    if !ver.is_empty() && newer(MIN_VERSION, &ver) {
        return Err(format!(
            "Antigravity CLI {ver} is older than {MIN_VERSION}. Update with `agy update`."
        ));
    }
    let env = super::control::env(spec, exe);
    let api_key = env
        .iter()
        .any(|(k, v)| k == "GEMINI_API_KEY" && !v.trim().is_empty());
    let want_usage = !api_key && !ver.is_empty() && !newer(USAGE_MIN_VERSION, &ver);
    let (probed, raw_usage) = thread::scope(|s| {
        let usage_job = want_usage.then(|| s.spawn(|| usage_raw(spec, exe, cwd)));
        let probed = probe_acp(spec, exe, cwd, &env, 20);
        let raw_usage = usage_job.and_then(|j| j.join().ok().flatten());
        (probed, raw_usage)
    });
    let Some((init, opened)) = probed? else {
        return Ok(Check {
            version: ver,
            signed_in: Some(false),
            ..Check::default()
        });
    };
    let images = init["agentCapabilities"]["promptCapabilities"]["image"].as_bool();
    let models = parse_models(&opened, images);
    let plan = opened["_meta"]["antigravity"]["tier"]["name"]
        .as_str()
        .filter(|t| !t.is_empty())
        .map(String::from);
    let how = if api_key { "API key" } else { "Google account" };
    let usage = raw_usage.as_ref().and_then(|v| parse_usage(v, &models));
    Ok(Check {
        version: ver,
        signed_in: Some(true),
        how: how.into(),
        who: Who {
            plan,
            ..Who::default()
        },
        models,
        usage,
        ..Check::default()
    })
}

/// Short-lived `agy acp` `initialize` + `session/new` (+ `session/close`).
/// Returns `Ok(None)` when unauthenticated (`-32000` / sign-in required).
fn probe_acp(
    spec: &Spec,
    exe: &Path,
    cwd: &Path,
    env: &[(String, String)],
    secs: u64,
) -> Result<Option<(Value, Value)>, String> {
    let mut args = vec!["acp".to_string()];
    args.extend(super::control::account_flags(spec));
    let fallback = std::env::temp_dir();
    let dir = if cwd.is_dir() {
        cwd
    } else {
        fallback.as_path()
    };
    let mut child = brigadier_frames::spawn::windowless(exe)
        .args(&args)
        .env_clear()
        .envs(env.iter().map(|(k, v)| (k, v)))
        .current_dir(dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Antigravity didn't start: {e}"))?;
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
    let deadline = Instant::now() + Duration::from_secs(secs);
    let mut next_id = 0_u64;
    let mut call = |method: &str, params: Value| -> Result<Value, (i64, String)> {
        next_id += 1;
        let id = next_id;
        let req = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        writeln!(stdin, "{req}")
            .and_then(|_| stdin.flush())
            .map_err(|e| (-1, e.to_string()))?;
        loop {
            let Some(left) = deadline.checked_duration_since(Instant::now()) else {
                return Err((-1, format!("Antigravity didn't answer {method}")));
            };
            let v = rx
                .recv_timeout(left)
                .map_err(|_| (-1, format!("Antigravity didn't answer {method}")))?;
            if v["id"] != id || v.get("method").is_some() {
                continue;
            }
            if let Some(err) = v.get("error") {
                let code = err["code"].as_i64().unwrap_or(-1);
                let msg = err["message"].as_str().unwrap_or("request failed").into();
                return Err((code, msg));
            }
            return v
                .get("result")
                .cloned()
                .ok_or_else(|| (-1, format!("empty reply for {method}")));
        }
    };
    let init = call(
        "initialize",
        json!({
            "protocolVersion": 1,
            "clientInfo": {"name": "brigadier", "title": "Brigadier", "version": env!("CARGO_PKG_VERSION")},
            "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false}
        }),
    );
    let res = match init {
        Err((code, msg)) if auth_needed(code, &msg) => Ok(None),
        Err((_, msg)) => Err(msg),
        Ok(init) => {
            let opened = call(
                "session/new",
                json!({"cwd": dir.display().to_string(), "mcpServers": []}),
            );
            match opened {
                Err((code, msg)) if auth_needed(code, &msg) => Ok(None),
                Err((_, msg)) => Err(msg),
                Ok(opened) => {
                    if let Some(sid) = opened["sessionId"].as_str() {
                        let _ = call("session/close", json!({"sessionId": sid}));
                    }
                    Ok(Some((init, opened)))
                }
            }
        }
    };
    drop(stdin);
    brigadier_frames::spawn::kill_tree(child.id());
    let _ = child.wait();
    res
}

/// agy's sentinel for a model it lost, never a real choice.
pub fn placeholder(id: &str) -> bool {
    id.trim().starts_with("MODEL_PLACEHOLDER_")
}

pub fn auth_needed(code: i64, msg: &str) -> bool {
    let lower = msg.to_ascii_lowercase();
    code == -32000
        || lower.contains("authentication required")
        || lower.contains("please sign in")
        || lower.contains("no browser is available")
}

/// Parses ACP `session/new` `configOptions` + `models.availableModels` into Brigadier's `ModelInfo`.
fn parse_models(opened: &Value, images: Option<bool>) -> Vec<ModelInfo> {
    let config = opened["configOptions"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let model_opt = config.iter().find(|o| o["id"] == "model");
    let thought_opt = config
        .iter()
        .find(|o| o["category"] == "thought_level" || o["id"] == "thought_level");
    let current_model = model_opt
        .and_then(|o| o["currentValue"].as_str())
        .or_else(|| opened["models"]["currentModelId"].as_str())
        .filter(|m| !placeholder(m))
        .unwrap_or("");
    let current_thought = thought_opt
        .and_then(|o| o["currentValue"].as_str())
        .map(String::from);
    let available: Vec<&str> = opened["models"]["availableModels"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| m["modelId"].as_str())
        .collect();
    // Not every sign-in or computer has its Auto mode, so the pickers offer it only where listed.
    let auto = opened["modes"]["availableModes"]
        .as_array()
        .map(|modes| modes.iter().any(|m| m["id"] == "auto"));
    let mut entries: Vec<(String, String)> = vec![];
    if let Some(opts) = model_opt.and_then(|o| o["options"].as_array()) {
        for opt in opts {
            if let Some(group) = opt["options"].as_array() {
                for item in group {
                    if let Some(id) = item["value"].as_str() {
                        entries.push((id.into(), s(item, &["name"]).into()));
                    }
                }
            } else if let Some(id) = opt["value"].as_str() {
                entries.push((id.into(), s(opt, &["name"]).into()));
            }
        }
    }
    if entries.is_empty() {
        for m in opened["models"]["availableModels"]
            .as_array()
            .into_iter()
            .flatten()
        {
            if let Some(id) = m["modelId"].as_str() {
                entries.push((id.into(), s(m, &["name"]).into()));
            }
        }
    }
    entries.retain(|(id, _)| !placeholder(id));
    let mut models: Vec<ModelInfo> = entries
        .into_iter()
        .map(|(id, name)| {
            let prefix = format!("{id}-");
            let mut efforts: Vec<String> = available
                .iter()
                .filter_map(|full| full.strip_prefix(&prefix))
                .filter(|lvl| EFFORT_ORDER.contains(lvl))
                .map(String::from)
                .collect();
            efforts.sort_by_key(|e| {
                EFFORT_ORDER
                    .iter()
                    .position(|x| x == e)
                    .unwrap_or(usize::MAX)
            });
            efforts.dedup();
            let is_default = id == current_model || current_model.starts_with(&prefix);
            let default_effort = if efforts.is_empty() || !is_default {
                None
            } else {
                current_thought
                    .clone()
                    .filter(|t| efforts.contains(t))
                    .or_else(|| {
                        available
                            .iter()
                            .find(|&&a| a == current_model)
                            .and_then(|a| a.strip_prefix(&prefix))
                            .filter(|s| efforts.iter().any(|e| e == s))
                            .map(String::from)
                    })
            };
            // Its window where its list says one: under its own id, else an effort's variant of it
            // (`<id>-high`), else the base an effort-suffixed id names.
            let listed = opened["models"]["availableModels"]
                .as_array()
                .into_iter()
                .flatten();
            let effort = |m: &str, base: &str| {
                (m.strip_prefix(base).and_then(|r| r.strip_prefix('-')))
                    .is_some_and(|e| EFFORT_ORDER.contains(&e))
            };
            let window = (listed.into_iter())
                .filter(|m| m["contextWindow"].is_u64())
                .filter_map(|m| Some((m["modelId"].as_str()?, m)))
                .filter(|(m, _)| *m == id || effort(m, &id) || effort(&id, m))
                .min_by_key(|(m, _)| *m != id)
                .and_then(|(_, m)| m["contextWindow"].as_u64());
            ModelInfo {
                name: if name.is_empty() { id.clone() } else { name },
                window,
                id,
                efforts,
                default_effort,
                images,
                auto,
                default: is_default,
                ..ModelInfo::default()
            }
        })
        .collect();
    mark_superseded(&mut models);
    models
}

/// Reads raw JSON from `agy usage --json` (1.5.22+).
fn usage_raw(spec: &Spec, exe: &Path, cwd: &Path) -> Option<Value> {
    let fallback = std::env::temp_dir();
    let dir = if cwd.is_dir() {
        cwd
    } else {
        fallback.as_path()
    };
    let mut cmd = brigadier_frames::spawn::windowless(exe);
    cmd.args(["usage", "--json"])
        .env_clear()
        .envs(super::control::usage_env(spec, exe))
        .current_dir(dir);
    let out = bounded(&mut cmd, 15).ok()?;
    if !out.status.success() {
        return None;
    }
    let v: Value = serde_json::from_slice(&out.stdout).ok()?;
    (v["status"] == "SUCCESS").then_some(v)
}

/// Converts `agy usage --json` payload into Brigadier `Limit` rows.
pub fn parse_usage(v: &Value, models: &[ModelInfo]) -> Option<Vec<Limit>> {
    let groups = v["command"]["data"]["groups"].as_array()?;
    let gemini_groups = groups
        .iter()
        .filter(|g| {
            g["name"]
                .as_str()
                .unwrap_or("")
                .to_ascii_lowercase()
                .contains("gemini")
        })
        .count();
    let mut limits = vec![];
    for group in groups {
        let raw_name = group["name"].as_str().unwrap_or("").trim();
        let lower = raw_name.to_ascii_lowercase();
        let is_gemini = lower.contains("gemini");
        let trimmed_gemini = raw_name
            .strip_suffix(" Models")
            .or_else(|| raw_name.strip_suffix(" models"))
            .unwrap_or(raw_name)
            .trim();
        let group_name = if is_gemini && gemini_groups <= 1 {
            "Gemini"
        } else if is_gemini {
            trimmed_gemini
        } else if lower.contains("claude") && lower.contains("gpt") {
            "Claude & GPT"
        } else {
            raw_name
        };
        let group_models: Vec<String> = models
            .iter()
            .filter(|m| {
                let g = maker(&m.id) == Some("Google");
                if is_gemini { g } else { !g }
            })
            .map(|m| m.id.clone())
            .collect();
        let scoped = groups.len() > 1;
        for bucket in group["buckets"].as_array().into_iter().flatten() {
            let Some(remaining) = bucket["remaining_fraction"].as_f64() else {
                continue;
            };
            if !remaining.is_finite() {
                continue;
            }
            let (label, minutes) = match bucket["window"].as_str().unwrap_or("") {
                "5h" => ("5-hour", Some(300)),
                "weekly" => ("Weekly", Some(10_080)),
                _ => (bucket["name"].as_str().unwrap_or("Quota").trim(), None),
            };
            let name = match (scoped, group_name.is_empty()) {
                (true, false) => format!("{label} · {group_name}"),
                _ => label.into(),
            };
            let resets = bucket["reset_time"]
                .as_str()
                .and_then(iso_ms)
                .filter(|&ms| ms > 0);
            let used = (1.0 - remaining) * 100.0;
            limits.push(Limit {
                models: (scoped && !group_models.is_empty()).then(|| group_models.clone()),
                ..Limit::new(name, used, resets, minutes, scoped)
            });
        }
    }
    (!limits.is_empty()).then(|| Limit::ordered(limits))
}
