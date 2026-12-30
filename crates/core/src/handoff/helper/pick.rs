//! Provider-neutral helper model picker (zero hardcoded model or vendor names).
//! Enforces privacy (never routes local/free chats to hosted/paid models, stays within the same
//! provider prefix on multi-provider catalogs), Settings › Routing rules (allowlists + effort
//! caps), and reads account-aware saved checks without overwriting `agents/<backend>.json`.

use crate::adapters::{Adapter, ModelInfo};
use crate::{Run, Spec};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub struct HelperChoice {
    pub model: String,
    pub keep_effort: Option<String>,
    pub light_effort: Option<String>,
    pub pick_effort: Option<String>,
    pub via: &'static str,
}

type ProbedModels = HashMap<(String, String), Vec<ModelInfo>>;

static LAST_FETCH_FAIL: Mutex<Option<Instant>> = Mutex::new(None);
static PROBED: Mutex<Option<ProbedModels>> = Mutex::new(None);
const FETCH_RETRY: Duration = Duration::from_secs(30 * 60);

/// Resolves the helper model & efforts from `setting` (`"auto"` or explicit `<model>:<effort>`),
/// strictly enforcing routing rules and local/free/same-provider privacy boundaries.
pub fn choose(
    spec: &Spec,
    a: &dyn Adapter,
    run: &Run,
    account_id: Option<&str>,
    setting: &str,
) -> Result<HelperChoice, String> {
    let model_allowed = |id: &str| {
        let mut r = run.clone();
        r.model = Some(id.to_string());
        r.effort = None;
        r.ruled(a.name()).is_ok()
    };
    let cap_effort = |model: &str, eff: Option<String>| -> Option<String> {
        let mut r = run.clone();
        r.model = Some(model.to_string());
        r.effort = eff;
        r.ruled(a.name()).ok().and_then(|ok| ok.effort.clone())
    };

    if let Some((model, effort)) = setting.split_once(':') {
        let (model, effort) = (model.trim(), effort.trim());
        if model.is_empty() {
            return Err("empty helper model".into());
        }
        if !model_allowed(model) {
            return Err(format!("helper model {model} is barred by routing rules"));
        }
        let eff = cap_effort(model, (!effort.is_empty()).then(|| effort.to_string()));
        return Ok(HelperChoice {
            model: model.to_string(),
            keep_effort: eff.clone(),
            light_effort: cap_effort(model, Some("low".into())),
            pick_effort: eff,
            via: "override",
        });
    }

    let data = crate::data_of(spec);
    let models = load_or_probe_models(&data, spec, a, run, account_id);
    let allowed: Vec<ModelInfo> = models
        .into_iter()
        .filter(|m| model_allowed(&m.id))
        .collect();
    let current: Vec<ModelInfo> = {
        let non_leg: Vec<ModelInfo> = allowed.iter().filter(|m| !m.legacy).map(clone_info).collect();
        if non_leg.is_empty() { allowed } else { non_leg }
    };

    // Privacy boundary: keep local sessions strictly local, keep multi-provider catalogs on the
    // session model's own provider prefix, and never jump between free and paid models.
    let cur_id = run.model.as_deref();
    let cur_info = cur_id.and_then(|id| current.iter().find(|m| m.id == id));
    let cur_prefix = cur_id.and_then(|id| id.split_once('/').map(|(p, _)| p));
    let cur_local = cur_info.is_some_and(|m| m.local);
    let cur_free = cur_info.is_some_and(|m| m.cost == Some(0.0));
    let cur_paid = cur_info.is_some_and(|m| m.cost.is_some_and(|c| c > 0.0));

    let scoped: Vec<ModelInfo> = current
        .iter()
        .filter(|m| {
            !(cur_local && !m.local)
                && cur_prefix
                    .is_none_or(|pref| m.id.split_once('/').map(|(p, _)| p) == Some(pref))
                && !(cur_free && m.cost.is_some_and(|c| c > 0.0))
                && !(cur_paid && m.cost == Some(0.0))
        })
        .map(clone_info)
        .collect();

    if cur_local {
        return fallback_own(cur_id, &scoped, &cap_effort, &model_allowed);
    }

    let (tb, eci) = load_benchmark_scores(&data);
    let prices = load_prices(&data);
    let score_on = |board: &HashMap<String, f64>, m: &ModelInfo| {
        lookup_norm(board, &m.name).or_else(|| lookup_norm(board, &m.id))
    };
    let best_tb = scoped.iter().filter_map(|m| score_on(&tb, m)).reduce(f64::max);
    let best_eci = scoped.iter().filter_map(|m| score_on(&eci, m)).reduce(f64::max);
    // Keep each benchmark board on its own scale (never compare 0-100 TB directly against 100-180 ECI).
    let rel_score = |m: &ModelInfo| -> Option<f64> {
        if let (Some(s), Some(best)) = (score_on(&tb, m), best_tb)
            && best > 0.0
        {
            return Some(s / best);
        }
        if let (Some(s), Some(best)) = (score_on(&eci, m), best_eci)
            && best > 0.0
        {
            return Some(s / best);
        }
        None
    };
    let price_of = |m: &ModelInfo| {
        m.cost
            .filter(|c| *c > 0.0)
            .or_else(|| lookup_norm(&prices, &m.name))
            .or_else(|| lookup_norm(&prices, &m.id))
    };

    let has_scores = best_tb.is_some() || best_eci.is_some();
    let eligible: Vec<&ModelInfo> = scoped
        .iter()
        .filter(|m| rel_score(m).is_some_and(|r| r >= 0.5))
        .collect();

    let picked = eligible
        .iter()
        .filter_map(|m| Some((*m, price_of(m)?, rel_score(m)?)))
        .min_by(|a, b| a.1.total_cmp(&b.1).then_with(|| b.2.total_cmp(&a.2)))
        .map(|(m, _, _)| (clone_info(m), "rule-price-bench"))
        .or_else(|| {
            let cheap_id = a.cheap(cur_id, &scoped)?;
            let m = scoped.iter().find(|m| m.id == cheap_id)?;
            let ok = !has_scores || rel_score(m).is_none_or(|r| r >= 0.5);
            ok.then(|| (clone_info(m), "rule-cheap"))
        })
        .or_else(|| {
            eligible
                .iter()
                .filter_map(|m| Some((*m, rel_score(m)?)))
                .min_by(|a, b| a.1.total_cmp(&b.1))
                .map(|(m, _)| (clone_info(m), "rule-bench-floor"))
        });

    if let Some((m, via)) = picked {
        let near_best = rel_score(&m).is_some_and(|r| r >= 0.75);
        return Ok(from_model(&m, via, near_best, &cap_effort));
    }
    fallback_own(cur_id, &scoped, &cap_effort, &model_allowed)
}

