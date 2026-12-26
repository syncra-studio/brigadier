//! The Vault on a device: `credentials` lists saved logins without their secrets, and `fill` types
//! one into the focused field from here, so the agent hears only a receipt. Settings › Brigadier
//! Vault decides as in the browser: under grants a web page's login fills by itself at Auto and
//! Full, else after one yes per site or app, kept 30 days; always-ask asks each time; off fills
//! nothing. A web page's site is checked against the login's; an app's can't be, so the agent's
//! pick is asked about once for that app.

use super::super::screen::{self, El, OWNER, Screen};
use super::super::simctl::{self, Device};
use super::super::verbs::Words;
use super::super::{asks, lock};
use super::{focused, landed, send, target};
use crate::browser::vault;
use brigadier_core::adapters;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io;
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

const OFF: &str = "Brigadier Vault is off for agents in Settings › Brigadier Vault, so nothing can be listed or filled. Ask the user to sign in on the device, and go on when they say so.";

/// A fill's session, credential, and the site or app it fills on.
type Key = (String, String, String);

struct Card {
    session: String,
    key: Key,
    label: String,
    /// A yes for 30 days covers this site or app, when the setting is grants.
    grant: bool,
    /// A call waits on it now, so its session needs no message when it's answered.
    waited: bool,
}

static CARDS: LazyLock<Mutex<HashMap<String, Card>>> = LazyLock::new(Mutex::default);
/// The user's answer to a fill whose call stopped waiting: used by the next fill of it.
static SAID: LazyLock<Mutex<HashMap<Key, Result<(), String>>>> = LazyLock::new(Mutex::default);

/// `brigadier sim credentials [site]`: ids, labels and sites, never a secret.
pub(in crate::sim) fn credentials(data: &Path, w: &Words) -> Result<String, String> {
    if vault::access(data) == "off" {
        return Ok(OFF.into());
    }
    let items = vault::list_summaries(data, w.rest.first().copied())
        .map_err(|e| format!("Could not read saved credentials: {e}"))?;
    if items.is_empty() {
        return Ok("No saved credentials match. Ask the user to save the login in Settings › Brigadier Vault.".into());
    }
    let s = |it: &Value, k: &str| it[k].as_str().unwrap_or("").to_string();
    let lines: Vec<String> = (items.iter())
        .map(|it| {
            let site = s(it, "site");
            let site = if site.is_empty() {
                "any app".into()
            } else {
                site
            };
            format!(
                "{} · [{}] {} ({site})",
                s(it, "id"),
                s(it, "kind"),
                s(it, "label")
            )
        })
        .collect();
    Ok(format!(
        "Saved credentials (secrets stay private; brigadier sim fill <field ref|x,y> --credential <id>):\n{}",
        lines.join("\n")
    ))
}

/// A field that holds a password: Android says so; iOS shows its dots, or its hint names one.
fn secret(e: &El) -> bool {
    let hint = |t: &str| {
        let t = t.to_lowercase();
        ["password", "passwd", "passphrase", "passcode", "pwd"]
            .iter()
            .any(|h| t.contains(h))
    };
    e.role == "SecureTextField"
        || (!e.value.is_empty() && e.value.chars().all(|c| c == '•'))
        || [&e.label, &e.id, &e.value].iter().any(|t| hint(t))
}

