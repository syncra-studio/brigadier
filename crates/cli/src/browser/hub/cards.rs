//! The browser's cards waiting on the user [D518]: one for a call on its page, up past the turn that
//! raised it till the user answers, its page moves on or closes, or its session goes. A no holds
//! for that call on that page: asked again, it's refused at once, with no card.

use super::asks::{born, site_key};
use super::{HUB, held, lock, who};
use crate::agent::refuse;
use crate::browser::vault;
use brigadier_core as core;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

/// A call: its agent, its tab and the call itself.
pub(super) type Key = (String, String, String);

/// A card waiting on the user: its session, the call it lets through, and who waits for it.
pub(super) struct Card {
    pub(super) data: PathBuf,
    pub(super) session: String,
    pub(super) key: Option<Key>,
    /// The site a yes for the session covers, when the kind of ask is one it may.
    pub(super) site: Option<String>,
    pub(super) approved: Value,
    pub(super) question: String,
    pub(super) tab: String,
    pub(super) waiter: Option<Sender<(bool, String, &'static str)>>,
}

static CARDS: LazyLock<Mutex<HashMap<String, Card>>> = LazyLock::new(Mutex::default);
/// The calls the user said no to, with the page each was on and what its agent hears again.
static NOS: LazyLock<Mutex<HashMap<Key, (Value, String)>>> = LazyLock::new(Mutex::default);
/// The page each tab's agent was last shown there.
static READ: LazyLock<Mutex<HashMap<String, Value>>> = LazyLock::new(Mutex::default);

/// The page a call is on, by its address and load: a card's and a no's hold there only.
pub(super) fn page(v: &Value) -> Value {
    json!([v["url"], v["generation"]])
}

/// The site of the page in `tab`, and that page, for what is saved for no site. A card needs a
/// secure page.
pub(super) fn page_site(
    data: &Path,
    me: &str,
    tab: &str,
    kind: &str,
    here: &dyn Fn() -> bool,
) -> Result<(String, Value), Value> {
    let read = json!({"op": "wait", "tab": tab, "ms": 0});
    let on = held(&super::owner(data, me), me, &who(data, me), &read, here);
    let url = on["page"]["url"].as_str().unwrap_or("");
    let site = vault::site_of(url);
    if site.is_empty() {
        let why = on["message"].as_str();
        return Err(refuse(why.unwrap_or(
            "The tab shows no web page to fill now. Read it again.",
        )));
    }
    if kind == "card" && !url.starts_with("https://") && !core::agent::local_address(url) {
        return Err(refuse(
            "This page isn't secure (https), so Brigadier fills no card in it.",
        ));
    }
    Ok((site, on["page"].clone()))
}

/// What the agent hears of the user's no.
pub(super) fn no(who: &str, question: &str, reason: &str) -> String {
    let said = match reason.trim() {
        "" => String::new(),
        r => format!(" They said: {r}"),
    };
    format!(
        "{who} said no: {question}{said} Nothing was done. Don't do it, or anything else that does the same."
    )
}

/// What the call `key` on page `on` hears at once instead of a card: the no it was told there, or
/// that its card is still up.
pub(super) fn before(key: &Option<Key>, on: &Value) -> Option<Value> {
    let key = key.as_ref()?;
    if let Some((_, no)) = lock(&NOS).get(key).filter(|(p, _)| p == on) {
        return Some(json!({"ok": true, "text": no}));
    }
    let cards = lock(&CARDS);
    let up = (cards.values()).find(|c| c.key.as_ref() == Some(key) && page(&c.approved) == *on)?;
    Some(crate::cards::still(&up.question))
}

/// What a call that put a card up heard of it.
pub(super) enum Heard {
    /// With what came along: a secure form's saved credential.
    Yes(String),
    /// Why, and who said it.
    No(String, &'static str),
    /// Its page moved on or closed meanwhile: the card went with it.
    Gone,
    /// It's still up: its answer still counts, and comes as a message.
    Waiting,
}

/// Puts `card` up as `id`, `request` what it asks, and waits a while for its answer.
pub(super) fn put_up(
    id: &str,
    mut card: Card,
    request: Value,
    here: &dyn Fn() -> bool,
) -> std::io::Result<Heard> {
    let (to, answer) = mpsc::channel();
    card.waiter = Some(to);
    let (data, session) = (card.data.clone(), card.session.clone());
    lock(&CARDS).insert(id.into(), card);
    if let Err(e) = crate::cards::raise(&data, &session, id, request) {
        lock(&CARDS).remove(id);
        return Err(e);
    }
    let until = Instant::now() + crate::cards::WAIT;
    while here() && Instant::now() < until {
        match answer.recv_timeout(Duration::from_millis(500)) {
            Ok((true, said, _)) => return Ok(Heard::Yes(said)),
            Ok((false, why, who)) => return Ok(Heard::No(why, who)),
            Err(RecvTimeoutError::Disconnected) => return Ok(Heard::Gone),
            Err(RecvTimeoutError::Timeout) => {}
        }
    }
    if let Some(card) = lock(&CARDS).get_mut(id) {
        card.waiter = None;
    }
    Ok(Heard::Waiting)
}

/// Whether card `id` is this daemon's.
pub(crate) fn ours(id: &str) -> bool {
    lock(&CARDS).contains_key(id)
}

/// Withdraws the cards `gone` says let nothing through any more: what waits on one hears so.
fn withdraw(gone: &dyn Fn(&Card) -> bool) {
    let cards: Vec<(String, Card)> = {
        let mut cards = lock(&CARDS);
        let ids: Vec<String> = (cards.iter())
            .filter(|(_, c)| gone(c))
            .map(|(id, _)| id.clone())
            .collect();
        ids.into_iter()
            .filter_map(|id| cards.remove(&id).map(|c| (id, c)))
            .collect()
    };
    for (id, c) in cards {
        let _ = crate::cards::settle(&c.data, &c.session, &id, json!({"decision": null}));
    }
}

/// The page the last read of `tab` found, null with none since it closed or stopped at a sign-in.
pub(super) fn last_read(tab: &str) -> Value {
    lock(&READ).get(tab).cloned().unwrap_or_default()
}

/// A read of `tab` found page `now`: a card for a page it left goes.
pub(super) fn moved(tab: &str, now: &Value) {
    let read = json!({"url": now["url"], "generation": now["generation"]});
    lock(&READ).insert(tab.into(), read);
    let on = page(now);
    withdraw(&|c| c.tab == tab && page(&c.approved) != on);
}

/// `tab` closed, or stopped at a sign-in: its cards and noes go.
pub(super) fn closed(tab: &str) {
    withdraw(&|c| c.tab == tab);
    lock(&READ).remove(tab);
    lock(&NOS).retain(|(_, t, _), _| t != tab);
}

/// Session `me` was deleted: its cards and noes go.
pub(super) fn gone(me: &str) {
    withdraw(&|c| c.session == me);
    lock(&NOS).retain(|(s, _, _), _| s != me);
}

/// The answer on browser card `request` of session `id`, the user's or a worker's parent's: its
/// card settles, and the call that asked goes on, or hears it as a message if it stopped waiting.
pub(crate) fn answered(
    data: &Path,
    id: &str,
    request: &str,
    control: &Value,
) -> std::io::Result<Value> {
    let allow = matches!(control["decision"].as_str(), Some("allow" | "allowSession"));
    // Whose answer it is: the user's, their lead's, or theirs the lead passed on [D69].
    let who = match control["by"].as_str() {
        Some("parent") => "Your lead",
        Some("relayed") => "The user, through your lead,",
        _ => "The user",
    };
    let reason = control["reason"].as_str().unwrap_or("");
    // Another session's isn't this one's to answer. One a daemon before this one left has no call:
    // nothing is allowed, and while it's open, the agent hears so.
    let mine = lock(&CARDS).get(request).map(|c| c.session == id);
    if mine == Some(false) {
        return Ok(crate::control::refused("not_pending", Value::Null));
    }
    let open = |f: core::Folded| {
        f.fold.kept.contains_key(request)
            || (f.fold.turn.as_ref()).is_some_and(|t| t.asks.contains_key(request))
    };
    let lost =
        mine.is_none() && allow && core::fold(&core::session_dir(data, id), true).is_ok_and(open);
    let decision = mine.map(|_| if allow { "approved" } else { "denied" });
    let how = json!({"decision": decision, "by": control["by"]});
    crate::cards::settle(data, id, request, how)?;
    let Some(card) = lock(&CARDS).remove(request) else {
        if lost {
            let text = "[decision] The user said yes on a browser card, but Brigadier restarted after you asked, so the yes was lost and nothing was done. Make that browser call again if you still need it: it asks them once more.";
            crate::control::tell(data, id, &format!("{request}.lost"), text, false);
        }
        return Ok(json!({"ok": true}));
    };
    if allow && let Some(key) = card.key.clone() {
        lock(&HUB.grants).insert(key, card.approved.clone());
    }
    // A no holds for this call on this page: asked again, it's told at once [D518].
    if let Some(key) = card.key.clone().filter(|_| !allow) {
        let said = no(who, &card.question, reason);
        lock(&NOS).insert(key, (page(&card.approved), said));
    }
    let site = (card.site.as_deref()).filter(|_| control["decision"] == "allowSession");
    if let Some(s) = site {
        if let Some(cred_id) = card.approved["credId"].as_str() {
            let label = card.approved["label"].as_str().unwrap_or(cred_id);
            let _ = vault::add_site_grant(data, cred_id, label, s);
        } else {
            lock(&HUB.grants).insert(site_key(id, s), born(data, id));
        }
    }
    if let Some(waiter) = &card.waiter
        && waiter.send((allow, reason.to_string(), who)).is_ok()
    {
        return Ok(json!({"ok": true}));
    }
    let text = match allow {
        true if card.approved["secureForm"] == true => {
            let cred_id = reason.trim();
            if cred_id.is_empty() {
                "[decision] The user dismissed the secure form without saving a secret.".to_owned()
            } else {
                format!(
                    "[decision] The user saved the secret privately as `{cred_id}`. Fill it on the page with `brigadier browser fill --credential {cred_id}`."
                )
            }
        }
        // A lookup in the user's browser, or a profile of theirs (user_data.rs).
        true if card.tab.is_empty() => format!(
            "[decision] {who} said yes: {} Make the same browser call again now; the yes holds for this session.",
            card.question
        ),
        true => format!(
            "[decision] {who} said yes: {} Make the same browser call on {} again now; the yes holds on that page, for {}.",
            card.question,
            card.tab,
            site.map_or("that call only".into(), |s| format!(
                "that call and the rest of this job on {s}, but paying, cards, passwords, codes and sign-in"
            ))
        ),
        false => format!("[decision] {}", no(who, &card.question, reason)),
    };
    // Into the turn that runs, else one of its own [D518].
    crate::control::tell(data, id, &format!("{request}.decision"), &text, true);
    Ok(json!({"ok": true}))
}
