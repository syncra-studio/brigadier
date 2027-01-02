//! Codex's helper [D159]: holds `codex app-server` for one session in the session's host, takes the
//! adapter's lines on stdin and prints the server's lines for that thread, with the result of each
//! line that names an id [D222]. It speaks the server's JSON-RPC, which needs ids a thread only
//! gets once started, so the adapter stays stateless.

use super::events::{app_server_events, limited};
use super::grants::{can_grant, covered};
use brigadier_frames::{commands::unwrap_shell, system::uuid};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io::{self, BufRead, BufReader, Write};
use std::process::{self, ChildStdin, Stdio};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

mod apps;
mod calls;
mod child;
mod image;
mod limits;
mod open;
mod steer;
use child::{activity, child, input};
use limits::{end_first, flush, merge, patience, tell_limits};
use open::open;

/// How long the limit read may hold back a turn's end (proposed).
const LIMIT_WAIT: Duration = Duration::from_secs(5);

/// What to do with the reply to a request this helper sent.
enum Pending {
    Wait(Sender<Result<Value, String>>),
    Reply(String),
    /// The reason went in; now the deny itself.
    Deny(String, Value, Value),
    Limits,
    /// A steer's answer: its reply waits for its `userMessage` (steer.rs).
    Steer(String),
    /// A start that carried steers which missed their turn, by its message's client id.
    Start(String, String),
    /// A goal change that runs no turn (calls.rs).
    Goal(String),
    Settings(String, Value),
}
const QUIET: Pending = Pending::Reply(String::new()); // A reply nobody waits on.

/// What the helper keeps while it runs: never written anywhere [D193].
struct State {
    server: ChildStdin,
    next: u64,
    pending: HashMap<u64, Pending>,
    /// Keeps a request's id unique across children: the server's own restart at 0.
    nonce: String,
    thread: String,
    turn: String,
    cwd: String,
    /// The session's grants, as the D177 requests they answered.
    grants: Vec<Value>,
    /// File changes under way by item id: their requests don't name their files.
    items: HashMap<String, Value>,
    /// The account's rate limits by limit id; a turn's end waiting for them.
    limits: HashMap<String, Value>,
    held: Option<Value>,
    /// Subagents running, by thread, and each one's latest words [D78].
    running: HashSet<String>,
    said: HashMap<String, String>,
    /// The user stopped the thread: its subagents' ends don't wake it [D95].
    stopped: bool,
    /// Its commands still running, by item; those a turn that ended done left running, the last
    /// one's end waking it, and what each one that ended said (child.rs) [D124].
    commands: HashSet<String>,
    left: HashSet<String>,
    finished: Vec<String>,
    /// The reply being written, which Codex drops from its history if the turn is stopped.
    writing: String,
    /// Steers sent and not yet in the conversation, and those their turn ended without (steer.rs).
    steers: Vec<(String, Value)>,
    missed: Vec<(String, Value)>,
    /// Steers a start carried, by that start's client id, till its `userMessage` comes.
    carrying: Vec<(String, Vec<(String, Value)>)>,
    /// The last `turn/start` settings (model, effort, tier, policy, cwd), kept for missed steers.
    last_turn: Value,
    /// What Codex warned of in its files: a rule file among them stops the open (open.rs).
    warned: Vec<Value>,
}

type Shared = Arc<Mutex<State>>;

pub fn run(args: &[String]) -> Result<(), String> {
    let exe = args
        .first()
        .ok_or("usage: brigadier helper codex <codex>")?;
    // `-c`, not `--enable`: a feature a later Codex dropped is then ignored, not fatal.
    let mut child = brigadier_frames::spawn::windowless(exe)
        .args([
            "app-server",
            "-c",
            "features.default_mode_request_user_input=true",
            "-c",
            "suppress_unstable_features_warning=true",
        ])
        .args(["-c", "features.step_model_switching=true"])
        .args(&args[1..])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Codex didn't start: {e}"))?;
    let out = BufReader::new(child.stdout.take().ok_or("no stdout")?);
    let state: Shared = Arc::new(Mutex::new(State {
        server: child.stdin.take().ok_or("no stdin")?,
        next: 0,
        pending: HashMap::new(),
        nonce: uuid()[..8].into(),
        thread: String::new(),
        turn: String::new(),
        cwd: String::new(),
        grants: vec![],
        items: HashMap::new(),
        limits: HashMap::new(),
        held: None,
        running: HashSet::new(),
        said: HashMap::new(),
        stopped: false,
        commands: HashSet::new(),
        left: HashSet::new(),
        finished: vec![],
        writing: String::new(),
        steers: vec![],
        missed: vec![],
        carrying: vec![],
        last_turn: Value::Null,
        warned: vec![],
    }));
    let st = state.clone();
    thread::spawn(move || {
        for line in out.lines().map_while(Result::ok) {
            match serde_json::from_str::<Value>(&line) {
                Ok(v) => from_server(&st, v),
                Err(e) => eprintln!("Codex's server sent a line that isn't JSON ({e}): {line}"),
            }
        }
        // Its stdout closed: the server is gone, and with it this session's channel.
        let status = child.wait().ok().and_then(|s| s.code());
        process::exit(status.unwrap_or(1));
    });
    let client =
        json!({"name": "brigadier", "title": "Brigadier", "version": env!("CARGO_PKG_VERSION")});
    // Experimental for its `thread/memoryMode/set` [D469].
    let init = json!({"clientInfo": client, "capabilities": {"experimentalApi": true}});
    call(&state, "initialize", init)?;
    write(&mut state.lock().unwrap(), json!({"method": "initialized"}));
    let config = call(&state, "config/read", json!({"includeLayers": true}))?;
    super::rules::install(&config).map_err(|e| format!("Codex's Brigadier rule: {e}"))?;
    for line in io::stdin().lock().lines() {
        let line = line.map_err(|e| e.to_string())?;
        if let Ok(c) = serde_json::from_str::<Value>(&line) {
            command(&state, &c)?;
        }
    }
    Ok(())
}

