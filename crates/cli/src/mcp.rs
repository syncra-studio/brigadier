//! `brigadier mcp list | tools <server> | call <server> <tool> [<json>]` [D89, D100, D3023]: the
//! user's own MCP servers, read only from each agent's own config, with Brigadier's daemon as their
//! client, the same on every agent (the old app's `cli_mcp.rs`). One connection per caller and
//! server is kept while it is used, so what a server holds for its client stays good for the next
//! call; it closes after `IDLE` unused.

pub(crate) mod app;
pub(crate) mod connectors;
mod http;
mod list;
mod picture;
mod reach;
use http::{Got, SIDE};
use list::{list, missing, tools};

use brigadier_core::{self as core, adapters, projects};
use brigadier_frames::system;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex, Once};
use std::thread;
use std::time::{Duration, Instant};

/// A kept connection unused this long closes.
const IDLE: Duration = Duration::from_secs(10 * 60);
/// A server's start and handshake (`npx` may download it first).
const START: Duration = Duration::from_secs(60);
/// A page of its tools, listed before a call; one that takes longer is called without.
const LIST: Duration = Duration::from_secs(15);
/// One tool call.
const CALL: Duration = Duration::from_secs(10 * 60);
/// At most this many pages of a server's tools.
const PAGES: usize = 32;
const ENDED: &str = "it ended";
const VERSION: &str = "2025-06-18";
/// The revision without `initialize`, every request saying its version itself (SEP-2575) [D62].
pub(super) const STATELESS: &str = "2026-07-28";

enum Way {
    Pipe { child: Child, stdin: ChildStdin },
    Http(http::Link),
}

struct Conn {
    way: Way,
    heard: Receiver<Got>,
    next: u64,
    used: Instant,
    /// It speaks `STATELESS`: no handshake, its version and ours on each request.
    stateless: bool,
    /// Its tools by name as they were last listed, and whether a call has had them listed.
    tools: HashMap<String, Value>,
    listed: bool,
    /// What it's told Brigadier can do.
    offers: Value,
}

impl Drop for Conn {
    fn drop(&mut self) {
        if let Way::Pipe { child, .. } = &mut self.way {
            // Its whole group: an `npx` or shell launcher leaves the server itself behind.
            brigadier_frames::spawn::kill_tree(child.id());
            let _ = child.wait();
        }
    }
}

type Slot = Arc<Mutex<Option<Conn>>>;
static POOL: Mutex<Option<HashMap<(String, String), Slot>>> = Mutex::new(None);
static SWEEP: Once = Once::new();

/// The connection slot of `me` to `server`, made empty the first time.
fn slot(me: &str, server: &str) -> Slot {
    SWEEP.call_once(|| {
        thread::spawn(|| {
            loop {
                thread::sleep(Duration::from_secs(30));
                let slots: Vec<Slot> = (POOL.lock().unwrap().iter().flatten())
                    .map(|(_, s)| s.clone())
                    .collect();
                for s in slots {
                    // A busy one is in use; the next pass sees it.
                    if let Ok(mut c) = s.try_lock()
                        && c.as_ref().is_some_and(|c| c.used.elapsed() > IDLE)
                    {
                        *c = None;
                    }
                }
            }
        });
    });
    let mut pool = POOL.lock().unwrap();
    let pool = pool.get_or_insert_with(HashMap::new);
    let key = (me.to_string(), server.to_string());
    pool.entry(key).or_default().clone()
}

fn refuse(message: &str) -> Value {
    json!({"ok": false, "error": message})
}

