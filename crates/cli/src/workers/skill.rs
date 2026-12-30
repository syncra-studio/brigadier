//! `brigadier skill run` [D47, D60]: a skill or command run on the agent that has it, as a worker of
//! the caller's in the caller's own folder (no worktree, branch or merge line), its first message
//! the command alone, on the adapter's own launch for the caller's account and level with
//! Brigadier's guards [D28]. The caller waits as `brigadier wait` does: the child's prompts and
//! questions come to it [D83], and its stop, or its shell gone, stops the child. A connector's
//! call through an agent's helper (`mcp/connectors.rs`) is one of these on its cheap model.

mod helper;

pub(super) use helper::started;
use helper::{again, helper, helper_lock, refresh, retire};
pub(crate) use helper::{close_helpers, helper_of};

use super::{Record, at_work, end, ended, link, record, records, refuse};
use crate::relay::skills::{self, NEVER};
use brigadier_core::archive::user_said;
use brigadier_core::{adapters, library};
use brigadier_frames::procs;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Mutex;

/// A run's wait, and its longest: a review takes minutes.
pub(super) const WAIT: u64 = 600;

/// Proposed: the most a connector's helper turn runs. Past it the turn is stopped, so one whose
/// connector never connected can't spend minutes writing calls it has no tool for.
pub(super) const CALL: u64 = 90;

/// The skill runs a caller's wait is on now: their results come to it, not into its turn.
static WAITING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

type Rows<'a> = &'a dyn Fn() -> Vec<Value>;
type Here<'a> = &'a dyn Fn() -> bool;

/// `skill run <name> [--on A] [--timeout S] [<args>…]` for session `me`'s agent.
pub fn run(data: &Path, me: &str, args: &[String], rows: Rows, here: Here) -> Value {
    let mut words = args.iter().map(String::as_str);
    let name = words
        .next()
        .unwrap_or("")
        .trim_start_matches('/')
        .to_string();
    let (mut on, mut secs, mut given) = (None, WAIT, vec![]);
    while let Some(w) = words.next() {
        match w {
            "--on" => on = words.next(),
            "--timeout" => match words.next().and_then(|s| s.parse::<u64>().ok()) {
                Some(s) if s > 0 => secs = s.min(WAIT),
                _ => return refuse("--timeout takes a whole number of seconds, at most 600."),
            },
            "--json" => {}
            w => given.push(w),
        }
    }
    if name.is_empty() || name.starts_with('-') {
        return refuse(
            "`brigadier skill run <name> [--on <agent>] [<args>…]`; `brigadier skill` lists them.",
        );
    }
    if NEVER.contains(&name.as_str()) {
        return refuse(&format!("/{name} is the user's to run, never an agent's."));
    }
    let (all, hidden) = skills::all(data, me);
    let found = all.iter().find(|k| k["name"] == name.as_str());
    if let (None, Some(off)) = (found, hidden.said(&name)) {
        return refuse(&off);
    }
    let Some(found) = found else {
        return refuse(&format!(
            "No skill or command {name:?}. `brigadier skill` lists them."
        ));
    };
    let file = Path::new(found["path"].as_str().unwrap_or(""));
    let text = std::fs::read_to_string(file).unwrap_or_default();
    if library::only_asked(file, &text) && !typed(data, me, &name) {
        return refuse(&format!(
            "Only the user starts the skill {name:?}, by typing /{name}, and they haven't in this chat."
        ));
    }
    // Where it runs: --on, else the caller's own agent where it has it, else the first that does.
    let mine = brigadier_core::load(data, me).ok().and_then(|s| {
        let f = brigadier_core::fold(&s.dir, true).ok()?.fold;
        Some(crate::models::next_agent(&s, &f).to_string())
    });
    let on_it = |a: &str| found["by"][a].is_object();
    let target = match on {
        Some(a) => a.to_string(),
        None if mine.as_deref().is_some_and(on_it) => mine.unwrap_or_default(),
        None => (found["on"].as_array().into_iter().flatten())
            .find_map(|a| a.as_str().map(String::from))
            .unwrap_or_default(),
    };
    if !on_it(&target) {
        return refuse(&format!(
            "{target} doesn't list {name}. `brigadier skill` marks where each runs."
        ));
    }
    let (kind, path) = (&found["by"][&target]["kind"], &found["by"][&target]["path"]);
    let model = match ready(data, me, &target, &name) {
        Ok(m) => m,
        Err(e) => return e,
    };
    let args = library::skill::joined(&given);
    let skill = json!({"name": name, "kind": kind, "path": path, "args": args});
    let flags = [
        ("--agent", target.clone()),
        ("--model", model),
        ("--title", format!("/{name}")),
        ("--skill", skill.to_string()),
        ("pinned", String::new()),
    ];
    let brief = format!("/{name} {args}").trim_end().to_string();
    go(data, me, &flags, &brief, secs, rows, here).0
}

