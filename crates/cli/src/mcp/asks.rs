//! What a server asks the user in the middle of a call (elicitation): a card in the chat, and its
//! answer back to the server.

use super::{CALL, Conn, PAGES, ask, str};
use crate::cards::{self, Ask, Heard};
use crate::owner;
use brigadier_core::{self as core, draw, elicitation};
use serde_json::{Map, Value, json};
use std::path::Path;
use std::sync::Arc;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::thread;
use std::time::Duration;

/// How often a call looks for an answer, and whether its caller is still there.
pub(super) const TICK: Duration = Duration::from_millis(200);

/// What Brigadier can ask the user for a server.
pub(super) fn offers() -> Value {
    json!({"form": {}, "url": {}})
}

/// The questions one call has up, each by the server's id for it.
pub(super) struct Asks<'a> {
    data: &'a Path,
    me: &'a str,
    server: &'a str,
    here: &'a dyn Fn() -> bool,
    /// A card stays up as long as its mark is held.
    up: Vec<(Value, Arc<()>)>,
    tell: Sender<(Value, Value)>,
    heard: Receiver<(Value, Value)>,
}

impl<'a> Asks<'a> {
    pub fn new(
        data: &'a Path,
        me: &'a str,
        server: &'a str,
        here: &'a dyn Fn() -> bool,
    ) -> Asks<'a> {
        let (tell, heard) = channel();
        Asks {
            data,
            me,
            server,
            here,
            up: vec![],
            tell,
            heard,
        }
    }

    /// Puts question `id` up.
    pub fn ask(&mut self, id: &Value, params: &Value) {
        let mark = Arc::new(());
        let still = Arc::downgrade(&mark);
        self.up.push((id.clone(), mark));
        let (data, me, server) = (self.data.to_path_buf(), self.me.into(), self.server.into());
        let (id, params, tell) = (id.clone(), params.clone(), self.tell.clone());
        thread::spawn(move || {
            let (me, server): (String, String) = (me, server);
            let here = || still.strong_count() > 0;
            let said = answer(&data, &me, &server, &params, &here);
            let _ = tell.send((id, said.unwrap_or_else(|no| json!({"action": no}))));
        });
    }

    pub fn waits(&self) -> bool {
        !self.up.is_empty()
    }

    /// The server wants no answer to `id` any more: its card goes.
    pub fn drop(&mut self, id: &Value) {
        self.up.retain(|(up, _)| up != id);
    }

    /// The next answer to send; once the caller is gone, each question's cancel.
    pub fn next(&mut self) -> Option<(Value, Value)> {
        if self.waits() && !(self.here)() {
            return self
                .up
                .pop()
                .map(|(id, _)| (id, json!({"action": "cancel"})));
        }
        loop {
            let (id, said) = self.heard.try_recv().ok()?;
            if let Some(at) = self.up.iter().position(|(up, _)| *up == id) {
                self.up.remove(at);
                return Some((id, said));
            }
        }
    }

    /// The answers to all that `requests`, a stateless server's `inputRequests`, ask.
    pub fn all(&mut self, requests: &Value) -> Result<Value, String> {
        let requests = requests.as_object().into_iter().flatten();
        for (key, r) in requests.clone() {
            if r["method"] != "elicitation/create" {
                let what = str(&r["method"]);
                return Err(format!("it asks for {what}, which Brigadier doesn't serve"));
            }
            self.ask(&key.as_str().into(), &r["params"]);
        }
        let mut all = Map::new();
        while self.waits() {
            match self.next() {
                Some((key, said)) => drop(all.insert(str(&key).into(), said)),
                None => thread::sleep(TICK),
            }
        }
        Ok(all.into())
    }
}

/// `ask`, with what a stateless server asks the user first: it ends its request with that, and
/// takes the answers on another.
pub(super) fn settled(
    conn: &mut Conn,
    method: &str,
    params: Value,
    wait: Duration,
    asks: &mut Asks,
) -> Result<Result<Value, String>, String> {
    let mut now = params.clone();
    for _ in 0..PAGES {
        let r = ask(conn, method, now, wait, Some(asks))?;
        let Some(more) = (r.as_ref().ok()).filter(|r| r["resultType"] == "input_required") else {
            return Ok(r);
        };
        now = params.clone();
        if more["inputRequests"].is_object() {
            match asks.all(&more["inputRequests"]) {
                Ok(answers) => now["inputResponses"] = answers,
                Err(e) => return Ok(Err(e)),
            }
        }
        if !more["requestState"].is_null() {
            now["requestState"] = more["requestState"].clone();
        }
    }
    Ok(Err("it keeps asking without going on".into()))
}