/// The library's servers on for the caller's project, then those every agent's config holds for
/// its folder (else the caller's own), by name once, the first agent's; switched-off ones left
/// out, and an agent's own copy of a library one [D407]. Then the accounts' connectors, and what
/// `listed` says of them.
fn servers(data: &Path, me: &str, on: connectors::On) -> (Vec<Value>, PathBuf, connectors::Listed) {
    let spec = core::load(data, me).ok();
    let id = spec
        .as_ref()
        .and_then(|s| core::library::scope(s).map(String::from));
    let project = id.as_ref().and_then(|p| projects::get(data, p).ok());
    let cwd = PathBuf::from(spec.as_ref().map(|s| s.cwd.clone()).unwrap_or_default());
    // A project's own files (`.mcp.json`, `.codex/config.toml`) name programs: read only once it's
    // trusted, as Settings › Plugins reads them; else each agent's home alone.
    let folder = (project.filter(|p| p.trusted == Some(true)))
        .map_or_else(|| system::home_path(""), |p| PathBuf::from(p.folder));
    let mut all: Vec<Value> = (core::library::on_for(data, id.as_deref()).into_iter())
        .filter(|i| i["kind"] == "server")
        .map(|mut i| {
            i["agent"] = "library".into();
            i
        })
        .collect();
    core::library::with_secrets(data, &mut all);
    let library = |x: &Value, s: &Value| x["key"].is_string() && core::library::same(s, x);
    let runs = connectors::runs(data, spec.as_ref(), on);
    for a in adapters::all() {
        let own = connectors::own(&runs, a, &folder);
        // One the library found and holds off here stays out, as Settings › Plugins says.
        let off = core::library::own_off(data, id.as_deref(), &own);
        let held = |s: &Value| off.iter().any(|n| s["name"] == n.as_str());
        for mut s in own.into_iter().filter(|s| !held(s)) {
            s["agent"] = a.label().into();
            // One found on this machine runs as the agent has it, with its env [D721]; so does one
            // only each agent signs in to, added by hand too [wave4 D2045].
            let found =
                |x: &Value| (x["found"].is_array() || x["sign_in"] == "cli") && library(x, &s);
            if s["enabled"] != false
                && let Some(x) = all.iter_mut().find(|x| found(x))
            {
                // One that signs in keeps its library name and Brigadier's own sign-in [D27, D23],
                // unless the agent's entry brings its own key or token.
                if x["url"].is_string() && !x["sign_in"].is_null() && !reach::has_key(&s) {
                    x["type"] = s["type"].take();
                    continue;
                }
                *x = s;
                continue;
            }
            if s["enabled"] == false || all.iter().any(|x| x["name"] == s["name"] || library(x, &s))
            {
                continue;
            }
            all.push(s);
        }
    }
    let mut listed = connectors::listed(data, me, on);
    (listed.servers).retain(|c| !all.iter().any(|s| s["name"] == c["name"]));
    all.append(&mut listed.servers);
    (all, cwd, listed)
}

/// Runs `list`, `tools <server>` or `call <server> <tool> [<json>]` for session `me`.
pub fn run(data: &Path, me: &str, words: &[&str]) -> Value {
    let (all, cwd, listed) = servers(data, me, None);
    let notes = listed.notes.join(" ");
    let find = |name: &str| named(&all, name);
    match words {
        ["list"] => list(data, &all, &notes),
        ["tools", name, only @ ..] if only.len() <= 1 => match find(name) {
            Some(s) => tools(data, me, s, &cwd, only.first().copied()),
            None => missing(name, &notes),
        },
        ["call", name, tool, rest @ ..] if rest.len() <= 1 => {
            let args = match rest.first().map(|a| serde_json::from_str::<Value>(a)) {
                None => json!({}),
                Some(Ok(v)) if v.is_object() => v,
                _ => {
                    return refuse(
                        "Its arguments are one JSON object, in single quotes: '{\"key\": \"value\"}'.",
                    );
                }
            };
            match find(name) {
                Some(s) => call(data, me, s, &cwd, tool, args),
                None => missing(name, &notes),
            }
        }
        _ => refuse(
            "Use `brigadier mcp list`, `mcp tools <server>` or `mcp call <server> <tool> '<json>'`.",
        ),
    }
}

/// The server `name` names: by its own name, else by the one `mcp list` gives for the name its
/// plugin has in an agent's own config, `plugin:slack:slack` [D23], else by its library name, as
/// the start text gives it (`my-db` for an agent's `my_db`).
fn named<'a>(all: &'a [Value], name: &str) -> Option<&'a Value> {
    let short = match name.strip_prefix("plugin:") {
        Some(rest) => rest.rsplit(':').next().unwrap_or(rest),
        None => name,
    };
    (all.iter().find(|s| s["name"] == name))
        .or_else(|| all.iter().find(|s| s["name"] == short))
        .or_else(|| (all.iter()).find(|s| core::library::key_name(str(&s["name"])) == name))
}

fn str(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}

