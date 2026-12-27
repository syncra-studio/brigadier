//! Antigravity's ACP helper: holds `agy acp` for one session in the session's host, speaks ACP
//! JSON-RPC 2.0 over stdio, and emits Brigadier helper lines on stdout.

mod command;
pub(super) mod elicitation;
mod notices;
mod open;
mod perm;
mod question;
mod settle;
mod steer;
mod updates;
use open::config_val;

use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io::{self, BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{self, ChildStdin, Stdio};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

/// How long a control request waits on agy before it fails.
const WAIT: u64 = 30;

enum Pending {
    Wait(Sender<Result<Value, (i64, String)>>),
    /// A turn's prompt, by the turn it belongs to: one from a turn already ended settles nothing.
    Prompt {
        cid: String,
        compact: bool,
        turn: u64,
        /// Blocks of a steer or flushed batch, re-held if agy rejects them while a waiter clears.
        retry: Option<Vec<Value>>,
        /// The steers it carries, answered as agy reads them.
        steers: Vec<String>,
    },
}

pub(super) struct State {
    pub(super) server: ChildStdin,
    next: u64,
    pending: HashMap<u64, Pending>,
    pub(super) nonce: String,
    session_id: String,
    pub(super) session_dir: PathBuf,
    /// A worker's folders its own agy settings ask about, its own worktree among them.
    pub(super) fences: Vec<PathBuf>,
    pub(super) level: String,
    model: String,
    effort: String,
    /// The mode of agy's that Auto runs in here, empty when it offers neither.
    auto_mode: &'static str,
    current_mode: String,
    pub(super) summary: bool,
    pub(super) sealed: bool,
    in_turn: bool,
    pub(super) compacting: bool,
    pub(super) writing: String,
    pub(super) thinking: String,
    pub(super) seen_tools: HashSet<String>,
    pub(super) open_bg: HashSet<String>,
    pub(super) schedules: HashSet<String>,
    pub(super) grants: Vec<Value>,
    supports_system_append: bool,
    /// Turn prompts agy hasn't answered: a steer's ends the one before it, not the turn.
    prompts: u32,
    /// agy waits on its `ask_question`: its next prompt is the answer.
    asked: bool,
    /// Its `ask_question` calls, shown as cards and never as steps.
    asks: HashSet<String>,
    /// The `ask_question` call waiting on its native form; falls back to a card if it ends without one.
    pub(super) pending_ask: Option<(String, Vec<Value>)>,
    /// The `ask_question` card up now, closed if its form arrives or Stop drops it.
    pub(super) ask_card: Option<String>,
    /// What goes to agy once its question is answered, kept across a Stop for the next prompt.
    held: Vec<Value>,
    /// Deny reasons for agy's next prompt, apart from `held`: Stop drops them.
    pub(super) notes: Vec<Value>,
    /// The hint for each command naming what a `brigadier` command covers, by its call's id, till
    /// agy can read it; empty for one that was refused.
    pub(super) hints: HashMap<String, String>,
    /// Steers agy hasn't read yet, oldest first: held, or sent and waiting for its next step.
    steers: Vec<steer::Steer>,
    /// A model step runs: output came since its last usage report.
    step_open: bool,
    /// Stop was asked this turn: a question no longer holds it open.
    stopped: bool,
    /// The turn's count, moved on as each ends.
    turn: u64,
    /// The first error among a turn's overlapping prompts, kept till the turn settles.
    turn_err: Option<Value>,
    /// agy's failure notice this turn, though it ends the prompt with `end_turn`.
    notice: Option<String>,
    /// The turn open now is agy's own wakeup, not a prompt's.
    wake: bool,
    /// The last turn ended failed: a steer after it waits for the user, as after a Stop.
    failed: bool,
    /// The context agy last reported: a big drop is its own compaction.
    used: u64,
    /// Tool calls started and not ended.
    running: HashSet<String>,
    /// How much of each running call's output went out already.
    out: HashMap<String, String>,
    /// A form waiting on the user: its request id and its card's.
    elicit: Option<(Value, String)>,
    /// Interactive permission or `interaction_*` requests waiting on the user: key -> (rid, card).
    pub(super) awaiting: HashMap<String, (Value, String)>,
    /// Builds' permission requests waiting while the worktree's build output copies in, by key.
    pub(super) copy_waits: HashMap<String, Value>,
    /// Held blocks ready to flush once agy finishes tearing down its answered waiter.
    pub(super) flush_held: bool,
    /// Retries used for transient `-32603` waiter races in this turn.
    pub(super) held_retries: u8,
}

pub(super) type Shared = Arc<Mutex<State>>;

pub fn run(args: &[String]) -> Result<(), String> {
    if args.get(1).map(String::as_str) == Some("--setup-error") {
        let err = args
            .get(2)
            .cloned()
            .unwrap_or_else(|| "Antigravity worker setup failed".into());
        if let Some(Ok(line)) = io::stdin().lock().lines().next()
            && let Ok(c) = serde_json::from_str::<Value>(&line)
        {
            reply(c["id"].as_str().unwrap_or(""), Some(err.clone()), None);
        }
        return Err(err);
    }
    let exe = args
        .first()
        .ok_or("usage: brigadier helper antigravity <agy>")?;
    let mut child = brigadier_frames::spawn::windowless(exe)
        .arg("acp")
        .args(&args[1..])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Antigravity didn't start: {e}"))?;
    let _agy = Agy(child.id() as i32);
    #[cfg(unix)]
    on_stop(_agy.0);
    let out = BufReader::new(child.stdout.take().ok_or("no stdout")?);
    let state: Shared = Arc::new(Mutex::new(State {
        server: child.stdin.take().ok_or("no stdin")?,
        next: 0,
        pending: HashMap::new(),
        nonce: crate::adapters::uuid()[..8].into(),
        session_id: String::new(),
        session_dir: PathBuf::new(),
        fences: vec![],
        level: "ask".into(),
        model: String::new(),
        effort: String::new(),
        auto_mode: "",
        current_mode: "default".into(),
        summary: false,
        sealed: false,
        in_turn: false,
        compacting: false,
        writing: String::new(),
        thinking: String::new(),
        seen_tools: HashSet::new(),
        open_bg: HashSet::new(),
        schedules: HashSet::new(),
        grants: vec![],
        supports_system_append: false,
        prompts: 0,
        asked: false,
        asks: HashSet::new(),
        pending_ask: None,
        ask_card: None,
        held: vec![],
        notes: vec![],
        hints: HashMap::new(),
        steers: vec![],
        step_open: false,
        stopped: false,
        turn: 0,
        turn_err: None,
        notice: None,
        wake: false,
        failed: false,
        used: 0,
        running: HashSet::new(),
        out: HashMap::new(),
        elicit: None,
        awaiting: HashMap::new(),
        copy_waits: HashMap::new(),
        flush_held: false,
        held_retries: 0,
    }));
    let st = state.clone();
    thread::spawn(move || {
        for line in out.lines().map_while(Result::ok) {
            if let Ok(v) = serde_json::from_str::<Value>(&line) {
                from_server(&st, v);
            }
        }
        let status = child.wait().ok().and_then(|s| s.code());
        process::exit(status.unwrap_or(1));
    });
    let init = call(
        &state,
        "initialize",
        json!({
            "protocolVersion": 1,
            "clientInfo": {"name": "brigadier", "title": "Brigadier", "version": env!("CARGO_PKG_VERSION")},
            "clientCapabilities": {
                "fs": {"readTextFile": false, "writeTextFile": false},
                "terminal": false,
                "elicitation": {"form": {}}
            }
        }),
        open::OPEN,
    )
    .map_err(|(_, m)| m)?;
    let append = init["agentCapabilities"]["_meta"]["antigravity"]["systemPrompt"]["append"]
        .as_bool()
        .unwrap_or(false);
    state.lock().unwrap().supports_system_append = append;

    for line in io::stdin().lock().lines() {
        let line = line.map_err(|e| e.to_string())?;
        if let Ok(c) = serde_json::from_str::<Value>(&line) {
            command::command(&state, &c)?;
        }
    }
    Ok(())
}

/// agy, ended with all it started when this helper ends however it does: its subagents leave its
/// group, and once it's gone they're reparented where nothing finds them.
struct Agy(i32);

impl Drop for Agy {
    fn drop(&mut self) {
        end(self.0);
    }
}

fn end(pid: i32) {
    use brigadier_frames::procs;
    let all = procs::all();
    let mut tree = procs::descendants(&all, pid);
    tree.extend(all.iter().find(|p| p.pid == pid).copied());
    for p in tree {
        procs::kill_checked(p.pid, p.start_us);
    }
}

/// A stop's TERM ends agy's whole tree first. Blocked in every thread (agy, started before, isn't
/// blocked), it's taken by one of its own.
#[cfg(unix)]
fn on_stop(pid: i32) {
    unsafe {
        let mut set: libc::sigset_t = std::mem::zeroed();
        libc::sigemptyset(&mut set);
        libc::sigaddset(&mut set, libc::SIGTERM);
        libc::sigaddset(&mut set, libc::SIGINT);
        libc::pthread_sigmask(libc::SIG_BLOCK, &set, std::ptr::null_mut());
        thread::spawn(move || {
            let mut sig = 0;
            libc::sigwait(&set, &mut sig);
            end(pid);
            process::exit(128 + sig);
        });
    }
}

pub(super) fn emit(kind: &str, data: Value) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{}", json!({"type": kind, "data": data})).and_then(|_| out.flush());
}