fn say(v: Value) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{v}").and_then(|_| out.flush());
}

fn reply(id: &str, error: Option<String>) {
    if !id.is_empty() {
        say(json!({"type": "brigadier.reply", "data": {"id": id, "error": error}}));
    }
}

fn write(st: &mut State, v: Value) {
    let _ = sent(st, v);
}

fn sent(st: &mut State, v: Value) -> io::Result<()> {
    let wrote = writeln!(st.server, "{v}").and_then(|_| st.server.flush());
    wrote.inspect_err(|e| eprintln!("Codex's server: {e}"))
}

/// A request its server never took (its pipe broke) fails at once, not after its wait.
fn ask(st: &mut State, method: &str, params: Value, then: Pending) {
    st.next += 1;
    let id = st.next;
    st.pending.insert(id, then);
    if let Err(e) = sent(st, json!({"id": id, "method": method, "params": params}))
        && let Some(then) = st.pending.remove(&id)
    {
        settle(st, then, Err(e.to_string()));
    }
}

fn call(state: &Shared, method: &str, params: Value) -> Result<Value, String> {
    let (tx, rx) = channel();
    let id = {
        let st = &mut *state.lock().unwrap();
        ask(st, method, params, Pending::Wait(tx));
        st.next
    };
    rx.recv_timeout(patience(method)).map_err(|_| {
        state.lock().unwrap().pending.remove(&id);
        format!("Codex didn't answer {method}")
    })?
}

/// One line from the adapter.
fn command(state: &Shared, c: &Value) -> Result<(), String> {
    if c["open"].is_object() {
        return open(state, c);
    }
    let ended = end_first(&mut state.lock().unwrap(), c);
    let cid = c["id"].as_str().unwrap_or("").to_string();
    let st = &mut *state.lock().unwrap();
    let of = |k: &str, own: &String| c[k].as_str().map_or(own.clone(), String::from);
    let (thread, turn) = (of("thread", &st.thread), of("turn", &st.turn));
    // A line with a turn and a steer steers the turn that runs, else starts its own [D117].
    let starts = c["turn"].is_object() && (c["steer"].is_null() || turn.is_empty());
    st.stopped = c["interrupt"] == true || (st.stopped && !starts);
    // A mapped command's call in its turn's place (calls.rs) [D54].
    if calls::send(st, c, &thread, &cid) {
        return Ok(());
    }
    if starts {
        let mut params = c["turn"].clone();
        params["threadId"] = thread.into();
        // The folder it moved to, as Codex takes it for this turn and later ones [D202].
        if let Some(cwd) = params["cwd"].as_str() {
            st.cwd = cwd.into();
        }
        let mut kept = params.clone();
        if let Some(o) = kept.as_object_mut() {
            o.remove("input");
            o.remove("clientUserMessageId");
        }
        st.last_turn = kept;
        let then = steer::carry(st, &mut params, cid);
        ask(st, "turn/start", params, then);
    } else if !c["steer"].is_null() || c["interrupt"] == true {
        if turn.is_empty() {
            let late = ended && c["interrupt"] == true;
            reply(&cid, (!late).then(|| "No turn is running.".into()));
        } else if c["interrupt"] == true {
            let params = json!({"threadId": thread, "turnId": turn});
            ask(st, "turn/interrupt", params, Pending::Reply(cid));
        } else if thread == st.thread {
            steer::send(st, cid, &turn, input(&c["steer"]));
        } else {
            let params =
                json!({"threadId": thread, "expectedTurnId": turn, "input": input(&c["steer"])});
            ask(st, "turn/steer", params, Pending::Reply(cid));
        }
    } else if c["answer"].is_object() {
        let (rid, result) = (c["answer"]["rid"].clone(), c["answer"]["result"].clone());
        if c["before"].is_string() {
            let params = json!({"threadId": c["thread"], "expectedTurnId": c["turn"], "input": input(&c["before"])});
            ask(st, "turn/steer", params, Pending::Deny(cid, rid, result));
        } else {
            let wrote = sent(st, json!({"id": rid, "result": result}));
            if wrote.is_ok() && c["grant"].is_object() {
                st.grants.push(c["grant"].clone());
            }
            reply(&cid, wrote.err().map(|e| e.to_string()));
        }
    }
    Ok(())
}

