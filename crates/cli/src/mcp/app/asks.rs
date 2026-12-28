//! A page's call the user is asked about first: one card with the tool, its server and what it's
//! sent, up till they answer. "Allow for this chat" holds for that tool of that server, in memory.

use super::Stop;
use crate::owner;
use brigadier_core::{Spec, adapters, draw};
use brigadier_frames::system;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io;
use std::path::Path;
use std::sync::mpsc::{Sender, channel};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::Duration;

/// A page still waits this long on its card; then the card goes.
const WAIT: Duration = Duration::from_secs(10 * 60);

/// The session, the server and its key, and the tool a yes for the chat covers.
type Grant = (String, String, String, String);

struct Card {
    /// The app card whose page asks: one question of its at a time.
    page: (String, String),
    grant: Grant,
    waiter: Sender<bool>,
}

#[derive(Default)]
struct Asks {
    cards: HashMap<String, Card>,
    granted: HashSet<Grant>,
}

static ASKS: LazyLock<Mutex<Asks>> = LazyLock::new(Mutex::default);

fn lock() -> MutexGuard<'static, Asks> {
    ASKS.lock().unwrap_or_else(|e| e.into_inner())
}

/// Whether card `id` is this daemon's.
pub(crate) fn live(id: &str) -> bool {
    lock().cards.contains_key(id)
}

fn note(data: &Path, session: &str, item: Value) -> io::Result<Value> {
    let data_of = json!({"event": "app", "item": item});
    owner::call(data, session, json!({"op": "note", "data": data_of}))
}

fn grant_of(session: &str, server: (&str, &str), tool: &str) -> Grant {
    [session, server.0, server.1, tool].map(String::from).into()
}

/// Whether the user allowed `tool` of `server` (its name and key) for the chat.
pub(super) fn granted(session: &str, server: (&str, &str), tool: &str) -> bool {
    lock().granted.contains(&grant_of(session, server, tool))
}

/// Waits for the user's yes to `tool` of `server` (its name and key) with `args`.
pub(super) fn ask(
    data: &Path,
    spec: &Spec,
    card: &str,
    server: (&str, &str),
    tool: &str,
    args: &Value,
) -> Result<(), Stop> {
    let me = spec.id.as_str();
    let grant = grant_of(me, server, tool);
    let page = (me.to_string(), card.to_string());
    let id = format!("app-{}", &system::uuid()[..8]);
    let (waiter, said) = channel();
    {
        let mut asks = lock();
        if asks.cards.values().any(|c| c.page == page) {
            return Err((
                "refused",
                "The user is being asked about another call.".into(),
            ));
        }
        let new = Card {
            page,
            grant,
            waiter,
        };
        asks.cards.insert(id.clone(), new);
    }
    let name = draw::line(tool, 120);
    let input = serde_json::to_string_pretty(args).unwrap_or_default();
    let request = json!({"id": id, "action": "app", "outlives": true,
        "reason": format!("Let this page from {} run {name}?", draw::line(server.0, 120)),
        "input": (input != "{}").then_some(input),
        "grant": {"scope": "tool", "pattern": name}});
    let item = json!({"kind": "approval", "id": id, "request": request});
    // Its host may be down: the page outlives the turn that brought it.
    let raised = owner::ensure(data, spec).and_then(|()| note(data, me, item));
    let raised = raised
        .map_err(|e| e.to_string())
        .and_then(|r| match r["ok"] == true {
            true => Ok(()),
            false => Err(r["error"].as_str().unwrap_or("Try again.").to_string()),
        });
    if let Err(e) = raised {
        lock().cards.remove(&id);
        return Err(("refused", format!("The user couldn't be asked: {e}")));
    }
    let answer = said.recv_timeout(WAIT);
    // Unanswered: it goes, unless the answer came in just now.
    if answer.is_err() && lock().cards.remove(&id).is_some() {
        let _ = note(
            data,
            me,
            json!({"kind": "resolved", "id": id, "decision": null}),
        );
        return Err(("refused", "The user didn't answer.".into()));
    }
    match answer.or_else(|_| said.recv()) {
        Ok(true) => Ok(()),
        _ => Err(("denied", "The user said no.".into())),
    }
}

/// The user's answer on card `request` of session `id`.
pub(crate) fn answered(data: &Path, id: &str, request: &str, control: &Value) -> io::Result<Value> {
    let (allow, keep) = match control["decision"].as_str() {
        Some("allow") => (true, false),
        Some("allowSession") => (true, true),
        Some("deny") => (false, false),
        _ => return Ok(crate::control::refused("invalid", "decision".into())),
    };
    // Taken once: a second answer finds none.
    let card = {
        let mut asks = lock();
        match asks.cards.get(request).is_some_and(|c| c.page.0 == id) {
            true => asks.cards.remove(request),
            false => None,
        }
    };
    let Some(card) = card else {
        return Ok(crate::control::refused("not_pending", Value::Null));
    };
    let decision = if allow { "approved" } else { "denied" };
    let item =
        json!({"kind": "resolved", "id": request, "decision": decision, "by": control["by"]});
    if let Err(e) = note(data, id, item) {
        // Nothing ran: it's asked again as it was.
        lock().cards.insert(request.into(), card);
        return Err(e);
    }
    // What they wrote with their no is for the agent; the page gets the no alone.
    if !allow
        && control["reason"]
            .as_str()
            .is_some_and(|r| !r.trim().is_empty())
    {
        let text = format!(
            "[decision] On the page's own call of {}: {}",
            card.grant.3,
            adapters::denied(control)
        );
        crate::control::tell(data, id, &format!("{request}.{id}"), &text, true);
    }
    if keep {
        lock().granted.insert(card.grant);
    }
    let _ = card.waiter.send(allow);
    Ok(json!({"ok": true}))
}
