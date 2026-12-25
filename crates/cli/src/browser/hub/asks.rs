//! What an agent's browser call asks of the page, and the user's yes first where it needs one, on
//! one "Go ahead in the browser?" card [D503, D518, D533]: Ask asks before every click and typing,
//! a script and leaving a tab the user gave; Ask and Auto before an action that pays, sends,
//! deletes, signs in or fills a card, a code or beside a password [D70, D71]. The app lets sign-ins,
//! passwords and codes through at Auto and Full, and everything else at Full but paying and cards,
//! which always ask. On a page of the agent's own preview nothing asks. Password fields take typing
//! only at Auto and Full, and never show their value (the page's script).

use super::cards::{self, CARDS, Card, Key};
use super::keys::{key_of, keys, shown_script, web_address};
use super::{HUB, Words, lock, tab_of};
use crate::agent::refuse;
use crate::owner;
use brigadier_core as core;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

/// What a yes for the session lets through on its site.
const COVERED: [&str; 4] = ["script", "action", "delete", "send"];

/// The op an agent's words ask of the app; words that say too little or too much are refused.
pub(super) fn op(w: &Words, me: &str, owner: &str, level: &str) -> Result<Value, Value> {
    let one = |what: &str| match w.rest.as_slice() {
        [it] => Ok(it.to_string()),
        _ => Err(refuse(&format!(
            "`brigadier browser {}` takes {what}.",
            w.action
        ))),
    };
    let none = || match w.rest.as_slice() {
        [] => Ok(()),
        _ => Err(refuse(&format!(
            "`brigadier browser {}` takes no words.",
            w.action
        ))),
    };
    let tab = || tab_of(w, me);
    let declared = match w.values.get("--asks").copied() {
        None => Value::Null,
        Some("pay") => "pay".into(),
        Some("send") => "send".into(),
        Some("sign-in") => "signIn".into(),
        Some(_) => return Err(refuse("--asks takes pay, send or sign-in.")),
    };
    // Full runs every action; Ask and Auto ask before a sensitive one, Ask before any, a script
    // and leaving [D70, D71].
    let (asks, always) = (level != "full", level == "ask");
    Ok(match w.action {
        // In the agent's own tab, which the app takes to the page; a second only with --new, or for
        // `$BROWSER`'s local page (agent.ts).
        "open" => {
            let new = w.flags.contains("--new") || w.flags.contains("--dev-url");
            let tab = tab().ok().filter(|_| !new);
            // A tab named with --tab is that one, or the call fails on it; never another.
            let named = w.values.contains_key("--tab");
            json!({"op": "open", "url": web_address(&one("a web address")?)?, "tab": tab, "new": new, "named": named})
        }
        "navigate" => match (w.rest.as_slice(), w.values.get("--go").copied()) {
            ([url], None) => {
                json!({"op": "navigate", "tab": tab()?, "url": web_address(url)?, "asks": always})
            }
            ([], Some(go @ ("back" | "forward" | "reload"))) => {
                json!({"op": "go", "tab": tab()?, "action": go, "asks": always})
            }
            _ => {
                return Err(refuse(
                    "`brigadier browser navigate` takes a web address, or --go back|forward|reload.",
                ));
            }
        },
        "snapshot" => none().and_then(|()| Ok(json!({"op": "read", "tab": tab()?})))?,
        "click" => {
            // OK to the page's confirm box asks as a delete would, unless the agent said what it is [D781].
            let confirm = w.flags.contains("--confirm");
            let declared = match (&declared, confirm) {
                (Value::Null, true) => "delete".into(),
                _ => declared,
            };
            json!({"op": "click", "tab": tab()?, "target": one("a ref, as a snapshot gave it")?, "declared": declared, "asks": asks, "always": always, "confirm": confirm})
        }
        "type" => match w.rest.as_slice() {
            [target, text] => json!({"op": "type", "tab": tab()?, "target": target, "text": text,
                "submit": w.flags.contains("--submit"), "declared": declared, "asks": asks, "always": always}),
            _ => {
                return Err(refuse(
                    "`brigadier browser type` takes a ref and the text, in quotes.",
                ));
            }
        },
        "press" => {
            let (key, modifiers) =
                key_of(&one("a key, such as Escape, Tab, ArrowDown or Meta+K")?)?;
            json!({"op": "press", "tab": tab()?, "key": key, "modifiers": modifiers,
                "target": w.values.get("--ref"), "declared": declared, "asks": asks, "always": always})
        }
        "hover" => {
            json!({"op": "hover", "tab": tab()?, "target": one("a ref, as a snapshot gave it")?})
        }
        "scroll" => match w.rest.as_slice() {
            [way @ ("down" | "up")] => json!({"op": "scroll", "tab": tab()?, "way": way}),
            [target] => json!({"op": "scroll", "tab": tab()?, "target": target}),
            _ => {
                return Err(refuse(
                    "`brigadier browser scroll` takes down, up or a ref.",
                ));
            }
        },
        "wait" => {
            none()?;
            let ms = match w.values.get("--ms").map(|s| s.parse::<u64>()) {
                None => Value::Null,
                Some(Ok(n)) if n <= 20_000 => n.into(),
                Some(_) => return Err(refuse("--ms takes milliseconds, 20000 at most.")),
            };
            match (w.values.get("--text"), w.values.get("--gone")) {
                (Some(_), Some(_)) => {
                    return Err(refuse(
                        "`brigadier browser wait` takes --text or --gone, not both.",
                    ));
                }
                (text, gone) => {
                    json!({"op": "wait", "tab": tab()?, "text": text, "gone": gone, "ms": ms})
                }
            }
        }
        "tabs" => none().map(|()| json!({"op": "tabs"}))?,
        "resize" => {
            let mut op = size_of(&w.rest)?;
            op["op"] = "resize".into();
            op["tab"] = tab()?.into();
            op
        }
        // Hands the agent's tab to the user for what only they do; their Done hands it back [D781].
        "ask" => {
            let what: String = one("what the user should do there, in quotes")?
                .chars()
                .take(300)
                .collect();
            json!({"op": "ask", "tab": tab()?, "what": what})
        }
        "screenshot" => {
            none()?;
            let full = w.flags.contains("--full");
            let target = w.values.get("--ref");
            if full && target.is_some() {
                return Err(refuse("Use --full or --ref, one at a time."));
            }
            json!({"op": "screenshot", "tab": tab()?, "full": full, "ref": target})
        }
        "eval" => {
            json!({"op": "eval", "tab": tab()?, "script": shown_script(&one("a script, in quotes")?)?, "asks": always})
        }
        "events" => {
            none()?;
            let since = match w.values.get("--since").map(|s| s.parse::<u64>()) {
                None => 0,
                Some(Ok(n)) => n,
                Some(Err(_)) => {
                    return Err(refuse("--since takes the number the last answer gave."));
                }
            };
            let kinds: Vec<&str> = w
                .values
                .get("--kinds")
                .map_or(vec![], |k| k.split(',').collect());
            if let Some(k) = kinds
                .iter()
                .find(|k| !["navigation", "network", "console", "error"].contains(k))
            {
                return Err(refuse(&format!(
                    "--kinds takes navigation, network, console and error, not {k:?}."
                )));
            }
            json!({"op": "events", "tab": tab()?, "since": since, "kinds": kinds})
        }
        "show" if me != owner => {
            return Err(refuse(
                "Only the thread brings a tab to the front, when the user asks to see it.",
            ));
        }
        "show" => none().and_then(|()| Ok(json!({"op": "show", "tab": tab()?})))?,
        "close" => {
            none().and_then(|()| Ok(json!({"op": "close", "tab": tab()?, "asks": always})))?
        }
        other => {
            return Err(refuse(&format!(
                "`brigadier browser {other}` isn't a browser command. `brigadier browser --help` lists them."
            )));
        }
    })
}

