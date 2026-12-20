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
#[cfg(unix)]
use std::sync::atomic::AtomicI32;
use std::sync::atomic::{AtomicBool, Ordering};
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
    /// A worker's folders agy asks about by our `--settings` ask rule, its own worktree among them.
    pub(super) fences: Vec<PathBuf>,
    /// A worker's agy and whether it took that `--settings`.
    pub(super) guard: Option<(PathBuf, bool)>,
    pub(super) level: String,
    model: String,
    effort: String,
    auto_available: bool,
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
    let exe = args
        .first()
        .ok_or("usage: brigadier helper antigravity <agy>")?;
    // A worker's guard comes first: `--settings` is agy's own flag, given before `acp`, which has
    // none of its own. An agy that won't start with it starts without it, and says so in its log.
    let guard = match args.get(1).map(String::as_str) {
        Some("--settings") => args.get(1..3).unwrap_or_default(),
        _ => &[],
    };
    let rest = &args[1 + guard.len()..];
    let (_agy, state, init) = match start(exe, guard, rest) {
        Err(e) if !guard.is_empty() => {
            eprintln!("{} ({e})", super::control::UNGUARDED);
            let up = start(exe, &[], rest)?;
            up.1.lock().unwrap().guard = Some((exe.into(), false));
            up
        }
        Ok(up) if !guard.is_empty() => {
            up.1.lock().unwrap().guard = Some((exe.into(), true));
            up
        }
        up => up?,
    };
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

/// agy started with `root` flags before `acp` and `rest` after it, up to its answer to `initialize`.
/// One that ends before that, given `root`, ends nothing else: its plain try follows.
fn start(exe: &str, root: &[String], rest: &[String]) -> Result<(Agy, Shared, Value), String> {
    let mut child = brigadier_frames::spawn::windowless(exe)
        .args(root)
        .arg("acp")
        .args(rest)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Antigravity didn't start: {e}"))?;
    let agy = Agy(child.id() as i32);
    #[cfg(unix)]
    if AGY.swap(agy.0, Ordering::SeqCst) == 0 {
        on_stop();
    }
    let out = BufReader::new(child.stdout.take().ok_or("no stdout")?);
    let state: Shared = Arc::new(Mutex::new(State {
        server: child.stdin.take().ok_or("no stdin")?,
        next: 0,
        pending: HashMap::new(),
        nonce: crate::adapters::uuid()[..8].into(),
        session_id: String::new(),
        session_dir: PathBuf::new(),
        fences: vec![],
        guard: None,
        level: "ask".into(),
        model: String::new(),
        effort: String::new(),
        auto_available: false,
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
        steers: vec![],
        step_open: false,
        stopped: false,
        turn: 0,
        turn_err: None,
        notice: None,
        wake: false,
        running: HashSet::new(),
        out: HashMap::new(),
        elicit: None,
        awaiting: HashMap::new(),
        copy_waits: HashMap::new(),
        flush_held: false,
        held_retries: 0,
    }));
    // Whether an end before `initialize` is answered leaves this helper to try again.
    let hold = Arc::new(AtomicBool::new(!root.is_empty()));
    let (st, held) = (state.clone(), hold.clone());
    let reader = thread::spawn(move || {
        for line in out.lines().map_while(Result::ok) {
            if let Ok(v) = serde_json::from_str::<Value>(&line) {
                from_server(&st, v);
            }
        }
        let status = child.wait().ok().and_then(|s| s.code());
        if !held.swap(false, Ordering::SeqCst) {
            process::exit(status.unwrap_or(1));
        }
        let mut st = st.lock().unwrap();
        for (_, then) in std::mem::take(&mut st.pending) {
            let why = format!("Antigravity ended before it started ({status:?})");
            settle::resolve(&mut st, then, Err((-1, why)));
        }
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
    );
    match init {
        // It ended just as it answered: nothing's left to try.
        Ok(_) if !root.is_empty() && !hold.swap(false, Ordering::SeqCst) => process::exit(1),
        Ok(init) => Ok((agy, state, init)),
        Err((_, e)) => {
            if !root.is_empty() {
                drop(agy);
                let _ = reader.join();
            }
            Err(e)
        }
    }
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

/// The agy running now, for a stop to end.
#[cfg(unix)]
static AGY: AtomicI32 = AtomicI32::new(0);

/// A stop's TERM ends agy's whole tree first. Blocked in every thread (agy isn't: one started after
/// gets a clear mask from std), it's taken by one of its own.
#[cfg(unix)]
fn on_stop() {
    unsafe {
        let mut set: libc::sigset_t = std::mem::zeroed();
        libc::sigemptyset(&mut set);
        libc::sigaddset(&mut set, libc::SIGTERM);
        libc::sigaddset(&mut set, libc::SIGINT);
        libc::pthread_sigmask(libc::SIG_BLOCK, &set, std::ptr::null_mut());
        thread::spawn(move || {
            let mut sig = 0;
            libc::sigwait(&set, &mut sig);
            end(AGY.load(Ordering::SeqCst));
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