/// Whether the user typed or picked `/name` in session `me` or the chat it works under.
fn typed(data: &Path, me: &str, name: &str) -> bool {
    let (chat, _) = super::place(data, me);
    let asked = format!("/{}", name.to_lowercase());
    [me, &chat].iter().any(|id| {
        (user_said(&brigadier_core::session_dir(data, id)).iter())
            .any(|t| t.split(' ').any(|w| w == asked))
    })
}

/// A connector's `tools` or `call`, asked of `agent`'s child on its cheap helper model with that
/// connector alone, on `account` (None: the one the caller's work there runs on): its answer, its
/// last message. The chat keeps that child for its later calls, which skip its start and connect
/// wait, one call at a time; it's drawn as the caller's tool row, never a worker [D215].
#[allow(clippy::too_many_arguments)]
pub fn connector(
    data: &Path,
    me: &str,
    agent: &str,
    account: Option<String>,
    (server, call): (&str, bool),
    ask: &str,
    rows: Rows,
    here: Here,
) -> Value {
    let model = adapters::get(agent).and_then(|a| a.reach()?.helper());
    let Some(model) = model else {
        return refuse(&format!("{agent:?} has no helper for a connector's call."));
    };
    if let Err(e) = ready(data, me, agent, server) {
        return e;
    }
    // A second call waits for the first, so one helper's answers never cross.
    let Ok(_one) = helper_lock(data, me, server, true) else {
        return refuse("Couldn't take this connector's turn: its lock didn't open.");
    };
    // Its caller stopped while it waited for the lock: nothing starts for it.
    if !here() {
        return refuse("Stopped before this call started.");
    }
    let since = brigadier_frames::log::now_ms();
    // The caller's conversation now: a renewal or a new one gets a fresh helper.
    let conv = brigadier_core::fold(&brigadier_core::session_dir(data, me), true)
        .ok()
        .and_then(|f| f.fold.resume.get(&f.fold.backend).cloned());
    // A call ends as its server's tool returns: its answer is that tool's own output [D62].
    let wait = || here() && !(call && ran(data, me, server, since).is_some());
    let here: Here = &wait;
    let kept = helper(data, me, agent, account.as_deref(), server, conv.as_deref())
        .and_then(|w| again(data, me, &w, server, ask, rows, here));
    let (reply, wid) = kept.unwrap_or_else(|| {
        let mut flags = vec![
            ("--agent", agent.to_string()),
            ("--model", model.into()),
            ("--title", server.into()),
            (
                "--skill",
                json!({ "connector": server, "conv": conv }).to_string(),
            ),
            ("pinned", String::new()),
        ];
        // On the account that holds the sign-in, "" the computer's own, else the caller's [D27].
        flags.extend(account.clone().map(|a| ("account", a)));
        go(data, me, &flags, ask, CALL, rows, here)
    });
    if let Some((w, row)) = ran(data, me, server, since).filter(|_| call) {
        drain(data, me, &w);
        return json!({"ok": true, "row": row});
    }
    // Out of time with its caller still there: stopped and never reused. `stopped` lets the
    // caller say where to fix it.
    if let Some(w) = wid.as_ref().filter(|_| reply["done"] == false && here()) {
        retire(data, me, w);
        let _ = end(data, me, w, "user");
        return json!({"ok": false, "stopped": CALL});
    }
    let answer = (wid
        .as_ref()
        .filter(|_| reply["done"] == true && reply["state"] != "asking"))
    .and_then(|w| {
        crate::relay::archive(data, w, false)
            .into_iter()
            .rev()
            .find(|e| e.from == "agent" && e.ts >= since)
    });
    if let Some(w) = &wid {
        refresh(data, me, w);
    }
    match answer {
        Some(e) => json!({"ok": true, "text": crate::agent::cap(&e.text)}),
        None => reply,
    }
}

/// The first call of `server`'s tool by one of the chat's helpers for it that started since
/// `since` (taken under the call's lock, so an earlier call's never counts) and ended; whose.
fn ran(data: &Path, me: &str, server: &str, since: u64) -> Option<(String, Value)> {
    (records(data, me).into_iter())
        .filter(|r| r.asked["skill"]["connector"] == server)
        .filter_map(|r| {
            let mut s = brigadier_core::thread::Saved::default();
            s.advance(&brigadier_core::session_dir(data, &r.wid), false)
                .ok()?;
            let row = (s.thread.items.iter()).find(|i| {
                i["kind"] == "tool"
                    && !i["server"].is_null()
                    && i["startedAt"].as_u64().is_some_and(|t| t >= since)
                    && !i["endedAt"].is_null()
            });
            Some((r.wid, row?.clone()))
        })
        .min_by_key(|(_, row)| row["startedAt"].as_u64())
}