fn reply(id: &str, error: Option<String>, level: Option<&str>) {
    if !id.is_empty() {
        emit(
            "brigadier.reply",
            json!({"id": id, "error": error, "level": level}),
        );
    }
}

pub(super) fn write_rpc(st: &mut State, v: Value) -> Result<(), String> {
    writeln!(st.server, "{v}")
        .and_then(|_| st.server.flush())
        .map_err(|e| {
            eprintln!("Antigravity server: {e}");
            format!("Antigravity stopped taking requests: {e}")
        })
}

/// Sends a request; one agy can't be sent is answered at once with the failure.
fn ask(st: &mut State, method: &str, params: Value, then: Pending) -> u64 {
    st.next += 1;
    let id = st.next;
    st.pending.insert(id, then);
    let sent = write_rpc(
        st,
        json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}),
    );
    if let Err(e) = sent
        && let Some(then) = st.pending.remove(&id)
    {
        settle::resolve(st, then, Err((-1, e)));
    }
    id
}

fn notify(st: &mut State, method: &str, params: Value) {
    let _ = write_rpc(
        st,
        json!({"jsonrpc": "2.0", "method": method, "params": params}),
    );
}

/// A request waited on for at most `secs`: past that its waiter goes and the call fails.
fn call(state: &Shared, method: &str, params: Value, secs: u64) -> Result<Value, (i64, String)> {
    let (tx, rx) = channel();
    let id = ask(
        &mut state.lock().unwrap(),
        method,
        params,
        Pending::Wait(tx),
    );
    rx.recv_timeout(Duration::from_secs(secs))
        .unwrap_or_else(|_| {
            state.lock().unwrap().pending.remove(&id);
            Err((-1, format!("Antigravity didn't answer {method} in {secs}s")))
        })
}

fn from_server(state: &Shared, v: Value) {
    if v["method"].is_string() {
        if v.get("id").is_some() {
            perm::request(state, v);
        } else {
            updates::handle_notification(&mut state.lock().unwrap(), v);
        }
        return;
    }
    let mut st = state.lock().unwrap();
    let Some(then) = v["id"].as_u64().and_then(|id| st.pending.remove(&id)) else {
        return;
    };
    let result = if let Some(err) = v.get("error") {
        let code = err["code"].as_i64().unwrap_or(-1);
        let msg = err["message"].as_str().unwrap_or("request failed");
        let data = err["data"]
            .as_str()
            .or_else(|| err["data"]["message"].as_str());
        let msg = data
            .filter(|d| *d != msg)
            .map_or(msg.into(), |d| format!("{msg}: {d}"));
        Err((code, msg))
    } else {
        Ok(v["result"].clone())
    };
    settle::resolve(&mut st, then, result);
}