/// Where the fill lands: a web page's site in the system browser, else the front app's id.
fn place(d: &Device, s: &Screen) -> Result<(bool, String), String> {
    let app = s.app.trim();
    let id = match d.android() {
        // Android names the front app by its package.
        true => app.to_string(),
        false => {
            let apps = simctl::apps(&d.udid)?;
            let named = |kind: &str| {
                (apps.as_object().into_iter().flatten()).find_map(|(id, a)| {
                    let name = |k: &str| a[k].as_str() == Some(app);
                    (a["ApplicationType"] == kind
                        && (name("CFBundleDisplayName") || name("CFBundleName")))
                    .then(|| id.clone())
                })
            };
            // An installed app of the same name as a system one is that app.
            named("User").or_else(|| named("System")).ok_or(format!(
                "Not sent: the front app ({app}) couldn't be named."
            ))?
        }
    };
    if !["com.apple.mobilesafari", "com.android.chrome"].contains(&id.as_str()) {
        return Ok((false, id));
    }
    // Chrome reads a page's fields too, so only its own bar's id is its address.
    let bar = |e: &El| match d.android() {
        true => e.id == "url_bar",
        false => e.id == "TabBarItemTitle" || e.label == "Address",
    };
    let address = (s.items.iter()).find(|(_, e)| e.field() && bar(e));
    let site = address.map_or(String::new(), |(_, e)| {
        vault::site_of(&e.value.replace('\u{200e}', ""))
    });
    match site.is_empty() {
        true => Err("Not sent: the page's address can't be read, so its site can't be checked against the login's. Let the keyboard down and name the field, as brigadier sim fill <ref|x,y> --credential <id>.".into()),
        false => Ok((true, site)),
    }
}