/// Brigadier's Device sizes (the app's dev.ts), by the names an agent may give each.
const DEVICES: [(&str, &[&str]); 9] = [
    ("iPhone SE", &["iphone-se", "phone-se"]),
    ("iPhone 16", &["iphone-16", "iphone", "phone"]),
    (
        "iPhone 16 Pro Max",
        &["iphone-16-pro-max", "iphone-pro-max"],
    ),
    ("Pixel 9", &["pixel-9", "pixel", "android"]),
    ("iPad Mini", &["ipad-mini", "ipad", "tablet"]),
    ("iPad Pro 12.9\"", &["ipad-pro", "ipad-pro-12.9"]),
    ("Laptop", &["laptop"]),
    ("Laptop, large", &["laptop-large"]),
    ("Desktop", &["desktop"]),
];

/// What `resize` lays the page out as: a device by name, a width and height, or the tab again.
fn size_of(rest: &[&str]) -> Result<Value, Value> {
    let px = |s: &str| (s.trim().parse::<u32>().ok()).filter(|n| (100..=4000).contains(n));
    if let [w, h] = rest
        && let (Some(w), Some(h)) = (px(w), px(h))
    {
        return Ok(json!({"width": w, "height": h}));
    }
    let said = rest.join(" ").to_lowercase().replace(['"', '\'', ','], "");
    let name = (said.split([' ', '-', '_']).filter(|p| !p.is_empty()))
        .collect::<Vec<_>>()
        .join("-");
    if matches!(name.as_str(), "reset" | "off" | "default") {
        return Ok(json!({"reset": true}));
    }
    if let Some((w, h)) = name.split_once(['x', '×'])
        && let (Some(w), Some(h)) = (px(w), px(h))
    {
        return Ok(json!({"width": w, "height": h}));
    }
    match DEVICES
        .iter()
        .find(|(_, names)| names.contains(&name.as_str()))
    {
        Some((device, _)) => Ok(json!({"device": device})),
        None => Err(refuse(
            "`brigadier browser resize` takes a device (iphone-se, iphone, iphone-pro-max, pixel, ipad, ipad-pro, laptop, laptop-large, desktop), a width and height from 100 to 4000 as WxH, or reset.",
        )),
    }
}