fn call(data: &Path, me: &str, server: &Value, cwd: &Path, tool: &str, args: Value) -> Value {
    let entry = match about(data, me, server, cwd, tool) {
        Ok(entry) => entry,
        Err(e) => return refuse(&e),
    };
    if !app::takes(&entry, "model") {
        return refuse(&format!("{tool} is only for the page it belongs to."));
    }
    let card = app::start(data, me, server, &entry);
    let params = json!({"name": tool, "arguments": args});
    let r = request(data, me, server, cwd, "tools/call", params, CALL);
    let shown = card.is_some_and(|card| card.end(data, server, cwd, &args, &r));
    let r = match r {
        Ok(r) => r,
        Err(e) => return refuse(&e),
    };
    let parts: Vec<String> = (r["content"].as_array().into_iter().flatten())
        .map(|c| match str(&c["type"]) {
            "text" => str(&c["text"]).to_string(),
            "image" if let Some(line) = picture::saved(data, me, c) => line,
            "image" | "audio" => format!(
                "[{} {}, {} bytes as base64]",
                str(&c["type"]),
                str(&c["mimeType"]),
                str(&c["data"]).len()
            ),
            "resource" => match c["resource"]["text"].as_str() {
                Some(t) => t.to_string(),
                None => format!("[resource {}]", str(&c["resource"]["uri"])),
            },
            "resource_link" => format!("[link {}]", str(&c["uri"])),
            _ => c.to_string(),
        })
        .collect();
    let mut text = parts.join("\n");
    if text.is_empty() && !r["structuredContent"].is_null() {
        text = r["structuredContent"].to_string();
    }
    if shown {
        text += app::SHOWN;
    }
    match r["isError"] == true {
        true => refuse(&text),
        false => json!({"ok": true, "result": r, "text": text}),
    }
}

/// One request on `me`'s kept connection to `server`, opened first if there is none; a connection
/// that failed is dropped, so the next call opens a fresh one.
fn request(
    data: &Path,
    me: &str,
    server: &Value,
    cwd: &Path,
    method: &str,
    params: Value,
    wait: Duration,
) -> Result<Value, String> {
    let name = str(&server["name"]);
    let slot = slot(me, name);
    let mut held = slot.lock().unwrap();
    if held.is_none() {
        *held = Some(open(data, server, cwd)?);
    }
    let conn = held.as_mut().unwrap();
    // Only a broken connection is dropped; the server's own error keeps it.
    let r = match ask(conn, method, params, wait) {
        Ok(answer) => {
            conn.used = Instant::now();
            if let (Ok(r), "tools/list") = (&answer, method) {
                known(conn, r);
            }
            answer
        }
        Err(e) => {
            *held = None;
            Err(e)
        }
    };
    r.map_err(|e| format!("{name}: {e}"))
}

/// Keeps a `tools/list` page's tools.
fn known(conn: &mut Conn, page: &Value) {
    for t in page["tools"].as_array().into_iter().flatten() {
        conn.tools.insert(str(&t["name"]).to_string(), t.clone());
    }
}

/// What `server` says of its `tool`, null where it lists none by that name: it may bring a page, and
/// a stateless HTTP call mirrors the arguments its schema marks into headers. Err: it can't be reached.
fn about(data: &Path, me: &str, server: &Value, cwd: &Path, tool: &str) -> Result<Value, String> {
    let slot = slot(me, str(&server["name"]));
    let mut held = slot.lock().unwrap();
    if held.is_none() {
        *held = Some(open(data, server, cwd)?);
    }
    let conn = held.as_mut().unwrap();
    let http = matches!(conn.way, Way::Http(_)) && conn.stateless;
    if !conn.tools.contains_key(tool) && (http || !conn.listed) {
        conn.listed = true;
        let mut cursor = Value::Null;
        for _ in 0..PAGES {
            let page = match &cursor {
                Value::Null => json!({}),
                c => json!({"cursor": c}),
            };
            match ask(conn, "tools/list", page, LIST) {
                Ok(Ok(r)) => {
                    known(conn, &r);
                    cursor = r["nextCursor"].clone();
                }
                // The call itself still goes, on a fresh one where this one ended.
                Err(e) if e == ENDED => {
                    *held = None;
                    return Ok(Value::Null);
                }
                _ => break,
            }
            if !cursor.is_string() {
                break;
            }
        }
    }
    Ok(conn.tools.get(tool).cloned().unwrap_or_default())
}

/// Starts or reaches a server and greets it: `server/discover` first, then, from a server that
/// doesn't answer it with our revision, `initialize` (SEP-2575), on a fresh connection where the
/// first broke or stayed silent [D62]. One that takes no `initialize` over Streamable HTTP is an
/// old one, reached over HTTP+SSE, as is one its config calls that.
fn open(data: &Path, server: &Value, cwd: &Path) -> Result<Conn, String> {
    let fresh = |stateless, old| -> Result<Conn, String> {
        let (way, heard) = reach::reach(data, server, cwd, old)?;
        Ok(Conn {
            way,
            heard,
            next: 1,
            used: Instant::now(),
            stateless,
            tools: HashMap::new(),
            listed: false,
            offers: app::offers(data),
        })
    };
    if server["type"] == "sse" {
        return greet(fresh(false, true)?);
    }
    let mut conn = fresh(true, false)?;
    match ask(&mut conn, "server/discover", json!({}), START) {
        Ok(Ok(r))
            if r["supportedVersions"]
                .as_array()
                .is_some_and(|v| v.contains(&json!(STATELESS))) =>
        {
            return Ok(conn);
        }
        Ok(_) => conn.stateless = false,
        Err(_) => conn = fresh(false, false)?,
    }
    greet(conn).or_else(|e| match e.starts_with("HTTP 4") {
        true => greet(fresh(false, true).map_err(|_| e)?),
        false => Err(e),
    })
}

