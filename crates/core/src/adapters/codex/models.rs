//! Requests to a short-lived app-server, or a pooled one for deletes: Codex's own model list [D128, D129], `model/list` being its
//! documented list, paged, with each model's efforts; and its thread delete [D35].

use super::super::{
    Adapter, Check, Failed, Limit, ModelInfo, Who, base_env, mark_superseded, memory,
};
use super::archive;
use crate::Run;
use brigadier_frames::spawn::{Tree, grouped, windowless};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{ChildStdin, Stdio};
use std::sync::Mutex;
use std::sync::mpsc::{Receiver, channel};
use std::thread;
use std::time::{Duration, Instant};

/// The name Codex records as a thread's originator.
pub(super) const CLIENT: &str = "brigadier";

/// One request's result, or the server's error message; the same for no answer in time.
type Call<'a> = &'a mut dyn FnMut(&str, Value) -> Result<Value, String>;

/// An app-server of its own, ended when dropped, a wrapper's real one too.
struct Server {
    _child: Tree,
    stdin: ChildStdin,
    rx: Receiver<Value>,
    id: u64,
    /// It stopped answering or its pipe broke: it serves no more.
    broken: bool,
}

impl Server {
    /// Started and initialized within `deadline`; None when it wouldn't.
    fn start(spec: &Run, exe: &Path, cwd: &Path, deadline: Instant) -> Option<Server> {
        let mut command = windowless(exe);
        command
            .args(["app-server"])
            .env_clear()
            .envs(base_env(spec, exe, &super::Codex.login_keys(spec)))
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = Tree(grouped(&mut command).ok()?);
        let (stdin, out) = (child.0.stdin.take(), child.0.stdout.take());
        let (tx, rx) = channel::<Value>();
        let mut server = Server {
            _child: child,
            stdin: stdin?,
            rx,
            id: 0,
            broken: false,
        };
        let out = BufReader::new(out?);
        thread::spawn(move || {
            for v in out
                .lines()
                .map_while(Result::ok)
                .filter_map(|l| serde_json::from_str(&l).ok())
            {
                if tx.send(v).is_err() {
                    break;
                }
            }
        });
        let client = json!({"clientInfo": {"name": CLIENT, "version": env!("CARGO_PKG_VERSION")}});
        server.call("initialize", client, deadline).ok()?;
        Some(server)
    }

    fn call(&mut self, method: &str, params: Value, deadline: Instant) -> Result<Value, String> {
        self.id += 1;
        let id = self.id;
        let late = |s: &mut Server| {
            s.broken = true;
            format!("Codex didn't answer {method}")
        };
        let line = json!({"id": id, "method": method, "params": params});
        if let Err(e) = writeln!(self.stdin, "{line}") {
            self.broken = true;
            return Err(e.to_string());
        }
        loop {
            let Some(left) = deadline.checked_duration_since(Instant::now()) else {
                return Err(late(self));
            };
            let Ok(v) = self.rx.recv_timeout(left) else {
                return Err(late(self));
            };
            if v["id"] != id || v.get("method").is_some() {
                continue;
            }
            return match v["error"]["message"].as_str() {
                Some(e) => Err(e.to_string()),
                None => v.get("result").cloned().ok_or_else(|| late(self)),
            };
        }
    }
}

/// The app-server leaves opening the page to its client, so only Brigadier opens it.
pub(super) fn sign_in(exe: &Path) -> Result<(), String> {
    let run = Run::own_login(&crate::Spec::default());
    let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(30);
    let mut server = Server::start(&run, exe, &cwd, deadline).ok_or("Codex didn't start.")?;
    let login = server.call("account/login/start", json!({"type": "chatgpt"}), deadline)?;
    let page = login["authUrl"]
        .as_str()
        .filter(|s| s.starts_with("https://auth.openai.com/") && !s.contains(char::is_whitespace))
        .ok_or("Codex didn't send a sign-in page.")?;
    let id = login["loginId"]
        .as_str()
        .ok_or("Codex didn't start sign-in.")?;
    println!("{page}");
    for event in server.rx.iter() {
        let result = &event["params"];
        if event["method"] == "account/login/completed" && result["loginId"] == id {
            return if result["success"] == true {
                Ok(())
            } else if result["error"] == "Login timed out" {
                Err("Page expired. Retry opens a new one.".into())
            } else {
                Err(result["error"].as_str().unwrap_or("Sign-in failed.").into())
            };
        }
    }
    Err("Codex stopped before sign-in finished.".into())
}