/// The call an op is, for a yes to hold for it alone: clicks, typing, scripts and leaving a page.
pub(super) fn fingerprint(op: &Value) -> Option<String> {
    let s = |k: &str| op[k].as_str().unwrap_or("").to_string();
    match op["op"].as_str()? {
        "click" => Some(format!("click\u{1f}{}\u{1f}{}", s("target"), op["confirm"])),
        "type" => Some(format!(
            "type\u{1f}{}\u{1f}{}\u{1f}{}",
            s("target"),
            op["submit"],
            s("text")
        )),
        "press" => Some(format!(
            "press\u{1f}{}\u{1f}{}\u{1f}{}",
            s("target"),
            s("key"),
            op["modifiers"]
        )),
        "eval" => Some(format!("eval\u{1f}{}", s("script"))),
        "navigate" | "go" | "close" => {
            Some(format!("{}\u{1f}{}{}", s("op"), s("url"), s("action")))
        }
        _ => None,
    }
}

/// A page's site as the user knows it: its host.
fn site(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let host = rest.split(['/', '?', '#']).next().unwrap_or(rest);
    let host = host.rsplit_once('@').map_or(host, |(_, host)| host);
    if host.is_empty() { url } else { host }
}

/// The grant a yes for the session leaves: session `me` on `site`, kept in HUB.grants beside the
/// one-call yeses as long as the hub runs, its value the session's birth so an id made again
/// inherits nothing.
pub(super) fn site_key(me: &str, site: &str) -> Key {
    (me.into(), String::new(), format!("site\u{1f}{site}"))
}

pub(super) fn born(data: &Path, me: &str) -> Value {
    brigadier_core::load(data, me).map_or(Value::Null, |s| s.created.into())
}