/// The user's answer to what `server` asks, or why there's none: "decline", their no or a question
/// no card can ask, or "cancel", nobody's.
fn answer(
    data: &Path,
    me: &str,
    server: &str,
    p: &Value,
    here: &dyn Fn() -> bool,
) -> Result<Value, &'static str> {
    let message = str(&p["message"]).trim();
    let schema = &p["requestedSchema"];
    // Only a question that shows its page may open one.
    let url = p["url"].as_str().filter(|_| p["mode"] == "url");
    let sure = |text: String, yes: &str, no: &str| {
        let options = [yes, no].map(|label| json!({"label": label, "description": ""}));
        json!([{"text": text, "options": options, "recommended": null, "multiSelect": false}])
    };
    // A page to open or a plain yes has no fields.
    let (items, fields) = match p["mode"].as_str().unwrap_or("form") {
        "url" => {
            let web = |u: &&str| u.starts_with("https://") || u.starts_with("http://");
            let url = url.filter(web).ok_or("decline")?;
            let text = format!("{message}\n{url}");
            (sure(text, "Open it", "Don't open it"), None)
        }
        "form" if (schema["properties"].as_object()).is_none_or(Map::is_empty) => {
            (sure(message.into(), "Yes", "No"), None)
        }
        "form" => {
            let (mut items, fields) = elicitation::parse(schema, message).ok_or("decline")?;
            // What it's all for, over the first field's own words.
            if items[0]["text"] != message && !message.is_empty() {
                items[0]["text"] = format!("{message}\n{}", str(&items[0]["text"])).into();
            }
            (items.into(), Some(fields))
        }
        _ => return Err("decline"),
    };
    let named = draw::line(server, 120);
    let question = draw::line(message, 300);
    let lost = format!(
        "The user answered {named}'s question (\u{201c}{question}\u{201d}), but the call that asked had ended. Make that call again if you still need it: it asks them once more."
    );
    let yes = items[0]["options"][0]["label"].clone();
    let ask = Ask {
        event: "question",
        key: brigadier_frames::system::uuid(),
        about: Value::Null,
        question: &question,
        request: json!({"title": named, "items": items}),
        then: "make that call again then.",
        within: Some(CALL),
        keep: Box::new(move |_, _| lost.clone()),
    };
    // Its host may be down: an app card's page outlives the turn that brought it.
    let up = core::load(data, me).and_then(|spec| owner::ensure(data, &spec));
    up.map_err(|_| "cancel")?;
    let Ok(Heard::Said(said)) = cards::ask::<()>(data, me, ask, &|| None, here) else {
        return Err("cancel");
    };
    let control = &said.control;
    // Overnight answers for a user who's away: nobody said yes.
    if !said.allow || control["by"] == "overnight" {
        return Err("decline");
    }
    let given = |i: usize| match control["reply"].as_str() {
        Some(reply) => (i == 0).then_some(reply),
        None => control["answers"][i].as_str(),
    };
    let Some(fields) = fields else {
        let word = given(0).unwrap_or("").trim();
        if yes != word && !word.eq_ignore_ascii_case("yes") {
            return Err("decline");
        }
        return match url {
            Some(url) if !crate::open(url).is_ok_and(|s| s.success()) => Err("cancel"),
            Some(_) => Ok(json!({"action": "accept"})),
            None => Ok(json!({"action": "accept", "content": {}})),
        };
    };
    let mut out = elicitation::content(&json!({"fields": fields}), control);
    // A field left out takes its default; one the server can't do without is a no.
    for f in &fields {
        let id = str(&f["id"]);
        let wrote = |key: &str| !out["content"][key].is_null();
        if wrote(id) || wrote(str(&f["other"])) {
            continue;
        }
        let needed = (schema["required"].as_array()).is_some_and(|r| r.iter().any(|k| k == id));
        match &schema["properties"][id]["default"] {
            Value::Null if needed => return Err("decline"),
            Value::Null => {}
            default => out["content"][id] = default.clone(),
        }
    }
    Ok(out)
}
