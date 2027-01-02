//! Antigravity CLI probe, which opens no chat, as agy keeps each one on disk: `agy models` for
//! sign-in, models and thinking levels, a short-lived `agy acp` for images and plan, and
//! `agy usage --json` for account quota buckets.

use super::super::{
    Check, Limit, ModelInfo, Who, canonical_effort_rank, mark_superseded, sort_efforts, version,
};
use crate::Run;
use brigadier_frames::system::{iso_ms, newer, run as bounded};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Output, Stdio};
use std::sync::mpsc::channel;
use std::thread;
use std::time::{Duration, Instant};

/// First release offering all entitled models to any ACP client and mid-turn prompt steering.
pub const MIN_VERSION: &str = "1.5.1";
/// First release providing `agy usage --json`.
const USAGE_MIN_VERSION: &str = "1.5.22";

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

/// Probes `agy` version, sign-in state, entitled models/efforts, plan tier, and usage limits.
pub fn check(spec: &Run, exe: &Path, cwd: &Path) -> Result<Check, String> {
    let ver = version(exe, cwd)?;
    if !ver.is_empty() && newer(MIN_VERSION, &ver) {
        return Err(format!(
            "Antigravity CLI {ver} is older than {MIN_VERSION}. Update with `agy update`."
        ));
    }
    let env = super::control::usage_env(spec, exe);
    let api_key = env
        .iter()
        .any(|(k, v)| k == "GEMINI_API_KEY" && !v.trim().is_empty());
    let want_usage = !api_key && !ver.is_empty() && !newer(USAGE_MIN_VERSION, &ver);
    let home = super::control::check_home(spec);
    // agy leaves a log there each start, and this runs every minute.
    let _ = std::fs::remove_dir_all(home.join(".gemini/antigravity-cli/log"));
    let (listed, probed, raw_usage) = thread::scope(|s| {
        let usage_job = want_usage.then(|| s.spawn(|| usage_raw(exe, cwd, &env)));
        let probe_job = s.spawn(|| probe_acp(&home, exe, &env, 20));
        let listed = list_models(exe, cwd, &env);
        let probed =
            (probe_job.join()).unwrap_or_else(|_| Err("Antigravity's check failed".into()));
        let raw_usage = usage_job.and_then(|j| j.join().ok().flatten());
        (listed, probed, raw_usage)
    });
    let Some(listed) = listed? else {
        return Ok(Check {
            version: ver,
            signed_in: Some(false),
            ..Check::default()
        });
    };
    let (images, plan) = probed?;
    let models = parse_models(&listed, images);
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

/// Runs one of agy's own commands, in `cwd` where it's there.
fn run_agy(
    exe: &Path,
    cwd: &Path,
    env: &[(String, String)],
    args: &[&str],
    secs: u64,
) -> Result<Output, String> {
    let fallback = std::env::temp_dir();
    let mut cmd = brigadier_frames::spawn::windowless(exe);
    cmd.args(args)
        .env_clear()
        .envs(env.iter().map(|(k, v)| (k, v)))
        .current_dir(if cwd.is_dir() { cwd } else { &fallback });
    bounded(&mut cmd, secs)
}

/// The (id, name) rows of `agy models`, its default first; `Ok(None)` when signed out.
fn list_models(
    exe: &Path,
    cwd: &Path,
    env: &[(String, String)],
) -> Result<Option<Vec<(String, String)>>, String> {
    let out = run_agy(exe, cwd, env, &["models"], 20)?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        if auth_needed(0, &err) {
            return Ok(None);
        }
        let last = err.lines().rfind(|l| !l.trim().is_empty());
        return Err(last.unwrap_or("Antigravity didn't list its models").into());
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let rows = text.lines().filter_map(|l| l.split_once('\t'));
    let rows = rows.map(|(id, name)| (id.trim().into(), name.trim().into()));
    Ok(Some(rows.collect()))
}

/// Whether agy takes images, and the plan, from a short-lived `agy acp` in the check's own `home`:
/// `session/list` reads every chat there is, which in the user's own can take minutes.
fn probe_acp(
    home: &Path,
    exe: &Path,
    env: &[(String, String)],
    secs: u64,
) -> Result<(Option<bool>, Option<String>), String> {
    let mut command = brigadier_frames::spawn::windowless(exe);
    command
        .args(["acp", "--app-data-dir", "antigravity-cli", "--gemini-dir"])
        .arg(home.join(".gemini"))
        .env_clear()
        .envs(env.iter().map(|(k, v)| (k, v)))
        // No sign-in of its own may open a browser: agy finds the system's opener on the PATH.
        .env("PATH", "")
        .current_dir(home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    // Grouped, or ending its tree would leave agy itself, and waiting on it could take for good.
    let mut child = brigadier_frames::spawn::grouped(&mut command)
        .map(brigadier_frames::spawn::Tree)
        .map_err(|e| format!("Antigravity didn't start: {e}"))?;
    let mut stdin = child.0.stdin.take().ok_or("no stdin")?;
    let stdout = BufReader::new(child.0.stdout.take().ok_or("no stdout")?);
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
    )
    .map_err(|(_, msg)| msg)?;
    let images = init["agentCapabilities"]["promptCapabilities"]["image"].as_bool();
    // `authenticate` names the plan of a login that's there, and would start a new one if it isn't.
    let plan = call("session/list", json!({}))
        .and_then(|_| call("authenticate", json!({"methodId": "oauth-personal"})))
        .ok()
        .and_then(|v| Some(v["_meta"]["antigravity"]["tier"]["name"].as_str()?.into()))
        .filter(|t: &String| !t.is_empty());
    Ok((images, plan))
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

/// Folds the rows of `agy models` into Brigadier's `ModelInfo` as agy's own picker does: a model
/// listed once per effort (`<id>-high`, "Name (High)") is one, unless `<id>` is a row itself.
fn parse_models(listed: &[(String, String)], images: Option<bool>) -> Vec<ModelInfo> {
    let current = listed.first().map_or("", |(id, _)| id.as_str());
    let level = |id: &str, of: &str| -> Option<String> {
        let lvl = id.strip_prefix(of)?.strip_prefix('-')?;
        canonical_effort_rank(lvl).map(|_| lvl.into())
    };
    let efforts_of =
        |of: &str| -> Vec<String> { listed.iter().filter_map(|(id, _)| level(id, of)).collect() };
    let mut entries: Vec<(String, String)> = vec![];
    for (id, name) in listed.iter().filter(|(id, _)| !placeholder(id)) {
        let family = (id.rsplit_once('-').map(|(f, _)| f))
            .filter(|f| level(id, f).is_some() && efforts_of(f).len() > 1)
            .filter(|f| !listed.iter().any(|(other, _)| other == f));
        let (id, name) = match family {
            Some(f) => (f, name.rsplit_once(" (").map_or(name.as_str(), |(n, _)| n)),
            None => (id.as_str(), name.as_str()),
        };
        if !entries.iter().any(|(had, _)| had == id) {
            entries.push((id.into(), name.into()));
        }
    }
    let mut models: Vec<ModelInfo> = entries
        .into_iter()
        .map(|(id, name)| {
            let mut efforts = efforts_of(&id);
            sort_efforts(&mut efforts);
            let default_effort = level(current, &id);
            ModelInfo {
                name: if name.is_empty() { id.clone() } else { name },
                default: id == current || default_effort.is_some(),
                id,
                efforts,
                default_effort,
                images,
                ..ModelInfo::default()
            }
        })
        .collect();
    mark_superseded(&mut models);
    models
}

/// Reads raw JSON from `agy usage --json` (1.5.22+).
fn usage_raw(exe: &Path, cwd: &Path, env: &[(String, String)]) -> Option<Value> {
    let out = run_agy(exe, cwd, env, &["usage", "--json"], 15).ok()?;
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
