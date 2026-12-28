//! `brigadier tool-server <lists> <command> [<arg>…]`: stands in for one of the library's tool
//! servers in an agent that starts them all with each session and keeps them. It passes every
//! message through as it is, but answers what an agent asks at its start from the answers saved in
//! `<lists>`, and starts the server itself, in its own folder and environment, at the first request
//! those don't cover. With none saved it starts the server for them, then ends it unless it's used.

use brigadier_core::{adapters, projects, write_atomic};
use brigadier_frames::log::now_ms;
use brigadier_frames::system;
use brigadier_frames::{procs, spawn};
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::time::{Duration, Instant};
use std::{fs, process, thread};

/// Saved answers older than this are asked for again, so a server's update shows.
const FRESH: Duration = Duration::from_secs(60 * 60);
/// A server started only for its lists ends after this long with nothing more asked.
const QUIET: Duration = Duration::from_secs(10);
/// How long an agent has to write a server's tools down before another session's is given them.
const TURN: Duration = Duration::from_millis(150);
/// What an agent asks before it uses a server.
const LISTS: [&str; 3] = ["server/discover", "initialize", "tools/list"];
/// A request that stays open for the server's notices (SEP-2575).
const LISTEN: &str = "subscriptions/listen";
const SUBSCRIPTION: &str = "io.modelcontextprotocol/subscriptionId";
/// The id of the greeting sent again to a server started later.
const HELLO: &str = "brigadier-hello";
/// How the id of a list asked again, once the server runs, starts; its key follows.
const AGAIN: &str = "brigadier-list ";

const CHANGED: &str = "notifications/tools/list_changed";

enum Heard {
    Agent(Vec<u8>),
    AgentGone,
    Server(u32, Vec<u8>),
    ServerGone(u32),
}

struct Server {
    child: Child,
    stdin: ChildStdin,
    /// What waits for its answer to the greeting; None once it has greeted.
    held: Option<Vec<Vec<u8>>>,
}

impl Drop for Server {
    fn drop(&mut self) {
        let below = procs::descendants(&procs::all(), self.child.id() as i32);
        let _ = self.child.kill();
        for p in below {
            procs::kill_checked(p.pid, p.start_us);
        }
        let _ = self.child.wait();
    }
}

struct StandIn {
    file: PathBuf,
    command: Vec<String>,
    tx: Sender<Heard>,
    /// Each saved answer by what was asked: `{at, answer}`.
    lists: Map<String, Value>,
    /// The agent's own greeting, and its word that it is ready.
    hello: Value,
    ready: Option<Vec<u8>>,
    /// The tool lists it was given, by key: what it asked and a hash of the answer, to ask again
    /// of each server started later.
    given: HashMap<String, (Value, String)>,
    /// Its open requests for notices, handed to each server started.
    listening: Vec<Value>,
    server: Option<Server>,
    /// Counts the servers started, so a word from one that ended is passed over.
    run: u32,
    /// The agent's requests the server hasn't answered, by id: each, and a list's key.
    asked: HashMap<String, (Value, Option<String>)>,
    /// It was asked for more than its lists: it stays till the session ends.
    used: bool,
    since: Instant,
}

