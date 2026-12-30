//! The page a server brings with a tool (the open MCP Apps standard, 2026-01-26): read once its tool
//! has answered, kept with the chat, and what the page then asks of its own server. The page is a
//! stranger's: what it sends is checked here, and it reaches the tools of its own server alone.

mod asks;
pub(crate) use asks::{answered, live};

use super::{CALL, about, http, named, request, servers, str};
use brigadier_core::{
    self as core, Spec, answer,
    draw::{self, app},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io;
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

const KIND: &str = "text/html;profile=mcp-app";
/// What the agent hears past its tool's own words.
pub(super) const SHOWN: &str = "\n[The user sees this tool's own page for this result in the chat. Don't repeat what it shows; add only what it doesn't.]";
/// The page itself, or a list that names it.
const READ: Duration = Duration::from_secs(20);
const MOST_RESULT: usize = 4 << 20;
const MOST_ARGS: usize = 64 << 10;
const MOST_STATE: usize = 64 << 10;
/// The result's words kept on the row, for the phone.
const MOST_TEXT: usize = 2000;
const MOST_HOSTS: usize = 40;
/// Calls pages have under way at once, so they never hold every thread the app's own work runs on.
const BUSY: usize = 8;

/// What a server is told: Brigadier shows pages, unless the user turned interactive replies off.
pub(super) fn offers(data: &Path) -> Value {
    let mut all = json!({"elicitation": super::asks::offers()});
    if answer::enabled(data) {
        all["extensions"] = json!({"io.modelcontextprotocol/ui": {"mimeTypes": [KIND]}});
    }
    all
}

/// Whether `who`, the "model" or the "app" (the page), may call `tool`: both, unless it says.
pub(super) fn takes(tool: &Value, who: &str) -> bool {
    (tool["_meta"]["ui"]["visibility"].as_array()).is_none_or(|all| all.iter().any(|w| w == who))
}

/// The page `tool` names, by the standard's key or the one before it.
fn page_of(tool: &Value) -> Option<&str> {
    let meta = &tool["_meta"];
    let uri = (meta["ui"]["resourceUri"].as_str()).or_else(|| meta["ui/resourceUri"].as_str());
    uri.filter(|u| u.starts_with("ui://") && u.len() <= 2048)
}

/// Which server this is, past its name: a page never calls another put under the same one.
fn key(server: &Value) -> String {
    let what = json!([server["url"], server["command"], server["args"]]).to_string();
    let hash = Sha256::digest(what.as_bytes());
    hash.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

/// A tool's page on its way into the chat: its row is there, and its tool runs.
pub(super) struct Card {
    spec: Spec,
    id: String,
    uri: String,
}

/// Puts the row for `tool`'s page in the chat, where it names one and a turn runs. Whatever stops
/// it, the call itself goes on as it would without.
pub(super) fn start(data: &Path, me: &str, server: &Value, tool: &Value) -> Option<Card> {
    let uri = page_of(tool)?.to_string();
    let spec = core::load(data, me).ok()?;
    if !answer::enabled(data) {
        return None;
    }
    let thread = crate::answers::read(&spec.dir).ok()?;
    crate::draw::turn(&thread).ok()?;
    let taken = |id: &str| thread.app(id).is_some();
    let id = crate::draw::claim(&app::dir(&spec.dir), 'a', taken).ok()?;
    let title = [&tool["title"], &tool["annotations"]["title"], &tool["name"]]
        .iter()
        .map(|t| draw::line(str(t), 120))
        .find(|t| !t.is_empty())?;
    let note = json!({"phase": "start", "id": id, "title": title, "server": server["name"], "key": key(server)});
    let card = Card { spec, id, uri };
    card.note(data, note).then_some(card)
}

impl Card {
    fn note(&self, data: &Path, note: Value) -> bool {
        let logged = crate::draw::note(data, &self.spec, "app", |thread| {
            let mut note = note.clone();
            note["turn"] = crate::draw::turn(thread)?.into();
            Ok(Some(note))
        });
        logged.is_ok()
    }

    /// Its tool answered: its page is read and shown with what the tool was given and gave. Whether
    /// the user sees it.
    pub(super) fn end(
        self,
        data: &Path,
        server: &Value,
        cwd: &Path,
        args: &Value,
        answer: &Result<Value, String>,
    ) -> bool {
        let ready = match answer {
            Err(e) => Err(e.clone()),
            Ok(r) if r["isError"] == true => Err(words(r)),
            Ok(r) => self.fetch(data, server, cwd, args, r),
        };
        let note = match ready {
            Ok(bare) => {
                let text: String = words(answer.as_ref().unwrap_or(&Value::Null))
                    .chars()
                    .take(MOST_TEXT)
                    .collect();
                let mut note = json!({"phase": "shown", "id": self.id, "text": text});
                if bare {
                    note["bare"] = true.into();
                }
                note
            }
            Err(e) => {
                let why = match draw::line(&e, 300) {
                    none if none.is_empty() => "Its tool failed.".into(),
                    why => why,
                };
                json!({"phase": "failed", "id": self.id, "error": why})
            }
        };
        let shown = note["phase"] == "shown";
        self.note(data, note) && shown
    }

    /// Reads the page and keeps it, its hosts and its call; whether it asks for no frame round it.
    fn fetch(
        &self,
        data: &Path,
        server: &Value,
        cwd: &Path,
        args: &Value,
        result: &Value,
    ) -> Result<bool, String> {
        let call = json!({"input": args, "result": result}).to_string();
        if call.len() > MOST_RESULT {
            return Err("Its result is too big to show.".into());
        }
        let ask = |method: &str, params: Value| {
            request(
                data,
                &self.spec.id,
                server,
                cwd,
                method,
                params,
                READ,
                &|| true,
            )
        };
        let read = ask("resources/read", json!({"uri": self.uri}))?;
        let all = read["contents"].as_array().map_or(&[][..], Vec::as_slice);
        let content = (all.iter().find(|c| c["uri"] == self.uri.as_str()))
            .or(all.first())
            .ok_or("Its server sent no page.")?;
        let kind: String = (str(&content["mimeType"]).to_lowercase().chars())
            .filter(|c| !c.is_whitespace() && *c != '"')
            .collect();
        if kind != KIND {
            return Err("Its server sent something other than a page.".into());
        }
        let page = match content["text"].as_str() {
            Some(text) => text.to_string(),
            None => (content["blob"].as_str())
                .and_then(brigadier_frames::unbase64)
                .and_then(|raw| String::from_utf8(raw).ok())
                .ok_or("Its page can't be read.")?,
        };
        if page.len() as u64 > draw::MOST_PAGE {
            return Err("Its page is too big to show.".into());
        }
        let mut ui = content["_meta"]["ui"].clone();
        // Said on the server's list of resources instead.
        if ui.is_null()
            && let Ok(list) = ask("resources/list", json!({}))
        {
            let named = |r: &&Value| r["uri"] == self.uri.as_str();
            let entry = (list["resources"].as_array().into_iter().flatten()).find(named);
            ui = entry.map(|r| r["_meta"]["ui"].clone()).unwrap_or_default();
        }
        let hosts = |k: &str| -> Vec<&str> {
            (ui["csp"][k].as_array().into_iter().flatten())
                .filter_map(|h| host(str(h)))
                .take(MOST_HOSTS)
                .collect()
        };
        let hosts =
            json!({"connect": hosts("connectDomains"), "resource": hosts("resourceDomains")});
        let dir = app::dir(&self.spec.dir).join(&self.id);
        for (name, bytes) in [
            ("hosts.json", hosts.to_string()),
            ("call.json", call),
            ("page.html", page),
        ] {
            std::fs::write(dir.join(name), bytes).map_err(|e| e.to_string())?;
        }
        Ok(ui["prefersBorder"] == false)
    }
}

/// A result's own text.
fn words(result: &Value) -> String {
    let parts = result["content"].as_array().into_iter().flatten();
    let texts: Vec<&str> = parts.filter_map(|c| c["text"].as_str()).collect();
    texts.join("\n")
}

/// A host the page may reach, as its server declared it: a named one over TLS, with a port or a
/// `*.` before two labels at the most. Never an address, this Mac, its network, or anything that
/// would say more in the page's policy than one host.
fn host(said: &str) -> Option<&str> {
    let said = said.strip_suffix('/').unwrap_or(said);
    let rest = (said.strip_prefix("https://")).or_else(|| said.strip_prefix("wss://"))?;
    let (name, port) = rest
        .split_once(':')
        .map_or((rest, None), |(n, p)| (n, Some(p)));
    let name = name.strip_prefix("*.").unwrap_or(name);
    let labels: Vec<&str> = name.split('.').collect();
    let plain = |l: &&str| {
        (1..=63).contains(&l.len()) && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    };
    let last = labels.last()?.to_ascii_lowercase();
    let near = ["localhost", "local", "internal", "lan", "arpa"].contains(&last.as_str());
    let fits = said.len() <= 253
        && labels.len() >= 2
        && labels.iter().all(plain)
        && last.starts_with(|c: char| c.is_ascii_alphabetic())
        && !near
        && port.is_none_or(|p| p.parse::<u16>().is_ok_and(|p| p > 0) && !p.starts_with('+'));
    fits.then_some(said)
}

/// What stops a page's call, for the page and for the line under it.
type Stop = (&'static str, String);

fn stopped(server: &Value, e: String, otherwise: &'static str) -> Stop {
    let signed_out = e.contains(http::REFUSED) || e.contains(" needs sign-in");
    let why = match signed_out {
        // Its key is wrong, or its sign-in is one only its agent knows of: no card can help.
        true if server["sign_in"].is_null() => "key",
        true => "sign-in",
        false => otherwise,
    };
    (why, e)
}

/// The app's: what a page needs to open again, and what it asks of its server.
pub(crate) fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let words: Vec<&str> = args.iter().skip(1).map(String::as_str).collect();
    let (verb, id, card, rest) = match words.as_slice() {
        [verb, id, card, rest @ ..] if app::is_id(card) => (*verb, *id, *card, rest),
        _ => return Err(io::Error::other(crate::USAGE)),
    };
    let spec = core::load(data, id)?;
    let dir = app::dir(&spec.dir).join(card);
    let done = match (verb, rest) {
        ("read", []) => {
            let kept = |name: &str| -> io::Result<Value> {
                Ok(serde_json::from_slice(&std::fs::read(dir.join(name))?)?)
            };
            let call = kept("call.json")?;
            let state = kept("state.json").unwrap_or_default();
            // Only its first load may ask the user by itself.
            let fresh = std::fs::File::create_new(dir.join("opened")).is_ok();
            Ok(
                json!({"input": call["input"], "result": call["result"], "state": state, "fresh": fresh}),
            )
        }
        ("state", [raw]) => keep(&dir, raw),
        ("call", [tool, raw]) => call(data, &spec, card, tool, raw, false),
        ("call", [tool, raw, "ask"]) => call(data, &spec, card, tool, raw, true),
        ("resource", [uri]) => resource(data, &spec, card, uri),
        _ => return Err(io::Error::other(crate::USAGE)),
    };
    Ok(match done {
        Ok(mut reply) => {
            reply["ok"] = true.into();
            reply
        }
        Err((why, e)) => json!({"ok": false, "why": why, "error": e}),
    })
}

/// Keeps what the page saves of itself, for when it opens again; null drops it.
fn keep(dir: &Path, raw: &str) -> Result<Value, Stop> {
    let bad = |e: &str| ("refused", e.to_string());
    if raw.len() > MOST_STATE {
        return Err(bad("The state is too big to keep."));
    }
    let state: Value = serde_json::from_str(raw).map_err(|_| bad("The state isn't JSON."))?;
    let file = dir.join("state.json");
    let kept = match state.is_null() {
        true => std::fs::remove_file(&file).or_else(|e| match e.kind() {
            io::ErrorKind::NotFound => Ok(()),
            _ => Err(e),
        }),
        false => core::write_atomic(&file, state.to_string().as_bytes()),
    };
    kept.map(|()| json!({})).map_err(|e| bad(&e.to_string()))
}

/// One of the calls pages may have under way; its place goes with it.
struct Place;
static HELD: AtomicUsize = AtomicUsize::new(0);

impl Place {
    fn take() -> Result<Self, Stop> {
        let place = Place;
        match HELD.fetch_add(1, Ordering::Relaxed) < BUSY {
            true => Ok(place),
            false => Err(("refused", "Too much is under way. Try again.".into())),
        }
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        HELD.fetch_sub(1, Ordering::Relaxed);
    }
}

/// The server a card's page came from, by its row and never by the page's word.
fn own(data: &Path, spec: &Spec, card: &str) -> Result<(Value, std::path::PathBuf, String), Stop> {
    // A card's server never changes, and reading a long chat for each call of a busy page is slow.
    type Pair = (String, String);
    static KNOWN: Mutex<Option<HashMap<Pair, Pair>>> = Mutex::new(None);
    let at = (spec.id.clone(), card.to_string());
    let known = (KNOWN.lock().unwrap().as_ref()).and_then(|all| all.get(&at).cloned());
    let (name, was) = match known {
        Some(known) => known,
        None => {
            let thread = crate::answers::read(&spec.dir).map_err(|e| ("refused", e.to_string()))?;
            let row = thread.app(card).filter(|r| r["shown"] == true);
            let row = row.ok_or(("refused", "This is no longer in the chat.".to_string()))?;
            let known = (
                str(&row["server"]).to_string(),
                str(&row["key"]).to_string(),
            );
            (KNOWN.lock().unwrap().get_or_insert_default()).insert(at, known.clone());
            known
        }
    };
    let (all, cwd, _) = servers(data, &spec.id, None);
    let server = named(&all, &name).filter(|s| key(s) == was);
    let server = server.ok_or_else(|| ("gone", format!("{name} is no longer connected.")))?;
    // Reached through an agent now: its own sign-in here ended.
    if server["connector"] == true {
        return Err(("sign-in", format!("{name} needs sign-in.")));
    }
    Ok((server.clone(), cwd, name))
}

/// A page's call of one of its server's tools, the user asked first unless it only reads. Where
/// `may_ask` is false, one they'd be asked about stops as "press".
fn call(
    data: &Path,
    spec: &Spec,
    card: &str,
    tool: &str,
    raw: &str,
    may_ask: bool,
) -> Result<Value, Stop> {
    let args = (Some(raw).filter(|r| r.len() <= MOST_ARGS))
        .and_then(|r| serde_json::from_str::<Value>(r).ok())
        .filter(Value::is_object);
    let args = args.ok_or(("refused", "Its arguments can't be sent.".to_string()))?;
    let _place = Place::take()?;
    let (server, cwd, name) = own(data, spec, card)?;
    let me = spec.id.as_str();
    let mut entry =
        about(data, me, &server, &cwd, tool).map_err(|e| stopped(&server, e, "gone"))?;
    if entry.is_null() {
        // Its list may have changed since, or never came: what stops it says why.
        request(
            data,
            me,
            &server,
            &cwd,
            "tools/list",
            json!({}),
            READ,
            &|| true,
        )
        .map_err(|e| stopped(&server, e, "refused"))?;
        entry = about(data, me, &server, &cwd, tool).map_err(|e| stopped(&server, e, "gone"))?;
    }
    if entry.is_null() || !takes(&entry, "app") {
        return Err((
            "refused",
            format!("{name} has no tool for its page by that name."),
        ));
    }
    if entry["annotations"]["readOnlyHint"] != true {
        let server = (name.as_str(), key(&server));
        if !asks::granted(&spec.id, (server.0, &server.1), tool) {
            if !may_ask {
                return Err(("press", "The user has to press something first.".into()));
            }
            asks::ask(data, spec, card, (server.0, &server.1), tool, &args)?;
        }
    }
    let params = json!({"name": tool, "arguments": args});
    let r = request(data, me, &server, &cwd, "tools/call", params, CALL, &|| {
        true
    })
    .map_err(|e| stopped(&server, e, "refused"))?;
    fits(r)
}

/// A page's read of one of its server's resources.
fn resource(data: &Path, spec: &Spec, card: &str, uri: &str) -> Result<Value, Stop> {
    if uri.len() > 2048 {
        return Err(("refused", "That address is too long.".into()));
    }
    let _place = Place::take()?;
    let (server, cwd, _) = own(data, spec, card)?;
    let params = json!({"uri": uri});
    let r = request(
        data,
        &spec.id,
        &server,
        &cwd,
        "resources/read",
        params,
        READ,
        &|| true,
    )
    .map_err(|e| stopped(&server, e, "refused"))?;
    fits(r)
}

fn fits(result: Value) -> Result<Value, Stop> {
    match result.to_string().len() > MOST_RESULT {
        true => Err(("refused", "Its result is too big to show.".into())),
        false => Ok(json!({"result": result})),
    }
}