fn fallback_own(
    cur_id: Option<&str>,
    scoped: &[ModelInfo],
    cap_effort: &impl Fn(&str, Option<String>) -> Option<String>,
    model_allowed: &impl Fn(&str) -> bool,
) -> Result<HelperChoice, String> {
    let Some(id) = cur_id.filter(|id| model_allowed(id)) else {
        return Err("no helper model available".into());
    };
    let low = match scoped.iter().find(|m| m.id == id) {
        Some(m) => cap_effort(id, m.efforts.first().cloned()),
        None => cap_effort(id, Some("low".into())),
    };
    Ok(HelperChoice {
        model: id.to_string(),
        keep_effort: low.clone(),
        light_effort: low.clone(),
        pick_effort: low,
        via: "fallback-own",
    })
}

fn from_model(
    m: &ModelInfo,
    via: &'static str,
    near_best: bool,
    cap_effort: &impl Fn(&str, Option<String>) -> Option<String>,
) -> HelperChoice {
    let n = m.efforts.len();
    let at = |idx: usize| (n > 0).then(|| m.efforts[idx.min(n - 1)].clone());
    HelperChoice {
        model: m.id.clone(),
        keep_effort: cap_effort(&m.id, at(if near_best { 1 } else { 2 })),
        light_effort: cap_effort(&m.id, at(0)),
        pick_effort: cap_effort(&m.id, at(1)),
        via,
    }
}

/// Provider-neutral normalization: strips any generic `<vendor>/` path prefix and lowercases words.
fn norm_key(s: &str) -> String {
    let tail = s.rsplit('/').next().unwrap_or(s);
    let mut out = String::with_capacity(tail.len());
    let mut space = false;
    for ch in tail.chars() {
        if ch.is_alphanumeric() {
            if space && !out.is_empty() {
                out.push(' ');
            }
            out.extend(ch.to_lowercase());
            space = false;
        } else {
            space = true;
        }
    }
    out
}