/// A card's question for the action that asks, as the user would say it. One that asks because of
/// a filled password says what it does, which may be no sign-in at all ("Show password").
fn question(op: &Value, sensitive: &str, what: &str, url: &str) -> String {
    let site = site(url);
    // `what` is the control as the page names it: its role, then its name in quotes.
    let raw_name = what.trim().split_once(' ').map_or("", |(_, n)| n.trim());
    let name = if raw_name.starts_with("\"\", ") {
        raw_name.trim_start_matches("\"\", ").trim()
    } else {
        raw_name
    };
    let named = !name.is_empty() && name != "\"\"";
    let (click, submit) = (
        op["op"] == "click",
        op["op"] == "type" && op["submit"] == true,
    );
    if op["op"] == "press" {
        let key = keys(op);
        return match sensitive {
            "credentials" => format!("Press {key} beside your password on {site}?"),
            "action" if named => format!("Press {key} in {name} on {site}?"),
            "action" => format!("Press {key} on {site}?"),
            _ => format!(
                "{} (pressing {key})",
                question(&json!({"op": "click"}), sensitive, what, url)
            ),
        };
    }
    match sensitive {
        "pay" => format!("Pay on {site}?"),
        "send" => format!("Send something in your name on {site}?"),
        "signIn" => format!("Sign in to {site}?"),
        "delete" => format!("Delete something on {site}?"),
        "credentials" if click && named => format!("Press {name} beside your password?"),
        "credentials" if click => "Press this button beside your password?".into(),
        "credentials" if submit && named => format!("Press Enter in {name} beside your password?"),
        "credentials" if submit => "Press Enter in this field beside your password?".into(),
        "credentials" => format!("Use your password on {site}?"),
        "card" => format!("Enter a payment card on {site}?"),
        "oneTimeCode" => format!("Enter a one-time code on {site}?"),
        "action" if click && named => format!("Click {name} on {site}?"),
        "action" if click => format!("Click this on {site}?"),
        "action" if named => format!("Type in {name} on {site}?"),
        "action" => format!("Type on {site}?"),
        "leave" if op["op"] == "close" => format!("Close your tab on {site}?"),
        "leave" if op["action"] == "reload" => format!("Reload your page on {site}?"),
        "leave" => format!("Leave your page on {site}?"),
        _ => format!("Run this script on {site}?"),
    }
}

/// What the agent would do, for its card: never a password, card or code it types.
fn details(op: &Value, sensitive: &str, what: &str, url: &str) -> String {
    let s = |k: &str| op[k].as_str().unwrap_or("").trim().to_string();
    let what = what.trim();
    let doing = match op["op"].as_str() {
        Some("eval") => {
            return format!(
                "On {url}. It can do anything this page can, including read what its fields hold and send it elsewhere. Passwords are scrubbed from its answer only as written.\n\n{}",
                s("script")
            );
        }
        Some("click") if op["confirm"] == true => {
            format!("Clicks {what}, and answers OK when the page asks to confirm.")
        }
        Some("click") => format!("Clicks {what}."),
        Some("navigate") => format!("Opens {} in the tab you gave it.", s("url")),
        Some("go") => format!("Goes {} in the tab you gave it.", s("action")),
        Some("close") => "Closes the tab you gave it.".into(),
        Some("press") if what.is_empty() || what == "body \"\"" => {
            format!("Presses {} on the page.", keys(op))
        }
        Some("press") => format!("Presses {} in {what}.", keys(op)),
        Some("type") => {
            let then = if op["submit"] == true {
                ", then presses Enter"
            } else {
                ""
            };
            match matches!(sensitive, "credentials" | "card" | "oneTimeCode") {
                true => format!("Types into {what}{then}."),
                false => format!("Types \u{201c}{}\u{201d} into {what}{then}.", s("text")),
            }
        }
        _ => String::new(),
    };
    format!("{doing}\nOn {url}")
}