/// Runs `work` against an app-server of its own; None when it wouldn't start. Bounded to `secs` in all.
fn short_lived<T>(
    spec: &Run,
    exe: &Path,
    cwd: &Path,
    secs: u64,
    work: impl FnOnce(Call) -> T,
) -> Option<T> {
    let deadline = Instant::now() + Duration::from_secs(secs);
    let mut server = Server::start(spec, exe, cwd, deadline)?;
    Some(work(&mut |method, params| {
        server.call(method, params, deadline)
    }))
}

/// App-servers kept for a run of thread deletes, one per Codex and home, each with its last use:
/// a bulk delete starts one, not one per thread.
type Pool = HashMap<(PathBuf, PathBuf), (Server, Instant)>;
static POOL: Mutex<Option<Pool>> = Mutex::new(None);
/// How long one waits unused before it ends.
const IDLE: Duration = Duration::from_secs(5);

/// One request to the pooled server for `spec`'s Codex and home, started if none is; one that
/// stops answering is ended and the request tried once more on a fresh one. None when none would start.
pub(super) fn pooled(
    spec: &Run,
    exe: &Path,
    cwd: &Path,
    method: &str,
    params: Value,
) -> Option<Result<Value, String>> {
    let key = (
        exe.to_path_buf(),
        super::super::cli_home(spec, ".codex", ""),
    );
    let pool = || POOL.lock().unwrap_or_else(|e| e.into_inner());
    let mut kept = pool().get_or_insert_default().remove(&key).map(|s| s.0);
    let mut done = None;
    for _ in 0..2 {
        let deadline = Instant::now() + Duration::from_secs(30);
        let Some(mut server) = kept
            .take()
            .or_else(|| Server::start(spec, exe, cwd, deadline))
        else {
            break;
        };
        done = Some(server.call(method, params.clone(), deadline));
        if !server.broken {
            let mut all = pool();
            let all = all.get_or_insert_default();
            let reap = all.is_empty();
            all.insert(key, (server, Instant::now()));
            if reap {
                thread::spawn(reaper);
            }
            break;
        }
    }
    done
}

/// Ends each pooled server once idle, and itself once none is left.
fn reaper() {
    loop {
        thread::sleep(Duration::from_secs(1));
        let mut all = POOL.lock().unwrap_or_else(|e| e.into_inner());
        let Some(all) = all.as_mut() else { return };
        all.retain(|_, (_, used)| used.elapsed() < IDLE);
        if all.is_empty() {
            return;
        }
    }
}

/// Its models, the default first, who is signed in (`account/read`, which hands out no token) and
/// its usage limits (`account/rateLimits/read`); None when the probe failed. Bounded to `secs` in all.
pub fn list(spec: &Run, exe: &Path, cwd: &Path, secs: u64) -> Option<Check> {
    let found = short_lived(spec, exe, cwd, secs, |call| {
        let (mut models, mut cursor) = (vec![], Value::Null);
        loop {
            let page = call("model/list", json!({"cursor": cursor})).ok()?;
            models.extend(page["data"].as_array().cloned().unwrap_or_default());
            cursor = page["nextCursor"].clone();
            if cursor.is_null() {
                break;
            }
        }
        let read = call("account/read", json!({})).unwrap_or_default();
        // Who by the account its limits are kept under, not a workspace's display name.
        let mut account = read["account"].clone();
        if let Some(id) = read["workspaceRouting"]["chatgptAccountId"].as_str() {
            account["accountId"] = id.into();
        }
        let limits = call("account/rateLimits/read", Value::Null).ok();
        let draws = call("modelProvider/capabilities/read", json!({})).ok();
        Some((models, account, limits, draws))
    });
    let (mut models, account, limits, draws) = found??;
    keep_tier(&models);
    models.sort_by_key(|m| m["isDefault"] != true);
    let mut models: Vec<ModelInfo> = models.iter().map(info).collect();
    // Its image tool is the provider's, so every model makes images or none does [D298].
    let draws = draws.and_then(|c| c["imageGeneration"].as_bool());
    models
        .iter_mut()
        .for_each(|m| m.draws = draws.map(|d| d && m.images != Some(false)));
    mark_superseded(&mut models);
    let mut who = Who::read(&account, ["email", "planType", "accountId"]);
    who.plan = who.plan.as_deref().and_then(plan_name);
    let usage = limits.as_ref().map(usage);
    let how = match account["type"].as_str().unwrap_or("") {
        "chatgpt" => "ChatGPT account",
        "apiKey" => "API key",
        other => other,
    };
    Some(Check {
        models,
        how: how.into(),
        who,
        usage,
        ..Check::default()
    })
}