/// The handshake of a server that takes `initialize`.
fn greet(mut conn: Conn) -> Result<Conn, String> {
    let hello = json!({"protocolVersion": VERSION, "capabilities": conn.offers,
        "clientInfo": {"name": "brigadier", "version": env!("CARGO_PKG_VERSION")}});
    let r = ask(&mut conn, "initialize", hello, START)??;
    if let Way::Http(link) = &mut conn.way {
        link.version = r["protocolVersion"].as_str().map(String::from);
    }
    let ready = json!({"jsonrpc": "2.0", "method": "notifications/initialized"});
    send(&mut conn, &ready, START)?;
    if let Way::Http(link) = &mut conn.way {
        link.listen()?;
    }
    Ok(conn)
}

/// One request and its answer, Err inside for the server's own error, outside for a broken
/// connection; a server's own requests meanwhile are answered: a ping, and "not served" for the rest.
fn ask(
    conn: &mut Conn,
    method: &str,
    params: Value,
    wait: Duration,
) -> Result<Result<Value, String>, String> {
    let id = conn.next;
    conn.next += 1;
    let mut params = params;
    if conn.stateless {
        params["_meta"] = json!({
            "io.modelcontextprotocol/protocolVersion": STATELESS,
            "io.modelcontextprotocol/clientCapabilities": conn.offers,
            "io.modelcontextprotocol/clientInfo": {"name": "brigadier", "version": env!("CARGO_PKG_VERSION")},
        });
    }
    let msg = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
    let end = Instant::now() + wait;
    send(conn, &msg, wait)?;
    let (mut again, mut listened) = (false, false);
    loop {
        let left = end.saturating_duration_since(Instant::now());
        let got = conn.heard.recv_timeout(left).map_err(|e| match e {
            RecvTimeoutError::Timeout => format!("no answer in {}s", wait.as_secs()),
            RecvTimeoutError::Disconnected => ENDED.into(),
        })?;
        match (got, &mut conn.way) {
            (Got::Said(v), _) if v["id"] == id && v.get("method").is_none() => {
                return Ok(match v.get("error") {
                    Some(e) => Err(e["message"]
                        .as_str()
                        .map_or_else(|| e.to_string(), String::from)),
                    None => Ok(v["result"].clone()),
                });
            }
            (Got::Said(v), _) => {
                if let (Some(m), Some(rid)) = (v["method"].as_str(), v.get("id")) {
                    let reply = match m {
                        "ping" => json!({"jsonrpc": "2.0", "id": rid, "result": {}}),
                        _ => {
                            json!({"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": "Brigadier doesn't serve this."}})
                        }
                    };
                    send(conn, &reply, wait)?;
                }
            }
            (Got::Over(of, why), Way::Http(link)) if of == id => {
                if link.over(why, &mut again)? {
                    send(conn, &msg, wait)?;
                }
            }
            (Got::Over(Value::Null, why), _) => {
                return Err(if why.is_empty() { ENDED.into() } else { why });
            }
            // A server that has no such stream refuses it; one that ended opens again.
            (Got::Over(of, why), Way::Http(link))
                if of == SIDE && !listened && why != http::REFUSED && !why.starts_with("HTTP") =>
            {
                listened = true;
                link.listen()?;
            }
            _ => {}
        }
    }
}

/// Sends one message: on a pipe, its line; over HTTP, its POST.
fn send(conn: &mut Conn, msg: &Value, wait: Duration) -> Result<(), String> {
    match &mut conn.way {
        Way::Pipe { stdin, .. } => writeln!(stdin, "{msg}")
            .and_then(|_| stdin.flush())
            .map_err(|_| ENDED.to_string()),
        Way::Http(link) => {
            // A stateless one's call: its tool's schema, for the headers it mirrors.
            let tool = msg["params"]["name"].as_str().unwrap_or("");
            let schema = conn
                .tools
                .get(tool)
                .map_or(&Value::Null, |t| &t["inputSchema"]);
            link.send(msg, wait, conn.stateless.then_some(schema))
        }
    }
}