fn from_server(state: &Shared, mut v: Value) {
    if v["method"].is_string() {
        if v.get("id").is_some() {
            request(state, v);
        } else {
            notification(state, &mut v);
        }
        return;
    }
    let st = &mut *state.lock().unwrap();
    let Some(then) = v["id"].as_u64().and_then(|id| st.pending.remove(&id)) else {
        return;
    };
    let result = match v["error"]["message"].as_str() {
        Some(e) => Err(e.to_string()),
        None if v.get("error").is_some() => Err(v["error"].to_string()),
        None => Ok(v["result"].take()),
    };
    settle(st, then, result);
}

fn settle(st: &mut State, then: Pending, result: Result<Value, String>) {
    match then {
        Pending::Wait(tx) => drop(tx.send(result)),
        Pending::Reply(cid) => reply(&cid, result.err()),
        Pending::Deny(cid, rid, deny) => {
            if let Err(e) = result {
                eprintln!("Codex took no deny reason: {e}");
            }
            let wrote = sent(st, json!({"id": rid, "result": deny}));
            reply(&cid, wrote.err().map(|e| e.to_string()));
        }
        Pending::Limits => {
            limits::read(st, result);
            flush(st);
        }
        Pending::Steer(cid) => steer::answered(st, &cid, result),
        Pending::Start(cid, by) => steer::started(st, &cid, &by, result),
        Pending::Goal(cid) => calls::goal(&cid, result),
        Pending::Settings(cid, set) => calls::settings(st, &cid, set, result),
    }
}

fn notification(state: &Shared, v: &mut Value) {
    let method = v["method"].as_str().unwrap_or("").to_string();
    let st = &mut *state.lock().unwrap();
    let p = &v["params"];
    if method == "account/rateLimits/updated" {
        merge(st, &p["rateLimits"].clone());
        return tell_limits(st);
    }
    if open::heard(state, st, &method, p) {
        return;
    }
    if method == "serverRequest/resolved" {
        let id = id_of(&st.nonce, &p["requestId"]);
        v["params"]["requestId"] = id.into();
        return say(v.take());
    }
    // A subagent's own thread is its parent's tool call [D78]; only its requests come through.
    if p["threadId"] != st.thread.as_str() {
        return child(st, &method, v);
    }
    if method == "item/completed" && p["item"]["type"] == "userMessage" {
        steer::took(st, &p["item"]);
    }
    let subagent = method == "item/completed" && p["item"]["type"] == "subAgentActivity";
    // Statuses arriving after their turn ended must never hold the next reply [D492].
    if matches!(
        method.as_str(),
        "error"
            | "model/rerouted"
            | "model/safetyBuffering/updated"
            | "item/autoApprovalReview/completed"
    ) && (st.held.is_some() || st.turn.is_empty() || p["turnId"] != st.turn.as_str())
    {
        return;
    }
    match method.as_str() {
        "turn/started" => {
            flush(st);
            st.turn = p["turn"]["id"].as_str().unwrap_or("").into();
        }
        "turn/completed" => {
            steer::yielded(st, &p["turn"]["status"]);
            child::left(st, p["turn"]["status"] == "completed");
            // A stopped turn's words so far go back into its history, so the next turn carries
            // on from them, as on other agents [D124].
            let writing = std::mem::take(&mut st.writing);
            if p["turn"]["status"] == "interrupted" && !writing.is_empty() {
                let said = json!({"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": writing}]});
                let params = json!({"threadId": st.thread, "items": [said]});
                ask(st, "thread/inject_items", params, QUIET);
            }
            if limited(&p["turn"]) {
                st.held = Some(v.take());
                ask(st, "account/rateLimits/read", Value::Null, Pending::Limits);
                let state = state.clone();
                thread::spawn(move || {
                    thread::sleep(LIMIT_WAIT);
                    flush(&mut state.lock().unwrap());
                });
                return;
            }
            st.turn.clear();
        }
        "item/started" if p["item"]["type"] == "fileChange" => {
            let id = p["item"]["id"].as_str().unwrap_or("").to_string();
            st.items.insert(id, p["item"].clone());
        }
        // A steer cuts the reply being written, and Codex never completes it: it ends as cut, so
        // the reply after the steer is a row of its own, as on other agents [D82].
        "item/started" if p["item"]["type"] == "agentMessage" && !st.writing.is_empty() => {
            let text = std::mem::take(&mut st.writing);
            say(
                json!({"method": "item/completed", "params": {"item": {"type": "agentMessage", "text": text}}}),
            );
        }
        "item/completed" => {
            st.items.remove(p["item"]["id"].as_str().unwrap_or(""));
            if p["item"]["type"] == "agentMessage" {
                st.writing.clear();
            }
        }
        // The reply as it's written, its piece alone: one line per piece adds up [D147].
        "item/agentMessage/delta" => {
            st.writing += p["delta"].as_str().unwrap_or("");
            return say(json!({"method": method, "params": {"delta": p["delta"]}}));
        }
        "item/reasoning/summaryTextDelta"
        | "item/commandExecution/outputDelta"
        | "thread/tokenUsage/updated"
        | "turn/plan/updated"
        | "error"
        | "model/rerouted"
        | "model/safetyBuffering/updated"
        | "item/started"
        | "item/autoApprovalReview/started"
        | "item/autoApprovalReview/completed" => {}
        _ => return,
    }
    if subagent {
        activity(st, &mut v["params"]["item"]);
    }
    if v["params"]["item"]["type"] == "commandExecution" {
        child::command(st, &method, &v["params"]["item"]);
    }
    if method == "item/completed" && v["params"]["item"]["type"] == "imageGeneration" {
        image::kept(&st.thread, &mut v["params"]["item"]);
    }
    say(v.take());
    if method == "turn/completed" {
        steer::ended(st);
    }
}