/// The bucket for all its models; others meter one.
const MAIN: &str = "codex";

/// Its rate limits, the old app's reading: each bucket's primary and secondary window, the main
/// bucket's by name alone, another's with what it meters and the model id it names.
pub(super) fn usage(read: &Value) -> Vec<Limit> {
    let main = &read["rateLimits"];
    let buckets: Vec<(&str, &Value)> = match read["rateLimitsByLimitId"].as_object() {
        Some(by_id) if !by_id.is_empty() => by_id.iter().map(|(id, b)| (id.as_str(), b)).collect(),
        _ => vec![(main["limitId"].as_str().unwrap_or(MAIN), main)],
    };
    let mut found = vec![];
    for (id, bucket) in buckets {
        let what = (bucket["limitName"].as_str()).or(bucket["normalModelSlug"].as_str());
        for slot in ["primary", "secondary"] {
            let w = &bucket[slot];
            let Some(used) = w["usedPercent"].as_f64() else {
                continue;
            };
            let minutes = w["windowDurationMins"].as_u64();
            let label = match minutes {
                Some(300) => "5-hour".to_string(),
                Some(10_080) => "Weekly".to_string(),
                Some(m) if m % 1_440 == 0 => format!("{}-day", m / 1_440),
                Some(m) if m % 60 == 0 => format!("{}-hour", m / 60),
                Some(m) => format!("{m}-minute"),
                None => slot.to_string(),
            };
            let name = match id == MAIN {
                true => label,
                false => format!("{label} · {}", what.unwrap_or(id)),
            };
            let resets = w["resetsAt"].as_u64().map(|s| s * 1000);
            let models = (id != MAIN)
                .then(|| {
                    bucket["normalModelSlug"]
                        .as_str()
                        .map(|m| vec![m.to_string()])
                })
                .flatten();
            found.push(Limit {
                models,
                ..Limit::new(name, used, resets, minutes, id != MAIN)
            });
        }
    }
    Limit::ordered(found)
}

/// Its fast service tier's id, as its last check's `model/list` had it.
pub fn fast_tier() -> String {
    std::fs::read_to_string(tier_file()).unwrap_or_else(|_| "priority".into())
}

fn tier_file() -> std::path::PathBuf {
    crate::data_dir().join("agents/codex.tier")
}

/// The fast tier a model's list names.
fn fast(m: &Value) -> Option<&Value> {
    (m["serviceTiers"].as_array()?.iter()).find(|t| {
        t["name"]
            .as_str()
            .is_some_and(|n| n.eq_ignore_ascii_case("fast"))
    })
}

/// Keeps the fast tier's id for the next turns, where the list has one.
fn keep_tier(models: &[Value]) {
    let id = models.iter().find_map(|m| fast(m)?["id"].as_str());
    if let Some(id) = id.filter(|id| *id != fast_tier()) {
        let path = tier_file();
        let _ = std::fs::create_dir_all(path.parent().unwrap());
        if let Err(e) = crate::write_atomic(&path, id.as_bytes()) {
            eprintln!("Codex's fast tier wasn't kept: {e}");
        }
    }
}

/// Codex's own delete of a thread and the agents it spawned. Ok only on its word that they're gone:
/// done now, or one of its two "unknown thread" answers, given only with no row and no rollout left.
/// A spawned agent's row goes in the one transaction with its root's [D35, D244]. Anything else
/// keeps the session, to try again.
pub fn delete(spec: &Run, exe: &Path, cwd: &Path, thread: &str) -> Result<(), String> {
    match pooled(spec, exe, cwd, "thread/delete", json!({"threadId": thread})) {
        Some(Ok(_)) => Ok(()),
        Some(Err(e)) if e.starts_with("thread not found") || e.starts_with("no rollout found") => {
            Ok(())
        }
        Some(Err(e)) => Err(format!("Codex couldn't delete thread {thread}: {e}")),
        None => Err(format!(
            "Codex's server didn't start, so thread {thread} can't be removed."
        )),
    }
}