/// Runs till the agent closes it; Err: it may not run here.
pub fn run(args: &[String]) -> Result<(), String> {
    let [file, command @ ..] = args else {
        return Err("Not a command.".into());
    };
    if command.is_empty() || !in_place() {
        return Err("Only an agent that Brigadier gives its tool servers runs this.".into());
    }
    let (tx, rx) = channel();
    let mut lists: Map<String, Value> = (fs::read(file).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    lists.retain(|_, l| fresh(l["at"].as_u64().unwrap_or(0)));
    // A server that gave no tools may have said why in its greeting: hear that afresh too.
    if !lists.keys().any(|k| k.starts_with("[\"tools/list\"")) {
        lists.clear();
    }
    let agent = tx.clone();
    thread::spawn(move || {
        lines(io::stdin(), |l| agent.send(Heard::Agent(l)).is_ok());
        let _ = agent.send(Heard::AgentGone);
    });
    StandIn {
        file: file.into(),
        command: command.to_vec(),
        tx,
        lists,
        hello: Value::Null,
        ready: None,
        given: HashMap::new(),
        listening: vec![],
        server: None,
        run: 0,
        asked: HashMap::new(),
        used: false,
        since: Instant::now(),
    }
    .serve(rx);
    Ok(())
}

/// Whether the session's own agent is one given stand-ins. Another's rule may allow every
/// `brigadier` command unasked, and this one runs any program.
fn in_place() -> bool {
    let me = process::id() as i32;
    let Some(host) = procs::hosts_above(me).and_then(|h| h.first().map(|h| h.0)) else {
        return false;
    };
    let mut pid = me;
    for _ in 0..64 {
        match procs::info(pid).map(|p| p.ppid) {
            Some(up) if up == host => {
                let argv = procs::args(pid).map(|(argv, _)| argv).unwrap_or_default();
                return argv.get(1).is_some_and(|a| a == "helper")
                    && (argv.get(2).and_then(|a| adapters::get(a)))
                        .is_some_and(|a| a.tool_stand_ins());
            }
            Some(up) if up > 1 => pid = up,
            _ => return false,
        }
    }
    false
}

fn hash(answer: &Value) -> String {
    system::sha1(answer["result"].to_string().as_bytes())
}

fn fresh(at: u64) -> bool {
    u128::from(now_ms().saturating_sub(at)) < FRESH.as_millis()
}

/// Each line `from` gives, till it ends or `to` takes no more.
fn lines(from: impl Read, to: impl Fn(Vec<u8>) -> bool) {
    for line in BufReader::new(from).split(b'\n').map_while(Result::ok) {
        if !to(line) {
            break;
        }
    }
}

fn write(mut out: impl Write, line: &[u8]) -> io::Result<()> {
    out.write_all(line)?;
    out.write_all(b"\n")?;
    out.flush()
}

fn say(line: &[u8]) {
    // An agent that is gone closes our stdin too, which ends this.
    let _ = write(io::stdout().lock(), line);
}

impl StandIn {
    fn serve(mut self, rx: Receiver<Heard>) {
        loop {
            let unused = self.server.is_some() && !self.used && self.asked.is_empty();
            let wait = match unused {
                true => QUIET.saturating_sub(self.since.elapsed()),
                false => FRESH,
            };
            match rx.recv_timeout(wait) {
                Ok(Heard::Agent(line)) => self.agent(line),
                Ok(Heard::Server(run, line)) if run == self.run => self.answer(line),
                Ok(Heard::ServerGone(run)) if run == self.run && self.server.is_some() => {
                    self.gone("The tool server ended.");
                }
                Ok(Heard::Server(..) | Heard::ServerGone(_)) => {}
                Err(RecvTimeoutError::Timeout) if unused => self.server = None,
                Err(RecvTimeoutError::Timeout) => {}
                Ok(Heard::AgentGone) | Err(RecvTimeoutError::Disconnected) => return,
            }
        }
    }

    fn agent(&mut self, line: Vec<u8>) {
        let v: Value = serde_json::from_slice(&line).unwrap_or_default();
        let (method, id) = (v["method"].as_str().unwrap_or(""), &v["id"]);
        if method != "ping" {
            self.since = Instant::now();
        }
        if method == "notifications/initialized" {
            self.ready = Some(line.clone());
        }
        if method == LISTEN {
            self.listening.push(v.clone());
            return self.pass(line);
        }
        if method == "notifications/cancelled" {
            (self.listening).retain(|l| l["id"] != v["params"]["requestId"]);
        }
        // A notification or an answer is only a running server's; a batch may hold requests.
        if !v.is_array() && (method.is_empty() || id.is_null()) {
            return self.pass(line);
        }
        if method == "initialize" {
            self.hello = v.clone();
            self.ready = None;
            self.given.clear();
        }
        let list = LISTS.contains(&method).then(|| {
            let mut params = v["params"].clone();
            if let Some(meta) = params.get_mut("_meta").and_then(Value::as_object_mut) {
                meta.remove("progressToken");
            }
            json!([method, params, self.hello["params"]]).to_string()
        });
        if self.server.is_none() {
            let saved = match method {
                "ping" => Some(json!({"result": {}})),
                _ => (list.as_ref().and_then(|k| self.lists.get(k))).map(|l| l["answer"].clone()),
            };
            if let Some(mut answer) = saved {
                if let Some(key) = list {
                    self.gave(key, v.clone(), &answer);
                }
                answer["jsonrpc"] = "2.0".into();
                answer["id"] = id.clone();
                let line = answer.to_string();
                return match method {
                    "tools/list" => self.in_turn(line.as_bytes()),
                    _ => say(line.as_bytes()),
                };
            }
        }
        self.used |= list.is_none() && method != "ping";
        if !v.is_array() {
            self.asked.insert(id.to_string(), (v.clone(), list));
        }
        if self.server.is_none()
            && let Err(e) = self.start(method == "initialize")
        {
            return self.gone(&format!("{} didn't start: {e}", self.command[0]));
        }
        self.pass(line);
    }

    /// Starts the server; one the agent has already greeted, through this, is greeted again first.
    fn start(&mut self, greeted: bool) -> io::Result<()> {
        // Windows finds an `npx.cmd` only by its whole name.
        #[cfg(windows)]
        let program = procs::find(&self.command[0], None, "")
            .unwrap_or_else(|| PathBuf::from(&self.command[0]));
        #[cfg(not(windows))]
        let program = &self.command[0];
        let mut c = spawn::windowless(program);
        c.args(&self.command[1..])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        // In the agent's own group, so whatever ends the session's processes ends this one too.
        let mut child = procs::spawn(&mut c)?;
        let (stdin, stdout) = (child.stdin.take().unwrap(), child.stdout.take().unwrap());
        self.run += 1;
        let (tx, run) = (self.tx.clone(), self.run);
        thread::spawn(move || {
            lines(stdout, |l| tx.send(Heard::Server(run, l)).is_ok());
            let _ = tx.send(Heard::ServerGone(run));
        });
        let mut server = Server {
            child,
            stdin,
            held: None,
        };
        if !greeted && !self.hello.is_null() {
            let mut hello = self.hello.clone();
            hello["id"] = HELLO.into();
            write(&mut server.stdin, hello.to_string().as_bytes())?;
            server.held = Some(vec![]);
        }
        let now = server.held.is_none();
        self.server = Some(server);
        if now {
            self.greeted();
        }
        Ok(())
    }

    /// The server is ready for what the agent sent before it started.
    fn greeted(&mut self) {
        let given = (self.given.iter()).map(|(key, (asked, _))| {
            let mut again = asked.clone();
            again["id"] = format!("{AGAIN}{key}").into();
            again
        });
        let first = self.listening.iter().cloned().chain(given);
        let first: Vec<_> = first.map(|v| v.to_string().into_bytes()).collect();
        let held = self.server.as_mut().and_then(|s| s.held.take());
        let ready = self.ready.clone().into_iter();
        for line in ready.chain(first).chain(held.unwrap_or_default()) {
            self.pass(line);
        }
    }

    /// Hands the server a line; with none running it has nothing to hear.
    fn pass(&mut self, line: Vec<u8>) {
        match self.server.as_mut() {
            Some(Server {
                held: Some(held), ..
            }) => held.push(line),
            // One that can't be written to has ended, which its reader says.
            Some(s) => drop(write(&mut s.stdin, &line)),
            None => {}
        }
    }

    /// The server's line: the agent's, but for the answer to the greeting sent again.
    fn answer(&mut self, line: Vec<u8>) {
        self.since = Instant::now();
        let v: Value = serde_json::from_slice(&line).unwrap_or_default();
        if v["id"] == HELLO && v.get("method").is_none() {
            return self.greeted();
        }
        // The list as it is now: the agent hears of it only if it isn't the one it was given.
        if let Some(key) = v["id"].as_str().and_then(|i| i.strip_prefix(AGAIN))
            && v.get("method").is_none()
        {
            self.lists.remove(key);
            self.save(key.into(), &v);
            let old = self.given.get(key).map(|(_, hash)| hash);
            if v.get("error").is_none() && old != Some(&hash(&v)) {
                let mut changed = json!({"jsonrpc": "2.0", "method": CHANGED, "params": {}});
                if let Some(l) = self.listening.first() {
                    changed["params"]["_meta"][SUBSCRIPTION] = l["id"].clone();
                }
                say(changed.to_string().as_bytes());
            }
            return;
        }
        if v["method"] == CHANGED {
            self.lists.clear();
            let _ = fs::remove_file(&self.file);
        } else if v.get("method").is_none() {
            self.listening.retain(|l| l["id"] != v["id"]);
            if let Some((asked, Some(key))) = self.asked.remove(&v["id"].to_string()) {
                let tools = asked["method"] == "tools/list";
                self.gave(key.clone(), asked, &v);
                self.save(key, &v);
                if tools {
                    return self.in_turn(&line);
                }
            }
        }
        say(&line);
    }

    /// Gives the agent a tool list, one session at a time for each server: agents that share a
    /// folder write it there at once, and two writing together trip over each other's files.
    fn in_turn(&self, line: &[u8]) {
        let name = system::sha1(json!(self.command).to_string().as_bytes());
        let turn = (self.file.parent()).and_then(|dir| projects::lock(dir, &name).ok());
        say(line);
        if turn.is_some() {
            thread::sleep(TURN);
        }
    }

    fn gave(&mut self, key: String, asked: Value, answer: &Value) {
        if asked["method"] == "tools/list" {
            self.given.insert(key, (asked, hash(answer)));
        }
    }

    /// Keeps a list's answer: never a failure that may pass, nor no tools at all, as a server that
    /// isn't signed in yet may say. Any failure to discover is kept, as a server too old for it
    /// words that its own way, and the greeting asked next tells one that can't serve.
    fn save(&mut self, key: String, v: &Value) {
        let none = v["result"]["tools"].as_array().is_some_and(Vec::is_empty);
        let answer = match v.get("error") {
            Some(e) if e["code"] == -32601 || key.starts_with("[\"server/discover\"") => {
                json!({"error": e})
            }
            None if !none => json!({"result": v["result"]}),
            // It may give them later in the session, so it isn't ended for being unused.
            _ => {
                self.used = true;
                return;
            }
        };
        self.lists
            .insert(key, json!({"at": now_ms(), "answer": answer}));
        let Some(dir) = self.file.parent() else {
            return;
        };
        // One that can't be saved is asked for again next time.
        let _ = fs::create_dir_all(dir);
        let _ = write_atomic(&self.file, json!(self.lists).to_string().as_bytes());
        sweep(dir);
    }

    /// The server is no more: whatever waits on it hears so, and the next request starts another.
    fn gone(&mut self, why: &str) {
        self.server = None;
        for (_, (asked, _)) in self.asked.drain() {
            let error = json!({"code": -32000, "message": why});
            say(json!({"jsonrpc": "2.0", "id": asked["id"], "error": error})
                .to_string()
                .as_bytes());
        }
    }
}

/// Removes the lists too old to be read, a removed server's among them.
fn sweep(dir: &Path) {
    for f in fs::read_dir(dir).into_iter().flatten().flatten() {
        let old = (f.metadata().and_then(|m| m.modified()).ok())
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age > FRESH);
        if old {
            let _ = fs::remove_file(f.path());
        }
    }
}