fn id_of(nonce: &str, rid: &Value) -> String {
    let id = rid.as_str().map_or(rid.to_string(), String::from);
    format!("{nonce}-{id}")
}

/// A request from the server: answered here when a session grant covers it or it can't be shown,
/// else printed for the user. Never left unanswered, or its turn would hang.
fn request(state: &Shared, mut v: Value) {
    let method = v["method"].as_str().unwrap_or("").to_string();
    let st = &mut *state.lock().unwrap();
    let rid = v["id"].take();
    let p = &mut v["params"];
    if (p["threadId"].as_str()).is_some_and(|t| t != st.thread) {
        p["parent"] = p["threadId"].clone();
    }
    match method.as_str() {
        "item/commandExecution/requestApproval" => {
            let inside = p["cwd"].as_str().is_some_and(|c| c.starts_with(&st.cwd));
            p["insideSession"] = inside.into();
            p["canGrant"] = can_grant(p).into();
            p["whole"] = p["command"].clone();
            let line = p["command"].as_str().map(crate::allowed::line);
            if let Some(call) = line.and_then(|l| super::rules::tool_call(&l)) {
                p["whole"] = call.into();
            }
            if let Some(words) = p["command"].as_str().map(unwrap_shell) {
                p["command"] = words.into();
            }
        }
        "item/fileChange/requestApproval" => {
            let item = st.items.get(p["itemId"].as_str().unwrap_or(""));
            let changes = item.and_then(|i| i["changes"].as_array());
            let files: Vec<Value> = changes
                .into_iter()
                .flatten()
                .map(|c| c["path"].clone())
                .collect();
            p["files"] = files.into();
            p["cwd"] = st.cwd.clone().into();
        }
        "item/permissions/requestApproval" => {}
        "item/tool/requestUserInput" => {
            // Answers go to the session's log in plain text, so a secret is never collected.
            if let Some(q) = p["questions"].as_array_mut() {
                q.retain(|q| q["isSecret"] != true);
                if q.is_empty() {
                    return write(st, json!({"id": rid, "result": {"answers": {}}}));
                }
            }
        }
        "mcpServer/elicitation/request"
            if p["request"]["_meta"]["codex_approval_kind"] == "mcp_tool_call" => {}
        "mcpServer/elicitation/request" => {
            eprintln!("Codex's MCP form declined: Brigadier shows only tool approvals.");
            return write(st, json!({"id": rid, "result": {"action": "decline"}}));
        }
        _ => {
            eprintln!("Codex asked for {method}, which Brigadier doesn't answer.");
            let error =
                json!({"code": -32601, "message": "Brigadier doesn't handle this request."});
            return write(st, json!({"id": rid, "error": error}));
        }
    }
    if let Some(decision) = covered(&st.grants, &mut st.items, &method, p) {
        return write(st, json!({"id": rid, "result": {"decision": decision}}));
    }
    v["id"] = id_of(&st.nonce, &rid).into();
    if app_server_events(&v).into_iter().any(crate::allowed::given) {
        return write(st, json!({"id": rid, "result": {"decision": "accept"}}));
    }
    v["rid"] = rid;
    say(v);
}