/// A new thread holding `conv` up to its completed turn `turn`, inclusive; `conv` itself is left
/// as it was, so the same message can be rewound to again [D384]. No answer can't say it wasn't made.
pub fn fork(spec: &Run, exe: &Path, cwd: &Path, conv: &str, turn: &str) -> Result<String, Failed> {
    let params = json!({"threadId": conv, "lastTurnId": turn, "excludeTurns": true,
        "config": {"memories.generate_memories": memory(spec)}});
    let fork = || {
        short_lived(spec, exe, cwd, 30, |call| {
            call("thread/fork", params.clone())
                .map_err(|e| (e.starts_with("Codex didn't answer"), e))
        })
    };
    let mut made = fork();
    if matches!(&made, Some(Err((false, e))) if archive::hidden(e))
        && archive::restore(conv).is_ok()
    {
        made = fork();
        archive::leave(conv, memory(spec));
    }
    match made {
        Some(Ok(v)) => (v["thread"]["id"].as_str().map(String::from))
            .inspect(|id| archive::leave(id, memory(spec)))
            .ok_or_else(|| Failed::Uncertain("Codex's fork named no thread".into())),
        Some(Err((true, e))) => Err(Failed::Uncertain(e)),
        Some(Err((false, e))) => Err(Failed::Refused(e)),
        None => Err(Failed::Refused("Codex's server didn't start".into())),
    }
}

/// A fork that was never heard about goes, so nothing is left behind unrecorded [D35]. Only what
/// Brigadier forked goes: a fork made elsewhere isn't ours to delete. The original is untouched
/// either way; a list that fails, or names no originator, can leave one fork, which nothing resumes.
pub fn drop_fork(spec: &Run, exe: &Path, cwd: &Path, conv: &str, resume: &str, at: u64) {
    let found = short_lived(spec, exe, cwd, 30, |call| {
        // One made just before a crash may be archived by now.
        let mut all = vec![];
        for archived in [false, true] {
            let page = call("thread/list", json!({"limit": 50, "archived": archived})).ok()?;
            all.extend(page["data"].as_array().cloned().unwrap_or_default());
        }
        let made = (all.into_iter())
            .filter(|t| t["forkedFromId"] == conv && t["id"] != resume && t["originator"] == CLIENT)
            .filter(|t| t["createdAt"].as_u64().is_some_and(|s| s >= at / 1000));
        for thread in made {
            let _ = call("thread/delete", json!({"threadId": thread["id"]}));
        }
        Some(())
    });
    if found.flatten().is_none() {
        eprintln!("Codex: couldn't list threads to clear a fork of {conv}");
    }
}

fn info(m: &Value) -> ModelInfo {
    let efforts = m["supportedReasoningEfforts"]
        .as_array()
        .into_iter()
        .flatten();
    ModelInfo {
        id: m["id"].as_str().unwrap_or("").into(),
        name: m["displayName"].as_str().unwrap_or("").into(),
        local: false,
        efforts: efforts
            .filter_map(|e| e["reasoningEffort"].as_str().map(String::from))
            .collect(),
        auto: None,
        default_effort: m["defaultReasoningEffort"].as_str().map(String::from),
        images: (m["inputModalities"].as_array()).map(|i| i.iter().any(|m| m == "image")),
        // The provider's, set by `list`.
        draws: None,
        fast: fast(m).map(|t| t["description"].as_str().unwrap_or("").into()),
        legacy: !m["upgrade"].is_null(),
        window: m["contextWindow"].as_u64().or(m["context_window"].as_u64()),
        cost: None,
        default: m["isDefault"] == true,
        // Its upgrade info: a move it advises, with a retirement time where it has one [D487].
        retiring: m["upgradeInfo"].as_object().map(|u| {
            let at = u.get("retirementAt").and_then(Value::as_u64);
            // A Unix time, in seconds unless it's already as large as milliseconds.
            let at = at.map(|t| if t < 100_000_000_000 { t * 1000 } else { t });
            json!({"at": at, "to": u.get("model")})
        }),
    }
}

/// Its plan as the old app named it; None for one it can't name (`unknown`).
fn plan_name(plan: &str) -> Option<String> {
    Some(match plan {
        "" | "unknown" => return None,
        "prolite" => "Pro Lite".into(),
        "promax" => "Pro Max".into(),
        p if p.contains("business") => "Business".into(),
        p if p.starts_with("ent") => "Enterprise".into(),
        // "edu_plus", "sci": by its own words.
        p => (p.split('_').filter(|w| w.is_ascii() && !w.is_empty()))
            .map(|w| w[..1].to_ascii_uppercase() + &w[1..])
            .collect::<Vec<_>>()
            .join(" "),
    })
}