/// `brigadier sim fill [<field>] --credential <id> [--field password|username|both]`: into that
/// field (tapped first), else the focused one.
pub(in crate::sim) fn fill(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    w: &Words,
) -> Result<String, String> {
    let cred = (w.get("--credential"))
        .ok_or("Not sent: fill takes --credential <id>, from brigadier sim credentials.")?;
    let field = w.get("--field").unwrap_or("password");
    if !["password", "username", "both"].contains(&field) {
        return Err("Not sent: --field takes password, username or both.".into());
    }
    let policy = vault::access(data);
    if policy == "off" {
        return Err(OFF.into());
    }
    let item = match vault::get_item(data, cred) {
        Ok(Some(item)) => item,
        Ok(None) => return Err(format!("Not sent: no saved credential `{cred}`.")),
        Err(e) => return Err(format!("Could not open Brigadier's credential store: {e}")),
    };
    if item.kind == "address" {
        return Err("Not sent: an address fills only a page in Brigadier's browser. Type it instead, once the user says what it is.".into());
    }
    let mut now = screen::read(data, here, me, d)?;
    if now.owner {
        return Err(format!("Not sent: {OWNER}."));
    }
    // The page's site is read before a tap: the keyboard hides Safari's address bar.
    let (web, on) = place(d, &now)?;
    let site = vault::site_of(&item.origin);
    if web && !site.is_empty() && !vault::same_host(&site, &on) {
        return Err(format!(
            "Not sent: `{}` is for {site}, and this page is on {on}.",
            item.label
        ));
    }
    let aimed = match w.rest.first() {
        Some(arg) => Some(target(data, here, me, d, &mut now, arg, true)?),
        None => None,
    };
    // The named field, else the focused one, is checked before any card or tap.
    match aimed {
        Some((Some(n), _)) => now.get(n).map_or(Ok(()), |e| kind(n, e, field))?,
        Some(_) => {}
        None => check(&now, field)?,
    }
    let agent = crate::browser::who(data, me);
    let key = (me.to_string(), item.id.clone(), on.clone());
    let grants = policy == "grants" && item.kind == "login";
    let said = lock(&SAID).remove(&key);
    let allowed = match said {
        Some(Err(why)) => return Err(why),
        Some(Ok(())) => true,
        None => {
            grants && ((web && !asks::asks(data, me)) || vault::has_site_grant(data, &item.id, &on))
        }
    };
    if !allowed {
        let question = format!("Fill {} on {on}?", item.label);
        if (lock(&CARDS).values()).any(|c| c.key == key) {
            return Ok(text(crate::cards::still(&question)));
        }
        let id = format!("simulator-fill-{}", &adapters::uuid()[..8]);
        let card = Card {
            session: me.into(),
            key: key.clone(),
            label: item.label.clone(),
            grant: grants,
            waited: true,
        };
        lock(&CARDS).insert(id.clone(), card);
        let request = json!({"id": id, "action": "simulator", "outlives": true, "reason": question,
            "body": format!("Brigadier types `{}` straight into {}; the agent never sees the secret.", item.label, d.name),
            "grant": grants.then(|| json!({"scope": "site", "pattern": on}))});
        if let Err(e) = note(
            data,
            me,
            json!({"kind": "approval", "id": id, "request": request}),
        ) {
            lock(&CARDS).remove(&id);
            return Err(format!("The user couldn't be asked: {e}"));
        }
        let start = Instant::now();
        loop {
            match lock(&SAID).remove(&key) {
                Some(Ok(())) => break,
                Some(Err(why)) => return Err(why),
                None => {}
            }
            if !here() || start.elapsed() >= crate::cards::WAIT {
                if let Some(c) = lock(&CARDS).get_mut(&id) {
                    c.waited = false;
                }
                return Ok(text(crate::cards::waiting(
                    &question,
                    "on a yes, make this same call again.",
                )));
            }
            std::thread::sleep(Duration::from_millis(500));
        }
    }
    if let Some((n, (x, y))) = aimed {
        let was = n.and_then(|n| now.get(n).cloned());
        let size = now.size;
        send(
            data,
            here,
            d,
            json!({"op": "touch", "udid": d.udid, "points": [[x, y]], "screen": [size.0, size.1]}),
            Duration::from_secs(15),
        )?;
        // A web page's fields may not be read: with the keyboard up, the keys still go to its focus.
        let on_it = |s: &Screen| {
            landed(s, n, was.as_ref(), (x, y)).is_some() || (s.keyboard && focused(s).is_none())
        };
        now = screen::wait_for(data, here, me, d, Duration::from_secs(3), &on_it)?;
        if now.owner {
            return Err(format!(
                "Sent: tapped the field, {OWNER}; nothing was filled."
            ));
        }
        if let (false, Some(other)) = (on_it(&now), focused(&now)) {
            let e = now.get(other).expect("read here");
            return Err(format!(
                "Not sent: tapped the field, but {} (e{other}) has the focus, so nothing was filled.",
                e.line()
            ));
        }
        check(&now, field)?;
    }
    let keys = |text: &str| {
        let most = Duration::from_millis(15_000 + 50 * text.chars().count() as u64);
        send(
            data,
            here,
            d,
            json!({"op": "keys", "udid": d.udid, "text": text}),
            most,
        )
    };
    if field == "both" {
        keys(&item.username)?;
        // The password field, tapped, takes the focus before its keys go.
        let s = screen::read(data, here, me, d)?;
        let (_, e) = (s.items.iter())
            .find(|(_, e)| e.field() && secret(e))
            .ok_or("Sent: filled the username, but no password field is on the screen to fill.")?;
        let (x, y) = e.aim();
        let size = s.size;
        send(
            data,
            here,
            d,
            json!({"op": "touch", "udid": d.udid, "points": [[x, y]], "screen": [size.0, size.1]}),
            Duration::from_secs(15),
        )?;
        let focus = |s: &Screen| focused(s).and_then(|n| s.get(n)).is_some_and(secret);
        if !focus(&screen::wait_for(
            data,
            here,
            me,
            d,
            Duration::from_secs(3),
            &focus,
        )?) {
            return Err("Sent: filled the username, but the password field didn't take the focus, so the password wasn't typed.".into());
        }
    }
    let last = match field {
        "username" => &item.username,
        _ => &item.secret,
    };
    // The focused field reads the keys back: changed, and at least as long (a password as its dots).
    let before = screen::read(data, here, me, d)?;
    let n = focused(&before);
    let was = n.and_then(|n| before.get(n)).map(|e| e.value.clone());
    keys(last)?;
    let holds = |s: &Screen| {
        let now = n.and_then(|n| s.get(n));
        now.is_some_and(|e| {
            Some(&e.value) != was.as_ref() && e.value.chars().count() >= last.chars().count()
        })
    };
    let held = n.is_some()
        && screen::wait_for(data, here, me, d, Duration::from_secs(3), &holds)
            .is_ok_and(|s| holds(&s));
    vault::record_activity(data, &agent, &item.id, &item.label, &on, "filled");
    Ok(match held {
        true => format!(
            "Done: filled `{}` ({field}) privately on {on}; the field holds it.",
            item.label
        ),
        false => format!(
            "Sent: filled `{}` ({field}) privately on {on}, but the field didn't read it back: snapshot to see it.",
            item.label
        ),
    })
}

