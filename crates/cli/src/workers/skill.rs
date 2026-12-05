//! `brigadier skill run` [D47, D60]: a skill or command run on the agent that has it, as a worker of
//! the caller's in the caller's own folder (no worktree, branch or merge line), its first message
//! the command alone, on the adapter's own launch for the caller's account and level with
//! Brigadier's guards [D28]. The caller waits as `brigadier wait` does: the child's prompts and
//! questions come to it [D83], and its stop, or its shell gone, stops the child. A claude.ai
//! connector's call (`mcp/connectors.rs`) is one of these on Claude's cheap model.

use super::{Record, at_work, end, ended, link, record, records, refuse};
use crate::relay::skills::{self, NEVER};
use brigadier_core::adapters;
use brigadier_frames::procs;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Mutex;

/// A run's wait, and its longest: a review takes minutes.
const WAIT: u64 = 600;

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
    if let (None, Some(why)) = (found, hidden.why(&name)) {
        return refuse(&format!(
            "The skill {name:?} is {why} in Settings › Plugins."
        ));
    }
    let Some(found) = found else {
        return refuse(&format!(
            "No skill or command {name:?}. `brigadier skill` lists them."
        ));
    };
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
    let args = given.join(" ");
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

/// A connector's `tools` or `call`, asked of a Claude child on its cheap model with that connector
/// alone: its answer, its last message. The chat keeps that child for its later calls, which skip
/// its start and connect wait, one call at a time; it's drawn as the caller's tool row, never a
/// worker [D215].
pub fn connector(data: &Path, me: &str, server: &str, ask: &str, rows: Rows, here: Here) -> Value {
    use brigadier_core::adapters::claude::connector::{AGENT, MODEL};
    if let Err(e) = ready(data, me, AGENT, server) {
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
    let kept = helper(data, me, server, conv.as_deref())
        .and_then(|w| again(data, me, &w, server, ask, rows, here));
    let (reply, wid) = kept.unwrap_or_else(|| {
        let flags = [
            ("--agent", AGENT.to_string()),
            ("--model", MODEL.into()),
            ("--title", server.into()),
            (
                "--skill",
                json!({ "connector": server, "conv": conv }).to_string(),
            ),
            ("pinned", String::new()),
        ];
        go(data, me, &flags, ask, WAIT, rows, here)
    });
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

/// The most of its context a kept helper fills before the next call starts a fresh one: each call
/// adds its whole result.
const HELPER_CAP: u64 = 100_000;

/// Held while a chat's call to one connector runs; `wait` false: None while another holds it.
fn helper_lock(data: &Path, me: &str, server: &str, wait: bool) -> std::io::Result<std::fs::File> {
    let name: String = (server.chars())
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    let path = brigadier_core::session_dir(data, me).join(format!("connector-{name}.lock"));
    let file = (std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true))
    .open(path)?;
    match wait {
        true => file.lock()?,
        false => file.try_lock().map_err(std::io::Error::other)?,
    }
    Ok(file)
}

/// The chat's kept helper for `server`: started on the account a new one would run on now (the
/// caller's own), in the caller's conversation `conv`, its last call ended well, not paused, not
/// retired.
fn helper(data: &Path, me: &str, server: &str, conv: Option<&str>) -> Option<String> {
    use brigadier_core::adapters::claude::connector::AGENT;
    let spec = brigadier_core::load(data, me).ok()?;
    let f = brigadier_core::fold(&spec.dir, true).ok()?.fold;
    let account = crate::routing::account_for(data, &spec, &f, AGENT);
    (records(data, me).into_iter())
        .filter(|r| r.asked["skill"]["connector"] == server && r.state == "started")
        .filter(|r| r.asked["skill"]["retired"] != true && r.asked["skill"]["conv"] == json!(conv))
        // Its live account, which a switch at a limit moves, not the one it started on.
        .filter(|r| {
            let now = brigadier_core::fold(&brigadier_core::session_dir(data, &r.wid), true);
            let now = now.ok().and_then(|f| f.fold.accounts.get(AGENT).cloned());
            now.or_else(|| r.account.clone()).unwrap_or_default() == account
        })
        .filter(|r| {
            link(data, &r.wid).is_some_and(|l| {
                let bad = ["stopped", "failed", "refused", "limit", "context"];
                !l.paused && !bad.iter().any(|b| l.last["how"] == *b)
            })
        })
        .max_by_key(|r| r.at)
        .map(|r| r.wid)
}

/// The next call on kept helper `wid`, as the lead's message its result reports to: its reply, or
/// None where it couldn't be sent (a fresh helper takes it). One that died starts again on its
/// own conversation, as any worker's next message does.
fn again(
    data: &Path,
    me: &str,
    wid: &str,
    server: &str,
    ask: &str,
    rows: Rows,
    here: Here,
) -> Option<(Value, Option<String>)> {
    let cid = crate::control::new_cid();
    let (was, mut r) = (record(data, me, wid)?, record(data, me, wid)?);
    let (had, mut l) = (link(data, wid)?, link(data, wid)?);
    let dir = brigadier_core::session_dir(data, wid);
    r.cid = cid.clone();
    l.report.push(cid.clone());
    l.last = Value::Null;
    super::save(data, me, &r).ok()?;
    super::write_json(&dir.join("worker.json"), &l).ok()?;
    let sent = crate::run(data, &["send", wid, ask, "--cid", &cid].map(String::from));
    // Queued behind a call its caller stopped waiting for goes next, never twice. One not sent
    // leaves the helper as it was, and a fresh one takes the call.
    let took = |v: &Value| {
        matches!(
            v["result"].as_str(),
            Some("delivered" | "logged" | "sent" | "queued")
        )
    };
    // Its host never answered: it may still run, so it's neither rolled back nor sent again.
    if sent.as_ref().is_ok_and(|v| v["answered"] == false) {
        let why = "This call may not have reached the connector. Check before calling it again.";
        return Some((refuse(why), Some(wid.into())));
    }
    if !sent.as_ref().is_ok_and(took) {
        let _ = super::save(data, me, &was);
        let _ = super::write_json(&dir.join("worker.json"), &had);
        return None;
    }
    Some((
        after(data, me, wid, server, WAIT, rows, here),
        Some(wid.into()),
    ))
}

/// A kept helper whose context passed the cap ends, so the next call starts a fresh one.
fn refresh(data: &Path, me: &str, wid: &str) {
    let f = brigadier_core::fold(&brigadier_core::session_dir(data, wid), true);
    let used = f.ok().and_then(|f| f.fold.context?["used"].as_u64());
    if used.is_some_and(|u| u > HELPER_CAP) && !at_work(data, wid, &procs::all()) {
        retire(data, me, wid);
        let _ = end(data, me, wid, "user");
    }
}

/// Never reused again: the next call starts a fresh helper.
fn retire(data: &Path, me: &str, wid: &str) {
    if let Some(mut r) = record(data, me, wid) {
        r.asked["skill"]["retired"] = true.into();
        let _ = super::save(data, me, &r);
    }
}

/// Its parent's "started working" row, but a connector's helper's: the caller's tool row draws it.
pub(super) fn started(data: &Path, me: &str, r: &Record, receipt: &str) {
    if !r.asked["skill"]["connector"].is_string() {
        let note = json!({"event": "worker", "phase": "started", "id": r.wid, "title": r.title, "on": receipt});
        let _ = crate::owner::call(data, me, json!({"op": "note", "data": note}));
    }
}

/// Whether worker `wid` of `pid` is a connector's helper: no worker row or note draws it [D215].
pub(crate) fn helper_of(data: &Path, pid: &str, wid: &str) -> bool {
    record(data, pid, wid).is_some_and(|r| r.asked["skill"]["connector"].is_string())
}

/// The chat ends, as what its turns left running does [D100]: its kept helpers close, the next
/// call starting a fresh one; one in a call now is left to finish it.
pub(crate) fn close_helpers(data: &Path, id: &str) {
    for r in records(data, id) {
        let Some(server) = r.asked["skill"]["connector"].as_str() else {
            continue;
        };
        // One still on a call its caller stopped waiting for finishes it; its idle close ends it.
        if let Ok(_one) = helper_lock(data, id, server, false)
            && !at_work(data, &r.wid, &procs::all())
        {
            retire(data, id, &r.wid);
            let _ = crate::owner::call(data, &r.wid, json!({"op": "stop", "by": "idle"}));
        }
    }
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
    let started = super::start(data, me, brief, &flag);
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
fn after(data: &Path, me: &str, wid: &str, what: &str, secs: u64, rows: Rows, here: Here) -> Value {
    let reply = crate::agent::wait::wait(data, me, &[wid.to_string()], secs, rows, here);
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
/// (Claude's `/<name>`, Codex's skill item, OpenCode's command), or a connector's ask. A review's
/// discovery pass starts the same way, with its CLI's own review command (`review.cmd`).
pub(super) fn first(r: &Record) -> Option<Vec<String>> {
    let s = (r.asked["skill"].as_object()).or(r.review["cmd"].as_object())?;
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
            json!({ "parts": [chip, rest] }).to_string(),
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
    WAITING.lock().unwrap().extend(runs.iter().cloned());
    Waiting(runs)
}

impl Drop for Waiting {
    fn drop(&mut self) {
        let mut waiting = WAITING.lock().unwrap();
        self.0.iter().for_each(|w| _ = waiting.remove(w));
    }
}

/// Whether worker `wid` is a skill run its caller waits on now.
pub(crate) fn waited(wid: &str) -> bool {
    WAITING.lock().unwrap().contains(wid)
}
