//! OpenCode's helper [D159]: holds `opencode serve` for one session in the session's host, takes the
//! adapter's lines on stdin (each one HTTP request to its V2 API) and prints the server's events
//! for that session as lines, with the result of each request that names an id [D222].

use super::grants::{allow, asks, grant, granted, inside, read_brigadier};
use super::{events, http::Server};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io::{self, BufRead, Write};
use std::path::Path;
use std::process::{self, Child};
use std::sync::{Arc, Mutex};
use std::{mem, thread, time::Duration};

mod catch_up;
mod child;
mod inbox;
mod steps;
use catch_up::catch_up;

/// What the helper keeps while it runs: never written anywhere [D193].
#[derive(Default)]
pub(super) struct State {
    pub(super) session: String,
    /// Tool calls by session/message/call id: their name and input, which later events lack.
    tools: HashMap<String, Value>,
    /// Its subagents' sessions → the tool call that runs each, so their asks name it.
    children: HashMap<String, String>,
    /// Those sessions as OpenCode started them, their own subagents' too → whether it runs now.
    subs: HashMap<String, bool>,
    /// Requests waiting on the user that were printed: permission id → its ask; question form ids.
    pub(super) asked: HashMap<String, Value>,
    forms: HashSet<String>,
    /// The session's grants, `{action, save}`: answered `once` here, never saved [D193].
    pub(super) grants: Vec<Value>,
    /// Parts already printed, so a catch-up after a reconnect doesn't print them twice.
    seen: HashSet<String>,
    newest: String,
    busy: bool,
    /// The user's Stop, till the next message.
    stop: child::Stop,
    /// The session's permission rules as its server last took them.
    pub(super) rules: Value,
    /// Those of them the user's own settings hold.
    own: Vec<Value>,
    /// Its folder, where its commands and skills are listed.
    dir: String,
    /// The folders it may write beyond its own [C73].
    writes: Vec<String>,
    /// Background shells and model context windows (steps.rs).
    steps: steps::Steps,
    /// Steers OpenCode holds in its inbox, by its inbox id → Brigadier's cid: each is confirmed when
    /// OpenCode says it took it in (`session.inbox.delivered`), never when it was only accepted [D6].
    steering: HashMap<String, String>,
    /// Of those, the strip's rows waiting in its inbox for the turn's end (`delivery: "queue"`):
    /// withdrawn at a Stop, so they wait in the strip again [D75 T2].
    pub(super) queued: HashSet<String>,
}

pub(super) type Shared = Arc<Mutex<State>>;

pub fn run(args: &[String]) -> Result<(), String> {
    let exe = args
        .first()
        .ok_or("usage: brigadier helper opencode <opencode>")?;
    let password = brigadier_frames::system::uuid();
    let (server, state, _lease) = start(exe, &password)?;
    for line in io::stdin().lock().lines() {
        let Ok(c) = serde_json::from_str::<Value>(&line.map_err(|e| e.to_string())?) else {
            continue;
        };
        command(&server, &state, &c)?;
    }
    Ok(())
}

/// Starts its server and follows its events. The returned lease keeps the server alive: it stops
/// once the lease is dropped or this helper is gone.
pub(super) fn start(
    exe: &str,
    password: &str,
) -> Result<(Arc<Server>, Shared, Option<process::ChildStdin>), String> {
    std::fs::create_dir_all(super::data_home()).map_err(|e| e.to_string())?;
    let mut child = super::models::serve(
        &mut brigadier_frames::spawn::windowless(exe),
        password,
        false,
    )?;
    let lease = child.stdin.take();
    let (mut out, server) = super::models::dial(child.stdout.take(), password)?;
    thread::spawn(move || io::copy(&mut out, &mut io::stderr()));
    let server = Arc::new(server);
    let state = Shared::default();
    let child = Arc::new(Mutex::new(child));
    let (ready, connected) = std::sync::mpsc::channel();
    let (sv, st) = (server.clone(), state.clone());
    thread::spawn(move || listen(&sv, &st, &child, ready));
    // `listen` ends the helper if the server ends first; one that never connects ends with its lease.
    connected
        .recv_timeout(Duration::from_secs(30))
        .map_err(|_| "OpenCode's events never connected")?;
    steps::warm(&server, &state, None);
    Ok((server, state, lease))
}

