//! The browser's cards waiting on the user [D518]: one for a call on its page, up past the turn that
//! raised it till the user answers, its page moves on or closes, or its session goes. A no holds
//! for that call on that page: asked again, it's refused at once, with no card.

use super::asks::{born, site_key};
use super::{HUB, held, lock, who};
use crate::agent::refuse;
use crate::browser::vault;
use crate::cards::{Answer, Ask, Heard, withdraw};
use brigadier_core as core;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex};

/// A call: its agent, its tab and the call itself.
pub(super) type Key = (String, String, String);

/// A card for the user: the call it lets through, and on what.
pub(super) struct Card<'a> {
    pub(super) key: Option<Key>,
    /// The site a yes for the session covers, when the kind of ask is one it may.
    pub(super) site: Option<String>,
    pub(super) approved: Value,
    pub(super) question: &'a str,
    pub(super) tab: &'a str,
    /// What a yes asks of a call that stopped waiting.
    pub(super) then: &'a str,
    /// What the call hears when its page moved on or closed meanwhile.
    pub(super) moved: &'a str,
}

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
fn no(a: &Answer, question: &str) -> String {
    let who = a.who();
    let said = match a.reason() {
        "" => String::new(),
        r => format!(" They said: {r}"),
    };
    format!(
        "{who} said no: {question}{said} Nothing was done. Don't do it, or anything else that does the same."
    )
}

/// Puts `card` up in `me`'s thread, `request` what it asks, and waits a while for the user's yes;
/// else what the agent hears. A no to this call on this page is told again at once [D518].
pub(super) fn put_up(
    data: &Path,
    me: &str,
    card: Card,
    request: Value,
    here: &dyn Fn() -> bool,
) -> Result<Answer, Value> {
    let Card {
        key,
        site,
        approved,
        question,
        tab,
        then,
        moved,
    } = card;
    let on = page(&approved);
    let said_no = |k: &Key| lock(&NOS).get(k).filter(|(p, _)| *p == on).cloned();
    if let Some((_, no)) = key.as_ref().and_then(said_no) {
        return Err(json!({"ok": true, "text": no}));
    }
    let call = key.as_ref().map_or(question, |k| k.2.as_str());
    let ask = Ask {
        // The app opens the secure form by this start of its card's id.
        event: match approved["secureForm"] == true {
            true => "browser-secret",
            false => "browser",
        },
        key: json!([me, tab, call, on]).to_string(),
        about: json!({"tab": tab, "page": on}),
        question,
        request,
        then,
        within: None,
        keep: {
            let (data, me, tab) = (data.to_path_buf(), me.to_string(), tab.to_string());
            let question = question.to_string();
            Box::new(move |a, _| {
                kept(&data, &me, &question, (&key, site.as_deref()), &approved, a);
                heard(&question, &tab, site.as_deref(), &approved, a)
            })
        },
    };
    match crate::cards::ask(data, me, ask, &|| None::<()>, here).map_err(|e| refuse(&e))? {
        Heard::Said(a) if a.allow => Ok(a),
        Heard::Said(a) => Err(json!({"ok": true, "text": no(&a, question)})),
        Heard::Waiting(text) => Err(text),
        Heard::Over(()) | Heard::Gone => Err(refuse(moved)),
    }
}

/// Keeps the user's answer: a yes for the call `key` on its page, for its site in this session when
/// they allowed that, or their no to it there.
fn kept(
    data: &Path,
    me: &str,
    question: &str,
    (key, site): (&Option<Key>, Option<&str>),
    approved: &Value,
    a: &Answer,
) {
    let cred = approved["credId"].as_str();
    let label = approved["label"].as_str().or(cred).unwrap_or("");
    if !a.allow {
        if let Some(key) = key {
            lock(&NOS).insert(key.clone(), (page(approved), no(a, question)));
        }
        if let Some(cred) = cred {
            let site = approved["site"].as_str().unwrap_or("");
            vault::record_activity(data, &who(data, me), cred, label, site, "denied");
        }
        return;
    }
    if let Some(key) = key {
        lock(&HUB.grants).insert(key.clone(), approved.clone());
    }
    match (site.filter(|_| a.always), cred) {
        (Some(s), Some(cred)) => drop(vault::add_site_grant(data, cred, label, s)),
        (Some(s), None) => drop(lock(&HUB.grants).insert(site_key(me, s), born(data, me))),
        _ => {}
    }
}

/// What the agent hears of the answer once its call stopped waiting.
fn heard(question: &str, tab: &str, site: Option<&str>, approved: &Value, a: &Answer) -> String {
    let who = a.who();
    match a.reason() {
        _ if !a.allow => no(a, question),
        "" if approved["secureForm"] == true => {
            "The user dismissed the secure form without saving a secret.".into()
        }
        cred if approved["secureForm"] == true => format!(
            "The user saved the secret privately as `{cred}`. Fill it on the page with `brigadier browser fill --credential {cred}`."
        ),
        // A lookup in the user's browser, or a profile of theirs (user_data.rs).
        _ if tab.is_empty() => format!(
            "{who} said yes: {question} Make the same browser call again now; the yes holds for this session."
        ),
        _ => format!(
            "{who} said yes: {question} Make the same browser call on {tab} again now; the yes holds on that page, for {}.",
            site.filter(|_| a.always).map_or("that call only".into(), |s| format!(
                "that call and the rest of this job on {s}, but paying, cards, passwords, codes and sign-in"
            ))
        ),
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
    withdraw("browser", &|_, c| c["tab"] == tab && c["page"] != on);
}

/// `tab` closed, or stopped at a sign-in: its cards and noes go.
pub(super) fn closed(tab: &str) {
    withdraw("browser", &|_, c| c["tab"] == tab);
    lock(&READ).remove(tab);
    lock(&NOS).retain(|(_, t, _), _| t != tab);
}

/// Session `me` was deleted or rewound: its noes go.
pub(super) fn gone(me: &str) {
    lock(&NOS).retain(|(s, _, _), _| s != me);
}