/// Helper `wid`, no longer waited on once its tool returned: its reply is held from the chat
/// and dropped when it comes.
fn drain(data: &Path, me: &str, wid: &str) {
    let (data, me, wid) = (data.to_path_buf(), me.to_string(), wid.to_string());
    std::thread::spawn(move || {
        let _held = waiting(&data, &me, std::slice::from_ref(&wid));
        let until = std::time::Instant::now() + std::time::Duration::from_secs(CALL);
        while std::time::Instant::now() < until {
            let idle = !at_work(&data, &wid, &procs::all());
            if idle && super::take(&data, &me, &wid, None, false).is_some() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(300));
        }
    });
}

/// Whether the chat has a kept helper for `server` on `agent`'s `account`, alive for its next call.
pub fn kept(data: &Path, me: &str, agent: &str, account: &str, server: &str) -> bool {
    let conv = brigadier_core::fold(&brigadier_core::session_dir(data, me), true)
        .ok()
        .and_then(|f| f.fold.resume.get(&f.fold.backend).cloned());
    helper(data, me, agent, Some(account), server, conv.as_deref()).is_some()
}

/// Whether `agent` can run one now: installed, with a model the user lets work run on (else it
/// isn't signed in); that model.
fn ready(data: &Path, me: &str, agent: &str, what: &str) -> Result<String, Value> {
    let Some(a) = adapters::get(agent) else {
        return Err(refuse(&format!(
            "{agent:?} isn't an agent. `brigadier models` lists them."
        )));
    };
    if a.exe().is_none() {
        return Err(fail(
            &format!("{} isn't installed, so {what} can't run on it.", a.label()),
            "Install",
        ));
    }
    // An instance never checked has no models yet, as a start finds (`check_unchecked`).
    let cwd = brigadier_core::load(data, me)
        .map(|s| s.cwd)
        .unwrap_or_default();
    crate::routing::check_unchecked(data, &cwd);
    crate::routing::default_model(data, me, agent).ok_or_else(|| {
        let why = format!(
            "{} has no model you can use: sign in to it in Brigadier.",
            a.label()
        );
        fail(&why, "Accounts")
    })
}

/// Starts the child and waits for it: its result, its ask, or still working; its id once started.
fn go(
    data: &Path,
    me: &str,
    flags: &[(&str, String)],
    brief: &str,
    secs: u64,
    rows: Rows,
    here: Here,
) -> (Value, Option<String>) {
    let flag = |k: &str| (flags.iter().find(|(f, _)| *f == k)).map(|(_, v)| v.clone());
    // A worker starts no workers, but runs a skill or connector as its lead does; a run starts none.
    let started = match link(data, me) {
        Some(l) if l.asked["skill"].is_null() => super::ours(data, me, brief, &flag),
        _ => super::start(data, me, brief, &flag),
    };
    let Some(wid) = started["id"].as_str().map(String::from) else {
        let e = started["error"].as_str().unwrap_or("It didn't start.");
        let marked = if signs(e) {
            fail(e, "Accounts")
        } else {
            started.clone()
        };
        return (marked, None);
    };
    // Held at a usage limit: the user decides on its card, and its result comes by itself.
    if started["held"].is_string() {
        return (json!({"ok": true, "text": started["text"]}), Some(wid));
    }
    let what = flag("--title").unwrap_or_default();
    (after(data, me, &wid, &what, secs, rows, here), Some(wid))
}

/// Waits for started child `wid`, `what` by its title: its result, its ask, or still working.
pub(super) fn after(
    data: &Path,
    me: &str,
    wid: &str,
    what: &str,
    secs: u64,
    rows: Rows,
    here: Here,
) -> Value {
    let reply = crate::agent::wait::wait(data, me, &[wid.to_string()], Some(secs), rows, here);
    // A caller whose shell call ended (its timeout) gets the result later like any worker's; the
    // user's Stop and the session's end still stop the run (`still`, the family delete).
    let text = reply["text"].as_str().unwrap_or("").to_string();
    let how = link(data, wid).map(|l| l.last["how"].as_str().unwrap_or("").to_string());
    match how.as_deref().unwrap_or("") {
        "failed" | "refused" | "limit" if reply["state"] != "asking" => {
            let why = (text.lines())
                .find_map(|l| l.strip_prefix("It didn't start: "))
                .map_or_else(|| format!("`brigadier read {wid}` says why."), String::from);
            let marker = if how.as_deref() == Some("limit") || signs(&text) {
                "Accounts"
            } else {
                "Retry"
            };
            fail(&format!("{what} didn't finish: {why}"), marker)
        }
        _ if reply["state"] == "asking" => {
            json!({"ok": true, "state": "asking", "text": crate::agent::cap(&format!(
            "{text}\nThen `brigadier wait {wid}` for its result."))})
        }
        _ if reply["ok"] != true => reply.clone(),
        _ => json!({"ok": true, "done": reply["done"], "text": crate::agent::cap(&text)}),
    }
}