/// Looks up `raw` by normalized key, falling back to stripping a leading family/brand word.
fn lookup_norm(map: &HashMap<String, f64>, raw: &str) -> Option<f64> {
    let k = norm_key(raw);
    if let Some(&v) = map.get(&k) {
        return Some(v);
    }
    k.split_once(' ')
        .filter(|(_, rest)| rest.contains(' '))
        .and_then(|(_, rest)| map.get(rest).copied())
}

fn insert_norm(map: &mut HashMap<String, f64>, raw: &str, val: f64) {
    let k = norm_key(raw);
    if k.is_empty() {
        return;
    }
    map.entry(k.clone()).or_insert(val);
    if let Some((_, rest)) = k.split_once(' ')
        && rest.contains(' ')
    {
        map.entry(rest.to_string()).or_insert(val);
    }
}

fn clone_info(m: &ModelInfo) -> ModelInfo {
    ModelInfo {
        id: m.id.clone(),
        name: m.name.clone(),
        efforts: m.efforts.clone(),
        default_effort: m.default_effort.clone(),
        default: m.default,
        legacy: m.legacy,
        local: m.local,
        cost: m.cost,
        window: m.window,
        auto: m.auto,
        ..ModelInfo::plain(&m.id, m.local)
    }
}

/// Reads the account-aware saved check via `crate::checked::kept_on`; if cold, probes once into
/// an in-memory cache without ever overwriting `agents/<backend>.json`.
fn load_or_probe_models(
    data: &Path,
    spec: &Spec,
    a: &dyn Adapter,
    run: &Run,
    account_id: Option<&str>,
) -> Vec<ModelInfo> {
    let cwd = Path::new(&spec.cwd);
    if let Some(c) = crate::checked::kept_on(data, a.name(), account_id, cwd)
        && let Some(ms) = parse_models(&c)
        && !ms.is_empty()
    {
        return ms;
    }
    let key = (
        format!("{}:{}", a.name(), account_id.unwrap_or("")),
        spec.cwd.clone(),
    );
    if let Some(cached) = PROBED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .and_then(|m| m.get(&key).map(|v| v.iter().map(clone_info).collect()))
    {
        return cached;
    }
    if crate::account::require_available(run).is_ok()
        && let Some(exe) = a.exe()
        && let Ok(chk) = a.check(run, &exe, cwd)
        && !chk.models.is_empty()
    {
        let copy: Vec<ModelInfo> = chk.models.iter().map(clone_info).collect();
        PROBED
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_or_insert_with(HashMap::new)
            .insert(key, copy);
        return chk.models;
    }
    vec![]
}

fn parse_models(entry: &Value) -> Option<Vec<ModelInfo>> {
    let arr = entry["models"].as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for m in arr {
        let Some(id) = m["id"].as_str() else { continue };
        let mut info = ModelInfo::plain(id, m["local"] == true);
        info.name = m["name"].as_str().unwrap_or(id).to_string();
        info.efforts = m["efforts"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|e| e.as_str().map(String::from))
            .collect();
        info.default_effort = m["default_effort"].as_str().map(String::from);
        info.default = m["default"] == true;
        info.legacy = m["legacy"] == true;
        info.cost = m["cost"].as_f64();
        out.push(info);
    }
    Some(out)
}

fn curl_json(url: &str, post_body: Option<&str>) -> Option<Vec<u8>> {
    if LAST_FETCH_FAIL
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .is_some_and(|at| at.elapsed() < FETCH_RETRY)
    {
        return None;
    }
    let mut cmd = std::process::Command::new(brigadier_frames::curl());
    cmd.args(["-sSfL", "--max-time", "10", "--max-filesize", "8388608"]);
    if let Some(body) = post_body {
        cmd.args(["-H", "Content-Type: application/json", "-d", body]);
    }
    cmd.args(["--", url]);
    let ok = brigadier_frames::system::run(&mut cmd, 15)
        .ok()
        .filter(|out| out.status.success())
        .map(|out| out.stdout);
    if ok.is_none() {
        *LAST_FETCH_FAIL.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
    }
    ok
}