/// Asks the user about an action on a card in session `me`'s thread and waits for the answer.
/// Ok(None) on the user's yes on this card, the yes kept for the call; Ok(Some) given back for the
/// retry alone when a yes for the session covers it, with no card; else what the agent hears.
pub(super) fn ask(
    data: &Path,
    me: &str,
    op: &Value,
    asked: &Value,
    key: Option<Key>,
    before: Option<Value>,
    here: &dyn Fn() -> bool,
) -> Result<Option<Value>, Value> {
    let (url, what) = (
        asked["url"].as_str().unwrap_or(""),
        asked["what"].as_str().unwrap_or(""),
    );
    let sensitive = asked["sensitive"].as_str().unwrap_or("script");
    let of = |v: &Value, k: &str| v[k].as_array().cloned().unwrap_or_default();
    let before = before.filter(|b| b["url"] == url && b["generation"] == asked["generation"]);
    // A yes for the session covers scripts, clicks, typing, keys, delete and send on its site;
    // never money or identity (pay, card, password, code, sign-in).
    let site = COVERED.contains(&sensitive).then(|| site(url));
    let granted = site.and_then(|s| lock(&HUB.grants).get(&site_key(me, s)).cloned());
    if granted.is_some_and(|b| !b.is_null() && b == born(data, me)) {
        // `covered`: the page lets it through for these kinds only, should it turn out to pay. This
        // call's own yes before it on this page keeps what it was for, still this call's alone.
        let mut yes = json!({"generation": asked["generation"], "url": url});
        match before.filter(|b| b["for"].is_array()) {
            Some(b) => {
                yes["for"] = [of(&b, "for"), COVERED.map(Value::from).into()]
                    .concat()
                    .into()
            }
            None => yes["covered"] = true.into(),
        }
        return Ok(Some(yes));
    }
    // What the yes is for: all the control asked for, and what this call's yes before it on this page was.
    let mut approved = json!({"generation": asked["generation"], "url": url});
    let mut reasons = of(asked, "reasons");
    if let Some(b) = before {
        reasons.extend(of(&b, "for"));
        // One for the session before it was for these, and lets nothing more through.
        if b["covered"] == true {
            reasons.extend(COVERED.map(Value::from));
        }
    }
    approved["for"] = Value::Array(reasons);
    // A page of its own preview, by the address the app gave for this call, asks nothing.
    if crate::preview::serves(data, me, url) {
        return Ok(Some(approved));
    }
    let question = question(op, sensitive, what, url);
    // The same call on this page: its no told again, or its card still up, at once [D518].
    if let Some(heard) = cards::before(&key, &cards::page(asked)) {
        return Err(heard);
    }
    let id = format!("browser-{}", &core::adapters::uuid()[..8]);
    let grant = site.map(|s| json!({"scope": "site", "pattern": s}));
    let request = json!({"id": id, "action": "browser", "outlives": true, "reason": question, "body": details(op, sensitive, what, url), "grant": grant, "tab": asked["tab"]});
    let (to, answer) = mpsc::channel();
    lock(&CARDS).insert(
        id.clone(),
        Card {
            data: data.into(),
            session: me.into(),
            key,
            site: site.map(String::from),
            approved,
            question: question.clone(),
            tab: asked["tab"].as_str().unwrap_or("").into(),
            waiter: Some(to),
        },
    );
    let note =
        json!({"event": "browser", "item": {"kind": "approval", "id": id, "request": request}});
    if let Err(e) = owner::call(data, me, json!({"op": "note", "data": note})) {
        lock(&CARDS).remove(&id);
        return Err(refuse(&format!("The user couldn't be asked: {e}")));
    }
    let until = Instant::now() + crate::cards::WAIT;
    while here() && Instant::now() < until {
        match answer.recv_timeout(Duration::from_millis(500)) {
            Ok((true, ..)) => return Ok(None),
            Ok((false, why, who)) => {
                return Err(json!({"ok": true, "text": cards::no(who, &question, &why)}));
            }
            // Its page moved on or closed meanwhile: the card went with it.
            Err(RecvTimeoutError::Disconnected) => {
                return Err(refuse(
                    "The page changed while the user was asked, so nothing was done. Read it again.",
                ));
            }
            Err(RecvTimeoutError::Timeout) => {}
        }
    }
    // Its answer still counts: it comes as a message.
    if let Some(card) = lock(&CARDS).get_mut(&id) {
        card.waiter = None;
    }
    Err(crate::cards::waiting(
        &question,
        "on a yes, make this same call once more and it goes through, on this page only.",
    ))
}
