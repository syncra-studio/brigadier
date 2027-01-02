//! MCP over HTTP through the system's curl (its TLS; no client of our own): Streamable HTTP, and
//! the HTTP+SSE of 2024-11-05 before it. What a server says is told as it comes, so it can ask
//! something in the middle of a call.

use super::{START, reach, str};
use serde_json::{Map, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdout, Stdio};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

/// A server's refusal of what it was sent with; a library one's sign-in is retried once on it.
pub(super) const REFUSED: &str = "it needs a sign-in that only its own agent holds";
/// The stream a server may speak on outside any call.
pub(super) const SIDE: &str = "side";

/// What comes back on a connection.
pub(super) enum Got {
    Said(Value),
    /// The request of this id gets nothing more, and why, where something went wrong; null is the
    /// whole connection.
    Over(Value, String),
    /// Where an old server takes its messages.
    At(String),
}

/// A server reached by URL.
pub(super) struct Link {
    url: String,
    headers: Map<String, Value>,
    /// A library server's data folder and key [D417].
    signed: Option<(PathBuf, String)>,
    title: String,
    session: Arc<Mutex<Option<String>>>,
    /// The version `initialize` settled on.
    pub(super) version: Option<String>,
    /// An old server's address for messages; its answers come on its one stream.
    post: Option<String>,
    tell: Sender<Got>,
    /// Each request under way.
    curls: Vec<Arc<Mutex<Child>>>,
}

impl Drop for Link {
    fn drop(&mut self) {
        for c in &self.curls {
            let _ = c.lock().unwrap().kill();
        }
    }
}

impl Link {
    pub(super) fn new(
        url: String,
        headers: Map<String, Value>,
        signed: Option<(PathBuf, String)>,
        tell: Sender<Got>,
    ) -> Link {
        Link {
            url,
            headers,
            signed,
            title: String::new(),
            session: Arc::default(),
            version: None,
            post: None,
            tell,
            curls: vec![],
        }
    }

    /// Takes a library server's current key or token, so a sign-out or sign-in holds at once; past
    /// a refusal (`stale`) refreshed by the daemon first. False: it isn't a library one.
    fn renew(&mut self, stale: bool) -> Result<bool, String> {
        let Some((data, key)) = &self.signed else {
            return Ok(false);
        };
        let used = (self.headers.get("Authorization").and_then(Value::as_str)).filter(|_| stale);
        let (url, headers, title) = crate::signin::reach(data, key, used)?;
        // A server re-added at another address: its credentials never go to the old one.
        if reach::filled(&url.into())? != self.url.as_str() {
            return Err("its address changed; call it again".into());
        }
        if let Value::Object(h) = reach::filled(&headers.into())? {
            self.headers = h;
        }
        self.title = title;
        Ok(true)
    }

    /// Sends one message: a request's answers are told as they come, any other is waited for.
    /// `stateless`: a stateless server's schema of the tool it calls, for the headers it mirrors.
    pub(super) fn send(
        &mut self,
        msg: &Value,
        wait: Duration,
        stateless: Option<&Value>,
    ) -> Result<(), String> {
        self.renew(false)?;
        let more = stateless.map_or(vec![], |schema| revision(msg, schema));
        if msg["method"].is_string() && msg.get("id").is_some() {
            return self.start(Some(msg), more, msg["id"].clone(), self.tell.clone());
        }
        let (tell, heard) = channel();
        self.start(Some(msg), more, Value::Null, tell)?;
        while let Ok(got) = heard.recv_timeout(wait) {
            if let Got::Over(_, why) = got {
                return if why.is_empty() { Ok(()) } else { Err(why) };
            }
        }
        Err(format!("no answer in {}s", wait.as_secs()))
    }

    /// Opens the stream a server with a session speaks on outside any call.
    pub(super) fn listen(&mut self) -> Result<(), String> {
        if self.session.lock().unwrap().is_none() {
            return Ok(());
        }
        self.start(None, vec![], SIDE.into(), self.tell.clone())
    }

    /// Opens an old server's one stream, which first names where its messages go.
    pub(super) fn old(&mut self, heard: &Receiver<Got>) -> Result<(), String> {
        let mut again = false;
        self.renew(false)?;
        self.start(None, vec![], Value::Null, self.tell.clone())?;
        loop {
            match heard.recv_timeout(START) {
                Ok(Got::At(to)) => {
                    let at = under(&self.url, &to);
                    self.post = Some(at.ok_or("it takes its messages at another site")?);
                    return Ok(());
                }
                Ok(Got::Over(_, why)) => {
                    if self.over(why, &mut again)? {
                        self.start(None, vec![], Value::Null, self.tell.clone())?;
                    }
                }
                Ok(Got::Said(_)) => {}
                Err(_) => return Err(format!("no answer in {}s", START.as_secs())),
            }
        }
    }