/// One plain line, its fix's button last: ` [Accounts]`, ` [Install]` or ` [Retry]`; the thread's
/// tool row draws it as that button (app/shared/words.ts `fixOf`).
fn fail(line: &str, fix: &str) -> Value {
    let line = line.lines().next().unwrap_or("").trim_end();
    json!({"ok": false, "error": format!("{line} [{fix}]")})
}

/// Whether an error is about signing in.
fn signs(e: &str) -> bool {
    let e = e.to_lowercase();
    [
        "sign in",
        "signed in",
        "signed-in",
        "log in",
        "login",
        "logged in",
        "authenticat",
        "api key",
    ]
    .iter()
    .any(|w| e.contains(w))
}

/// A skill run's launch options: a connector call's connector, a skill's file (its adapter loads
/// it where the child's own folders may not have it).
pub(super) fn opts(r: &Record) -> Vec<(String, String)> {
    let s = &r.asked["skill"];
    let opt = |k: &str, v: &Value| v.as_str().map(|v| (k.to_string(), v.to_string()));
    [
        opt("connector", &s["connector"]),
        opt("skill", &s["path"]),
        opt("scope", &s["project"]),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// A skill run's first message, as `send`'s args: the command alone, its chip naming its file
/// (Claude's `/<name>`, Codex's skill item, OpenCode's command), or a connector's ask.
pub(super) fn first(r: &Record) -> Option<Vec<String>> {
    let s = r.asked["skill"].as_object()?;
    let mut args: Vec<String> = ["send", &r.wid, &r.brief, "--cid", &r.cid]
        .map(String::from)
        .into();
    if let Some(name) = s.get("name").and_then(Value::as_str) {
        let kind = s.get("kind").and_then(Value::as_str).unwrap_or("command");
        let rest = s.get("args").and_then(Value::as_str).unwrap_or("");
        let chip = json!({"kind": "command", "type": kind, "id": format!("{kind}:{name}"),
            "label": format!("/{name}"), "path": s.get("path")});
        let rest = format!(" {rest}").trim_end().to_string();
        args.extend([
            "--parts".into(),
            json!({ "parts": [chip, rest], "attachmentIds": [] }).to_string(),
        ]);
    }
    Some(args)
}

/// After the user's Stop on a session: its turn alone ended, and its skill runs with it; the thread
/// says which of its workers still run, one click from stopping too [D3009, D3011].
pub fn still(data: &Path, id: &str) {
    let all = procs::all();
    let runs: Vec<String> = (records(data, id).into_iter())
        .filter(|r| r.asked["skill"].is_object())
        .filter(|r| r.state == "starting" || at_work(data, &r.wid, &all))
        .map(|r| r.wid)
        .collect();
    for w in &runs {
        let _ = end(data, id, w, "user");
    }
    if !runs.is_empty() {
        ended(data, id, &runs, "user");
    }
    let ids = super::working(data, id);
    if !ids.is_empty() {
        let still = json!({"event": "worker", "phase": "still", "ids": ids});
        super::note(data, id, still);
    }
}

/// Held while a wait is on skill runs among `ids`.
pub(crate) struct Waiting(Vec<String>);

pub(crate) fn waiting(data: &Path, me: &str, ids: &[String]) -> Waiting {
    let runs: Vec<String> = (ids.iter())
        .filter(|w| record(data, me, w).is_some_and(|r| r.asked["skill"].is_object()))
        .cloned()
        .collect();
    WAITING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .extend(runs.iter().cloned());
    Waiting(runs)
}

impl Drop for Waiting {
    fn drop(&mut self) {
        let mut waiting = WAITING.lock().unwrap_or_else(|e| e.into_inner());
        self.0.iter().for_each(|w| _ = waiting.remove(w));
    }
}

/// Whether worker `wid` is a skill run its caller waits on now.
pub(crate) fn waited(wid: &str) -> bool {
    WAITING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(wid)
}