fn load_benchmark_scores(data: &Path) -> (HashMap<String, f64>, HashMap<String, f64>) {
    let (mut tb, mut eci) = (HashMap::new(), HashMap::new());
    let (primary, fallback) = (data.join("benchmarks.json"), data.join("helper-bench.json"));
    let bytes = std::fs::read(&primary)
        .or_else(|_| std::fs::read(&fallback))
        .ok()
        .or_else(|| {
            let raw = curl_json(
                "https://ofhuhcpkvzjlejydnvyd.supabase.co/functions/v1/leaderboard-read",
                Some(r#"{"package":"terminal-bench/terminal-bench","name":"4-1-0"}"#),
            )?;
            let v: Value = serde_json::from_slice(&raw).ok()?;
            let mut models = serde_json::Map::new();
            for item in v["rows"].as_array()? {
                if item["status"].as_str() != Some("display")
                    || item["metadata"]["is_router"] == true
                {
                    continue;
                }
                let Some(label) = item["metadata"]["model_display"]["label"].as_str() else {
                    continue;
                };
                let Some(acc) = item["metrics"]["accuracy"]
                    .as_f64()
                    .filter(|a| a.is_finite() && (0.0..=100.0).contains(a))
                else {
                    continue;
                };
                let name = label.split('(').next().unwrap_or(label).trim();
                let key = norm_key(name);
                if key.is_empty() {
                    continue;
                }
                let entry = models
                    .entry(key)
                    .or_insert_with(|| json!({"name": name, "rows": []}));
                if let Some(arr) = entry["rows"].as_array_mut() {
                    arr.push(json!({"score": acc}));
                }
            }
            let doc = json!({"tb": {"models": models}}).to_string();
            let _ = std::fs::create_dir_all(data);
            let _ = crate::write_atomic(&fallback, doc.as_bytes());
            Some(doc.into_bytes())
        });
    let Some(v) = bytes.and_then(|b| serde_json::from_slice::<Value>(&b).ok()) else {
        return (tb, eci);
    };
    for (board, dst) in [("tb", &mut tb), ("eci", &mut eci)] {
        for m in v[board]["models"].as_object().into_iter().flatten().map(|(_, m)| m) {
            let name = m["name"].as_str().unwrap_or("");
            let best = m["rows"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|r| r["score"].as_f64())
                .reduce(f64::max);
            if let Some(s) = best
                && !name.is_empty()
            {
                insert_norm(dst, name, s);
            }
        }
    }
    (tb, eci)
}

fn load_prices(data: &Path) -> HashMap<String, f64> {
    let mut out = HashMap::new();
    let path = data.join("prices.json");
    let bytes = std::fs::read(&path).ok().or_else(|| {
        let raw = curl_json("https://models.dev/api.json", None)?;
        let parsed: Value = serde_json::from_slice(&raw).ok()?;
        let mut buckets: HashMap<String, Vec<f64>> = HashMap::new();
        for prov in parsed.as_object()?.values() {
            for (id, m) in prov["models"].as_object().into_iter().flatten() {
                if let Some(inp) = m["cost"]["input"]
                    .as_f64()
                    .filter(|&x| x.is_finite() && x > 0.0)
                {
                    for raw in m["name"].as_str().into_iter().chain(std::iter::once(id.as_str())) {
                        let k = norm_key(raw);
                        if !k.is_empty() {
                            buckets.entry(k).or_default().push(inp);
                        }
                    }
                }
            }
        }
        let mut models = serde_json::Map::new();
        for (k, mut xs) in buckets {
            xs.sort_by(f64::total_cmp);
            models.insert(k, json!(xs[xs.len() / 2]));
        }
        let doc = json!({"version": 1, "fetched_ms": brigadier_frames::log::now_ms(), "models": models})
            .to_string();
        let _ = std::fs::create_dir_all(data);
        let _ = crate::write_atomic(&path, doc.as_bytes());
        Some(doc.into_bytes())
    });
    let Some(v) = bytes.and_then(|b| serde_json::from_slice::<Value>(&b).ok()) else {
        return out;
    };
    if let Some(models) = v["models"].as_object() {
        for (k, p) in models {
            if let Some(inp) = p.as_f64().filter(|&x| x > 0.0) {
                insert_norm(&mut out, k, inp);
            }
        }
        return out;
    }
    for prov in v.as_object().into_iter().flatten().map(|(_, p)| p) {
        for (id, m) in prov["models"].as_object().into_iter().flatten() {
            if let Some(inp) = m["cost"]["input"].as_f64().filter(|&x| x > 0.0) {
                if let Some(name) = m["name"].as_str() {
                    insert_norm(&mut out, name, inp);
                }
                insert_norm(&mut out, id, inp);
            }
        }
    }
    out
}