    /// A request that ended without its answer: true to send it once more, with a fresh token.
    pub(super) fn over(&mut self, why: String, again: &mut bool) -> Result<bool, String> {
        match why.as_str() {
            REFUSED if !*again && self.renew(true)? => {
                *again = true;
                Ok(true)
            }
            REFUSED if self.signed.is_some() => Err(crate::signin::asks(&self.title)),
            "" if self.post.is_some() => Ok(false),
            "" => Err("it gave no answer".into()),
            _ => Err(why),
        }
    }

    /// Starts one request, a POST of `msg` or a stream to listen to. Everything about it goes to
    /// curl on its stdin, so no secret is in the process list or a file.
    fn start(
        &mut self,
        msg: Option<&Value>,
        more: Vec<String>,
        of: Value,
        tell: Sender<Got>,
    ) -> Result<(), String> {
        (self.curls).retain(|c| c.lock().unwrap().try_wait().is_ok_and(|s| s.is_none()));
        let mut config = String::new();
        let mut set = |k: &str, v: &str| {
            let v = v.replace(['\r', '\n'], "").replace('\\', "\\\\");
            config += &format!("{k} = \"{}\"\n", v.replace('"', "\\\""));
        };
        set("url", (msg.and(self.post.as_ref())).unwrap_or(&self.url));
        for (k, v) in &self.headers {
            set("header", &format!("{k}: {}", str(v)));
        }
        if let Some(s) = &*self.session.lock().unwrap() {
            set("header", &format!("Mcp-Session-Id: {s}"));
        }
        if let Some(v) = &self.version {
            set("header", &format!("MCP-Protocol-Version: {v}"));
        }
        more.iter().for_each(|h| set("header", h));
        match msg {
            Some(msg) => {
                set("header", "Content-Type: application/json");
                set("header", "Accept: application/json, text/event-stream");
                set("data-binary", &msg.to_string());
            }
            None => set("header", "Accept: text/event-stream"),
        }
        let mut c = brigadier_frames::spawn::windowless(brigadier_frames::curl());
        c.args(["-sSNg", "--suppress-connect-headers", "--proto"])
            .args(["=http,https", "-D", "-", "-K", "-"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = c.spawn().map_err(|e| e.to_string())?;
        let mut stdin = child.stdin.take().unwrap();
        let (out, mut err) = (child.stdout.take().unwrap(), child.stderr.take().unwrap());
        let child = Arc::new(Mutex::new(child));
        self.curls.push(child.clone());
        let session = self.session.clone();
        thread::spawn(move || {
            let _ = stdin.write_all(config.as_bytes());
            drop(stdin);
            let r = answers(out, &session, &tell);
            let mut said = String::new();
            let _ = err.read_to_string(&mut said);
            let _ = child.lock().unwrap().wait();
            let why = r.err().unwrap_or_else(|| said.trim().to_string());
            let _ = tell.send(Got::Over(of, why));
        });
        Ok(())
    }
}

/// Reads one response, its session id kept, and tells what its JSON or event-stream body says.
// shortcut: a stream cut in the middle isn't picked up again (`Last-Event-ID`); upgrade if a server cuts them.
fn answers(
    out: ChildStdout,
    session: &Mutex<Option<String>>,
    tell: &Sender<Got>,
) -> Result<(), String> {
    let mut from = BufReader::new(out);
    let line = |from: &mut BufReader<ChildStdout>| {
        let mut l = vec![];
        let read = from.read_until(b'\n', &mut l).unwrap_or(0);
        (read > 0).then(|| {
            String::from_utf8_lossy(&l)
                .trim_end_matches(['\r', '\n'])
                .to_string()
        })
    };
    // Past any interim `1xx` head.
    let (status, head) = loop {
        let mut head = vec![];
        while let Some(l) = line(&mut from).filter(|l| !l.is_empty()) {
            head.push(l);
        }
        // Curl says why.
        let Some(first) = head.first() else {
            return Ok(());
        };
        let status = first.split_whitespace().nth(1).and_then(|s| s.parse().ok());
        match status.unwrap_or(0u16) {
            100..=199 => {}
            s => break (s, head),
        }
    };
    if status == 401 || status == 403 {
        return Err(REFUSED.into());
    }
    if status >= 300 {
        let mut body = vec![];
        let _ = from.take(1200).read_to_end(&mut body);
        let body = String::from_utf8_lossy(&body);
        let body = body.chars().take(300).collect::<String>();
        return Err(format!("HTTP {status}: {body}"));
    }
    let header = |name: &str| {
        (head.iter().filter_map(|l| l.split_once(':')))
            .find_map(|(k, v)| k.eq_ignore_ascii_case(name).then(|| v.trim().to_string()))
    };
    if let Some(id) = header("mcp-session-id") {
        *session.lock().unwrap() = Some(id);
    }
    let said = |text: &str| {
        match serde_json::from_str(text) {
            Ok(Value::Array(all)) => all,
            Ok(v) => vec![v],
            Err(_) => vec![],
        }
        .into_iter()
        .for_each(|v| drop(tell.send(Got::Said(v))))
    };
    if !header("content-type").is_some_and(|t| t.starts_with("text/event-stream")) {
        let mut body = String::new();
        let _ = from.read_to_string(&mut body);
        said(&body);
        return Ok(());
    }
    let (mut event, mut data) = (String::new(), vec![]);
    loop {
        let l = line(&mut from);
        match l.as_deref() {
            None | Some("") => {
                match event.as_str() {
                    "endpoint" => drop(tell.send(Got::At(data.join("\n")))),
                    _ => said(&data.join("\n")),
                }
                (event, data) = (String::new(), vec![]);
            }
            Some(l) => match l.split_once(':') {
                Some(("data", v)) => data.push(v.strip_prefix(' ').unwrap_or(v).to_string()),
                Some(("event", v)) => event = v.trim().into(),
                _ => {}
            },
        }
        if l.is_none() {
            return Ok(());
        }
    }
}

/// `to` as an old server at `url` names it, only at its own site.
fn under(url: &str, to: &str) -> Option<String> {
    let (site, path) = crate::signin::parts(url);
    let full = match to {
        _ if to.contains("://") => to.to_string(),
        _ if to.starts_with('/') => format!("{site}{to}"),
        _ => format!(
            "{site}{}/{to}",
            path.rsplit_once('/').map_or("", |(p, _)| p)
        ),
    };
    (crate::signin::parts(&full).0.eq_ignore_ascii_case(site)).then_some(full)
}

/// The stateless revision's headers: its version, the method, the tool or resource it names, and
/// each argument its schema marks with `x-mcp-header` (2026-07-28 Streamable HTTP).
fn revision(msg: &Value, schema: &Value) -> Vec<String> {
    let method = str(&msg["method"]);
    let mut all = vec![
        format!("MCP-Protocol-Version: {}", super::STATELESS),
        format!("Mcp-Method: {method}"),
    ];
    let named = match method {
        "tools/call" => &msg["params"]["name"],
        "resources/read" => &msg["params"]["uri"],
        _ => &Value::Null,
    };
    if let Some(name) = named.as_str() {
        all.push(format!("Mcp-Name: {}", field(name)));
        mirror(schema, &msg["params"]["arguments"], &mut all);
    }
    all
}

/// A header value as the revision takes it: plain ASCII as it is, else its UTF-8 in base64.
fn field(v: &str) -> String {
    let plain = v.bytes().all(|b| b == b' ' || b.is_ascii_graphic());
    match plain && v.trim() == v && !v.starts_with("=?base64?") {
        true => v.to_string(),
        false => format!("=?base64?{}?=", brigadier_frames::base64(v.as_bytes())),
    }
}

/// `Mcp-Param-<name>` for each argument whose schema property, through `properties` only, names
/// a header; an absent or null one has none.
// shortcut: a tool whose annotations break the rules isn't dropped from its list; upgrade if one appears.
fn mirror(schema: &Value, args: &Value, out: &mut Vec<String>) {
    for (k, p) in schema["properties"].as_object().into_iter().flatten() {
        let v = &args[k];
        let text = match v {
            Value::String(s) => Some(s.clone()),
            Value::Bool(_) | Value::Number(_) => Some(v.to_string()),
            _ => None,
        };
        if let (Some(name), Some(text)) = (p["x-mcp-header"].as_str(), text) {
            out.push(format!("Mcp-Param-{name}: {}", field(&text)));
        }
        if v.is_object() {
            mirror(p, v, out);
        }
    }
}