/// One line from the adapter. A failed `must` line (the setup before a first message) ends the
/// helper, so no message runs on a setup it didn't take [D222].
pub(super) fn command(server: &Server, state: &Shared, c: &Value) -> Result<(), String> {
    if c["inbox"].is_object() {
        inbox::change(server, state, c);
        return Ok(());
    }
    // What waits in its inbox goes back to the strip before the Stop, never run after it.
    if c["interrupt"] == true {
        inbox::withdraw(server, state);
    }
    child::told(state, c);
    // A steer that goes with an answer joins the session that asked, a subagent's its own.
    let own = || state.lock().unwrap().session.clone();
    let session = c["session"].as_str().map_or_else(own, String::from);
    let at = |rest: &str| format!("/api/session/{session}{rest}");
    let (p, f) = (&c["permission"], &c["form"]);
    let (method, path, mut body) = if c["open"].is_object() {
        ("POST", "/api/session".into(), c["open"].clone())
    } else if c["model"].is_object() {
        ("POST", at("/model"), json!({"model": c["model"]}))
    } else if c["permissions"].is_array() {
        ("PATCH", at(""), json!({"permissions": c["permissions"]}))
    } else if c["title"].is_string() {
        ("PATCH", at(""), json!({"title": c["title"]}))
    } else if c["prompt"].is_object() || c["command"].is_object() {
        match c["command"].is_object() {
            // Its own command, the rest of the message its text [D164].
            true => ("POST", at("/command"), c["command"].clone()),
            false => ("POST", at("/prompt"), c["prompt"].clone()),
        }
    } else if c["synthetic"].is_object() {
        ("POST", at("/synthetic"), c["synthetic"].clone())
    } else if c["interrupt"] == true {
        ("POST", at("/interrupt"), Value::Null)
    } else if p.is_object() {
        let mut body = json!({"decision": p["decision"]});
        if p["message"].is_string() {
            body["message"] = p["message"].clone();
        }
        let path = format!(
            "/api/session/{}/permission/{}/reply",
            p["session"].as_str().unwrap_or(""),
            p["id"].as_str().unwrap_or("")
        );
        ("POST", path, body)
    } else if f.is_object() {
        let path = format!(
            "/api/session/{}/form/{}/reply",
            f["session"].as_str().unwrap_or(""),
            f["id"].as_str().unwrap_or("")
        );
        ("POST", path, json!({"answer": f["answer"]}))
    } else {
        return Ok(());
    };
    let id = c["id"].as_str();
    // Kept on the message, unseen by the model: proof it was taken in (`record::took`).
    if id.is_some() && (c["prompt"].is_object() || c["synthetic"].is_object()) {
        body["metadata"] = json!({"brigadier": id});
    }
    let result = server.request(method, &path, &body);
    // OpenCode's own Stop ends this session alone, and its subagents would work on.
    if c["interrupt"] == true {
        child::stop(server, state);
    }
    let error = match &result {
        Ok((code, _)) if *code < 300 => None,
        Ok((code, body)) if *code < 500 => {
            let v: Value = serde_json::from_str(body).unwrap_or_default();
            Some(
                v["message"]
                    .as_str()
                    .map_or(format!("OpenCode said {code}: {body}"), String::from),
            )
        }
        // A server error or a lost connection says nothing about whether it applied: no reply, so
        // it stays uncertain [D222].
        _ => {
            eprintln!("OpenCode {method} {path}: {result:?}");
            if c["must"] == true {
                process::exit(1);
            }
            return Ok(());
        }
    };
    // A steer accepted into the running turn's inbox is taken in at its next step, a queued one
    // after the turn's work: that says so.
    let queue = body["delivery"] == "queue";
    let inbox = (result.as_ref().ok())
        .filter(|_| error.is_none() && (body["delivery"] == "steer" || queue))
        .and_then(|(_, out)| serde_json::from_str::<Value>(out).ok())
        .and_then(|v| v["data"]["id"].as_str().map(String::from));
    match (id, inbox) {
        (Some(id), Some(inbox)) => inbox::answered(state, id, inbox, queue),
        (Some(id), None) => {
            say(json!({"type": "brigadier.reply", "data": {"id": id, "error": error}}))
        }
        _ => {}
    }
    // The request itself is gone: its card goes, never back for another answer.
    if let (Ok((404, _)), Some(gone)) = (&result, p["id"].as_str().or(f["id"].as_str())) {
        say(json!({"type": "brigadier.gone", "data": {"id": gone}}));
    }
    // Its id for this message is where a later rewind cuts [D384].
    if let (Ok((_, out)), None, true) = (
        &result,
        &error,
        c["prompt"].is_object() && c["session"].is_null(),
    ) {
        let v: Value = serde_json::from_str(out).unwrap_or_default();
        say(json!({"type": "brigadier.mark", "data": {"start": v["data"]["id"]}}));
    }
    if let Some(e) = error {
        if c["must"] == true {
            return Err(format!("OpenCode refused {method} {path}: {e}"));
        }
        return Ok(());
    }
    if let (Ok((_, out)), true) = (&result, c["open"].is_object()) {
        let v: Value = serde_json::from_str(out).unwrap_or_default();
        let session = brigadier_frames::system::s(&v, &["data", "id"]);
        // A new helper follows from here; earlier conversation turns are already in the log.
        let (code, body) = server
            .request(
                "GET",
                &format!("/api/session/{session}/message?limit=1"),
                &Value::Null,
            )
            .map_err(|e| e.to_string())?;
        if code >= 300 {
            return Err(format!(
                "OpenCode couldn't read the conversation tail: {code} {body}"
            ));
        }
        let tail: Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
        let mut st = state.lock().unwrap();
        st.session = session.into();
        st.newest = brigadier_frames::system::s(&tail["data"][0], &["id"]).into();
        st.grants = c["grants"].as_array().cloned().unwrap_or_default();
        st.dir = brigadier_frames::system::s(&c["open"], &["location", "directory"]).into();
        st.writes = serde_json::from_value(c["writes"].clone()).unwrap_or_default();
        let dir = st.dir.clone();
        drop(st);
        inbox::left_behind(server, state);
        super::commands::list(server, &dir);
    }
    if c["grant"].is_object() {
        grant(server, state, c["grant"].clone());
    }
    if c["permissions"].is_array() {
        let mut st = state.lock().unwrap();
        st.rules = c["permissions"].clone();
        st.own = c["own"].as_array().cloned().unwrap_or_default();
    }
    Ok(())
}