/// Whether the focused field is one `field` fills; with the keyboard up and none read, it may be.
fn check(now: &Screen, field: &str) -> Result<(), String> {
    match focused(now).and_then(|n| now.get(n).map(|e| (n, e))) {
        None if !now.keyboard => Err("Not sent: no field has the focus: name it, as brigadier sim fill <ref|x,y> --credential <id>.".into()),
        None if field == "both" => Err("Not sent: the fields here can't be read, so fill the username and the password one at a time, naming each.".into()),
        Some((n, e)) => kind(n, e, field),
        None => Ok(()),
    }
}

/// Whether field `e` is the kind `field` fills first.
fn kind(n: u32, e: &El, field: &str) -> Result<(), String> {
    if (field == "password") == secret(e) {
        return Ok(());
    }
    let kind = if secret(e) { "a password" } else { "a plain" };
    let want = if field == "password" {
        "password"
    } else {
        "username"
    };
    Err(format!(
        "Not sent: {} (e{n}) is {kind} field; name the {want} field: brigadier sim fill <ref> --credential <id>.",
        e.line()
    ))
}

fn text(v: Value) -> String {
    v["text"].as_str().unwrap_or_default().to_string()
}

fn note(data: &Path, session: &str, item: Value) -> io::Result<()> {
    let data_of = json!({"event": "simulator", "item": item});
    crate::owner::call(data, session, json!({"op": "note", "data": data_of})).map(drop)
}

/// Session `session` was deleted: its fill cards, which outlive a turn, and its answers go.
pub(in crate::sim) fn ended(session: &str) {
    lock(&CARDS).retain(|_, c| c.session != session);
    lock(&SAID).retain(|k, _| k.0 != session);
}

/// Whether card `id` is a fill of this daemon's.
pub(in crate::sim) fn live(id: &str) -> bool {
    lock(&CARDS).contains_key(id)
}

/// Whether card `request` is a fill's.
pub(in crate::sim) fn ours(request: &str) -> bool {
    request.starts_with("simulator-fill-")
}

/// The answer on a fill's card: a yes lets that fill through once, and for 30 days on its site or
/// app when the user allows it for the chat; with no call waiting, its session hears it.
pub(in crate::sim) fn answered(
    data: &Path,
    id: &str,
    request: &str,
    control: &Value,
) -> io::Result<Value> {
    let decision = control["decision"].as_str().unwrap_or("");
    if !["allow", "allowSession", "deny"].contains(&decision) {
        return Ok(crate::control::refused("invalid", "decision".into()));
    }
    let allow = decision != "deny";
    let mine = lock(&CARDS).get(request).map(|c| c.session == id);
    if mine == Some(false) {
        return Ok(crate::control::refused("not_pending", Value::Null));
    }
    // Left up by a daemon before this one: nothing is filled.
    let said = mine.map(|_| if allow { "approved" } else { "denied" });
    note(
        data,
        id,
        json!({"kind": "resolved", "id": request, "decision": said, "by": control["by"]}),
    )?;
    let Some(card) = lock(&CARDS).remove(request) else {
        return Ok(json!({"ok": true}));
    };
    let (_, cred, on) = &card.key;
    if decision == "allowSession" && card.grant {
        vault::add_site_grant(data, cred, &card.label, on)?;
    }
    let said = match allow {
        true => Ok(()),
        false => {
            vault::record_activity(
                data,
                &crate::browser::who(data, id),
                cred,
                &card.label,
                on,
                "denied",
            );
            Err(format!(
                "{}. Nothing was filled; don't type it another way.",
                adapters::denied(control).trim_end_matches('.')
            ))
        }
    };
    lock(&SAID).insert(card.key.clone(), said.clone());
    if !card.waited {
        let text = match said {
            Ok(()) => format!(
                "[decision] The user said yes: fill {} on {on}. Make the same call again now.",
                card.label
            ),
            Err(why) => format!("[decision] {why}"),
        };
        crate::control::tell(data, &card.session, &format!("{request}.{id}"), &text, true);
    }
    Ok(json!({"ok": true}))
}