pub(super) fn say(v: Value) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{v}").and_then(|_| out.flush());
}

/// Follows the event stream for good. After a drop it catches up from the session's own record
/// and lists the waiting requests again, since the stream keeps nothing for a client that was away.
fn listen(
    server: &Arc<Server>,
    state: &Shared,
    child: &Mutex<Child>,
    ready: std::sync::mpsc::Sender<()>,
) {
    let (mut first, mut wait) = (true, 300);
    loop {
        let result = server.events(|v| {
            if v["type"] == "server.connected" {
                wait = 300; // a stream that held: its retries start over
                if !mem::take(&mut first) {
                    catch_up(server, state);
                }
                let _ = ready.send(());
            } else {
                event(server, state, v);
            }
        });
        if let Ok(Some(status)) = child.lock().unwrap().try_wait() {
            eprintln!("OpenCode's server ended ({status}); last stream error: {result:?}");
            process::exit(status.code().unwrap_or(1));
        }
        thread::sleep(Duration::from_millis(wait));
        wait = (wait * 2).min(10_000); // a server that keeps refusing isn't asked 3 times a second
    }
}

/// One event: the session's own (its reply's deltas only), and the requests of any of its sessions.
fn event(server: &Arc<Server>, state: &Shared, mut v: Value) {
    steps::window(server, state, &mut v);
    let mut st = state.lock().unwrap();
    let d = &v["data"];
    let kind = v["type"].as_str().unwrap_or("").to_string();
    if let Some(starts) = child::late(&mut st, &kind, d) {
        drop(st);
        return child::interrupt(server, d["sessionID"].as_str().filter(|_| starts));
    }
    match kind.as_str() {
        "permission.asked"
            if granted(&st.grants, d)
                || inside(&st.rules, &st.own, &st.dir, &st.writes, d)
                || read_brigadier(&st.own, &st.dir, &st.tools, d) =>
        {
            let d = d.clone();
            drop(st);
            return allow(server, &d);
        }
        "permission.asked" => {
            let id = d["id"].as_str().unwrap_or("").to_string();
            // OpenCode asks with a pipeline's parts; the card shows the command whole, as typed.
            let src = &d["source"];
            let call = format!(
                "{}/{}/{}",
                d["sessionID"].as_str().unwrap_or(""),
                src["messageID"].as_str().unwrap_or(""),
                src["id"].as_str().unwrap_or("")
            );
            let input = |k: &str| st.tools.get(&call).map(|t| t["input"][k].clone());
            let (command, at) = (input("command"), input("workdir").unwrap_or_default());
            let folder = Path::new(&st.dir).join(at.as_str().unwrap_or(""));
            if let Some(call) = (d["sessionID"].as_str()).and_then(|c| st.children.get(c)) {
                v["data"]["parent"] = call.as_str().into();
            }
            if let Some(command) = command.filter(Value::is_string) {
                v["data"]["command"] = command;
            }
            (v["data"]["cwd"], v["data"]["workdir"]) = (folder.display().to_string().into(), at);
            v["data"]["always"] = asks(&st.own, &st.dir, &v["data"]).into();
            if (events::server(&v).into_iter().flatten()).any(crate::allowed::given) {
                drop(st);
                return allow(server, &v["data"]);
            }
            st.asked.insert(id, v["data"].clone());
        }
        "permission.replied" => {
            let id = d["requestID"].as_str().unwrap_or("");
            st.asked.remove(id);
        }
        // A subagent's too: an answer with images steers into its own session.
        "session.inbox.delivered" | "session.inbox.cancelled"
            if d["sessionID"] == st.session.as_str()
                || st
                    .children
                    .contains_key(d["sessionID"].as_str().unwrap_or("")) =>
        {
            let took_back = kind == "session.inbox.cancelled";
            inbox::receipt(&mut st, d["inboxID"].as_str().unwrap_or(""), took_back);
        }
        "form.created" if d["form"]["metadata"]["kind"] == "question" => {
            st.forms
                .insert(d["form"]["id"].as_str().unwrap_or("").into());
            if let Some(call) = (d["form"]["sessionID"].as_str()).and_then(|c| st.children.get(c)) {
                v["data"]["form"]["parent"] = call.as_str().into();
            }
        }
        // One of a kind Brigadier can't show is cancelled, never left to hold its turn.
        "form.created" => {
            drop(st);
            let at = |k: &str| d["form"][k].as_str().unwrap_or("");
            let path = format!("/api/session/{}/form/{}", at("sessionID"), at("id"));
            let _ = server.request("DELETE", &path, &Value::Null);
            return say(json!({"type": "brigadier.declined", "data": d["form"]}));
        }
        "form.replied" | "form.cancelled" if st.forms.remove(d["id"].as_str().unwrap_or("")) => {}
        "shell.created" => {}
        "shell.exited" => return steps::exited(&mut st, &v),
        // A background subagent's report waking its parent: that is when its call ends.
        "session.inbox.enqueued"
            if d["sessionID"] == st.session.as_str()
                && d["item"]["payload"]["metadata"]["source"] == "subagent" =>
        {
            let line = child::report(&st, &v);
            // Reported once: a catch-up that finds it again ends nothing twice.
            let child = &d["item"]["payload"]["metadata"]["childID"];
            st.children.remove(child.as_str().unwrap_or(""));
            drop(st);
            return line.into_iter().for_each(say);
        }
        // shortcut: a notice that lands while the stream is down isn't caught up; replay the inbox if that shows.
        "session.inbox.enqueued"
            if d["sessionID"] == st.session.as_str()
                && d["item"]["payload"]["metadata"]["source"] == super::image::TOOL =>
        {
            drop(st);
            super::image::kept(&mut v["data"]["item"]["payload"]);
            return say(v);
        }
        "command.updated" | "skill.updated" => {
            let dir = st.dir.clone();
            drop(st);
            return super::commands::list(server, &dir);
        }
        // A subagent's own steps, for its side panel.
        k if k.starts_with("session.tool.")
            && (d["sessionID"].as_str()).is_some_and(|c| st.children.contains_key(c)) =>
        {
            let child = d["sessionID"].as_str().unwrap_or("").to_string();
            if !child::step(&mut st, &child, k, &mut v) {
                return;
            }
        }
        k if k.starts_with("session.")
            && !st.session.is_empty()
            && d["sessionID"] == st.session.as_str() =>
        {
            let msg = d["assistantMessageID"].as_str().unwrap_or("");
            let key = format!("{}/{msg}/{}", st.session, d["id"].as_str().unwrap_or(""));
            if msg > st.newest.as_str() {
                st.newest = msg.into();
            }
            let seen = match k {
                "session.tool.input.started" => {
                    return drop(st.tools.insert(key, json!({"name": d["name"]})));
                }
                "session.tool.called" => {
                    let t = st.tools.entry(key.clone()).or_default();
                    t["input"] = d["input"].clone();
                    format!("{key}:called")
                }
                // A subagent run in the background: its call ends when its report comes, above.
                "session.tool.success" if d["metadata"]["status"] == "running" => {
                    steps::shell(&mut st, d["metadata"]["shellID"].as_str(), &key);
                    if let Some(child) = d["metadata"]["sessionID"].as_str() {
                        st.children.insert(child.into(), key);
                    }
                    return;
                }
                "session.tool.success" | "session.tool.failed" => format!("{key}:ended"),
                "session.tool.progress" => {
                    if let Some(child) = d["metadata"]["sessionID"].as_str() {
                        st.children.insert(child.into(), key.clone());
                    }
                    let background = st
                        .tools
                        .get(&key)
                        .is_some_and(|t| t["input"]["background"] == true);
                    let id = d["metadata"]["shellID"].as_str().filter(|_| background);
                    // Already exited: its end is said, so this would only undo it.
                    if steps::shell(&mut st, id, &key) {
                        return;
                    }
                    String::new()
                }
                "session.text.ended" | "session.reasoning.ended" => {
                    format!("{k}:{msg}:{}", d["ordinal"])
                }
                "session.execution.started" => return busy(&mut st, true, v),
                "session.execution.succeeded"
                | "session.execution.failed"
                | "session.execution.interrupted" => {
                    return busy(&mut st, false, v);
                }
                // The reply as it's written, its piece alone: one line per piece adds up [D147].
                "session.text.delta" => {
                    return say(json!({"type": k, "data": {"delta": d["delta"]}}));
                }
                "session.reasoning.delta" => {
                    return say(json!({"type": k, "data": {"delta": d["delta"]}}));
                }
                k if k.ends_with(".delta") || k.starts_with("session.tool.input.") => return,
                _ => String::new(),
            };
            if !seen.is_empty() && !st.seen.insert(seen) {
                return;
            }
            if k.starts_with("session.tool.") {
                let done = matches!(k, "session.tool.success" | "session.tool.failed");
                let t = if done {
                    st.tools.remove(&key).unwrap_or_default()
                } else {
                    st.tools.get(&key).cloned().unwrap_or_default()
                };
                v["data"]["id"] = key.into();
                v["data"]["name"] = t["name"].clone();
                v["data"]["input"] = t["input"].clone();
            }
        }
        _ => return,
    }
    drop(st);
    say(v);
}

fn busy(st: &mut State, busy: bool, v: Value) {
    st.busy = busy;
    say(v);
}
