//! Credential listing, fill-by-reference, secure-form pause (`ask-secret`) and ephemeral
//! sub-profiles (`subprofile`) for `brigadier browser`. Secrets stay inside Rust and travel only
//! to Electron's main process on an approved fill; agents receive only opaque ids and receipts.

use super::cards::{CARDS, Card};
use super::parse::Words;
use super::{HUB, held, lock, owner, tab_of, who};
use crate::agent::refuse;
use crate::browser::vault::{self, access};
use crate::owner as host_owner;
use brigadier_core as core;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

/// Ephemeral sub-profiles (isolated cookie jars) kept in memory for multi-account browser tasks.
#[derive(Clone)]
struct SubProfile {
    id: String,
    name: String,
    expires_at: Instant,
}

static SUBPROFILES: LazyLock<Mutex<HashMap<String, SubProfile>>> = LazyLock::new(Mutex::default);
const DEFAULT_TTL_MINS: u64 = 60;
const MAX_TTL_MINS: u64 = 1_440;

fn prune_subprofiles(map: &mut HashMap<String, SubProfile>) {
    let now = Instant::now();
    map.retain(|_, sp| sp.expires_at > now);
}

/// Validates and refreshes a sub-profile id, returning its Electron partition name.
pub(super) fn subprofile_partition(id: &str) -> Result<String, Value> {
    let mut map = lock(&SUBPROFILES);
    prune_subprofiles(&mut map);
    let Some(sp) = map.get_mut(id) else {
        return Err(refuse(&format!(
            "Sub-profile `{id}` doesn't exist or expired. Create one with `brigadier browser subprofile create <name>`."
        )));
    };
    sp.expires_at = Instant::now() + Duration::from_secs(DEFAULT_TTL_MINS * 60);
    Ok(format!("browser-subprofile-{}", sp.id))
}

const VAULT_OFF: &str = "Brigadier Vault is off for agents in Settings › Brigadier Vault, so no saved credential can be listed or filled. Ask the user to sign in in this tab, and go on when they say so.";

/// Handles `credentials`, `ask-secret`, `fill`, and `subprofile` when matched; `None` otherwise.
pub(super) fn handle(
    data: &Path,
    me: &str,
    level: &str,
    w: &Words<'_>,
    here: &dyn Fn() -> bool,
) -> Option<Value> {
    match w.action {
        "credentials" => Some(list_credentials(data, w)),
        "ask-secret" => Some(ask_secret(data, me, w, here)),
        "fill" => Some(fill_credential(data, me, level, w, here)),
        "subprofile" => Some(subprofile(w)),
        _ => None,
    }
}

fn list_credentials(data: &Path, w: &Words<'_>) -> Value {
    if access(data) == "off" {
        if w.flags.contains("--json") {
            return json!({"ok": true, "action": "credentials", "items": [], "vault": "off"});
        }
        return json!({"ok": true, "text": VAULT_OFF});
    }
    let origin = w
        .rest
        .first()
        .copied()
        .or_else(|| w.values.get("--origin").copied());
    let items = match vault::list_summaries(data, origin) {
        Ok(items) => items,
        Err(e) => return refuse(&format!("Could not read saved credentials: {e}")),
    };
    if w.flags.contains("--json") {
        return json!({"ok": true, "action": "credentials", "items": items});
    }
    if items.is_empty() {
        return json!({
            "ok": true,
            "text": "No saved credentials match. Use `brigadier browser ask-secret \"<what you need>\"` to let the user enter one safely into Brigadier's encrypted store."
        });
    }
    let lines: Vec<String> = items
        .iter()
        .map(|it| {
            let id = it["id"].as_str().unwrap_or("");
            let kind = it["kind"].as_str().unwrap_or("login");
            let label = it["label"].as_str().unwrap_or("");
            let user = it["username"].as_str().unwrap_or("");
            let site = it["site"].as_str().unwrap_or("");
            if user.is_empty() {
                format!("{id} · [{kind}] {label} ({site})")
            } else {
                format!("{id} · [{kind}] {label} · user: {user} ({site})")
            }
        })
        .collect();
    json!({
        "ok": true,
        "text": format!(
            "Saved credentials (secrets stay private; fill with `brigadier browser fill --credential <id>`):\n{}",
            lines.join("\n")
        )
    })
}

fn ask_secret(data: &Path, me: &str, w: &Words<'_>, here: &dyn Fn() -> bool) -> Value {
    if crate::settings::read(data)["vault_enabled"] == false {
        return refuse(
            "Brigadier Vault is off in Settings › Brigadier Vault, so nothing can be saved to it.",
        );
    }
    let Some(prompt) = w.rest.first().copied().filter(|s| !s.trim().is_empty()) else {
        return refuse(
            "`brigadier browser ask-secret` takes a short prompt explaining what secret is needed.",
        );
    };
    let kind = w.values.get("--kind").copied().unwrap_or("login");
    if !["login", "secret", "card"].contains(&kind) {
        return refuse("--kind takes login, secret, or card.");
    }
    let origin = w.values.get("--origin").copied().unwrap_or("");
    let label = w.values.get("--label").copied().unwrap_or("");
    let id = format!("browser-secret-{}", &core::adapters::uuid()[..8]);
    let input = json!({
        "secureForm": true,
        "kind": kind,
        "origin": origin,
        "label": label,
    })
    .to_string();
    let request = json!({
        "id": id,
        "action": "browser",
        "outlives": true,
        "reason": prompt,
        "body": "Saved directly to Brigadier's encrypted Keychain store — never sent to the chat or model.",
        "input": input,
        "grant": null,
    });
    let (to, answer) = mpsc::channel();
    lock(&CARDS).insert(
        id.clone(),
        Card {
            data: data.into(),
            session: me.into(),
            key: None,
            site: None,
            approved: json!({"secureForm": true}),
            question: prompt.to_owned(),
            tab: String::new(),
            waiter: Some(to),
        },
    );
    let note =
        json!({"event": "browser", "item": {"kind": "approval", "id": id, "request": request}});
    if let Err(e) = host_owner::call(data, me, json!({"op": "note", "data": note})) {
        lock(&CARDS).remove(&id);
        return refuse(&format!("Could not ask the user for a secret: {e}"));
    }
    let until = Instant::now() + crate::cards::WAIT;
    while here() && Instant::now() < until {
        match answer.recv_timeout(Duration::from_millis(500)) {
            Ok((true, cred_id, _)) => {
                let cred_id = cred_id.trim();
                if cred_id.is_empty() {
                    return refuse(
                        "No secret was saved. Open Brigadier on desktop to enter secrets securely.",
                    );
                }
                let summary = vault::get_item(data, cred_id)
                    .ok()
                    .flatten()
                    .map(|it| vault::summary(&it));
                if w.flags.contains("--json") {
                    return json!({"ok": true, "action": "ask-secret", "credential": summary, "id": cred_id});
                }
                let label = summary
                    .as_ref()
                    .and_then(|s| s["label"].as_str())
                    .unwrap_or(cred_id);
                return json!({
                    "ok": true,
                    "text": format!(
                        "Saved privately to Brigadier's encrypted store as `{cred_id}` ({label}). Fill it on the page with `brigadier browser fill --credential {cred_id}` (the secret never enters this chat)."
                    )
                });
            }
            Ok((false, why, _)) => {
                let msg = if why.trim().is_empty() {
                    "The user declined to enter that secret. Nothing was saved.".to_owned()
                } else {
                    format!("The user declined: {why}")
                };
                return json!({"ok": true, "text": msg});
            }
            Err(RecvTimeoutError::Disconnected) => {
                return refuse("The secure form was closed before the user answered.");
            }
            Err(RecvTimeoutError::Timeout) => {}
        }
    }
    if let Some(card) = lock(&CARDS).get_mut(&id) {
        card.waiter = None;
    }
    crate::cards::waiting(
        prompt,
        "once the user saves it, list credentials with `brigadier browser credentials` and fill by id.",
    )
}

/// The site of the page in `tab`, for what is saved for no site. A card needs a secure page.
fn page_site(
    data: &Path,
    me: &str,
    tab: &str,
    kind: &str,
    here: &dyn Fn() -> bool,
) -> Result<String, Value> {
    let read = json!({"op": "wait", "tab": tab, "ms": 0});
    let on = held(&owner(data, me), me, &who(data, me), &read, here);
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
    Ok(site)
}

fn fill_credential(
    data: &Path,
    me: &str,
    level: &str,
    w: &Words<'_>,
    here: &dyn Fn() -> bool,
) -> Value {
    let Some(cred_id) = w.values.get("--credential").copied() else {
        return refuse(
            "`brigadier browser fill` requires `--credential <id>` (from `brigadier browser credentials` or `ask-secret`).",
        );
    };
    let tab = match tab_of(w, me) {
        Ok(t) => t,
        Err(e) => return e,
    };
    let field = w.values.get("--field").copied().unwrap_or("password");
    if !["password", "username", "both"].contains(&field) {
        return refuse("--field takes password, username, or both.");
    }
    let item = match vault::get_item(data, cred_id) {
        Ok(Some(item)) => item,
        Ok(None) => return refuse(&format!("No saved credential `{cred_id}`.")),
        Err(e) => return refuse(&format!("Could not open Brigadier's credential store: {e}")),
    };
    // An address or a card has no site of its own: it's asked about, and fills, on the page's.
    let wallet = matches!(item.kind.as_str(), "address" | "card");
    let policy = access(data);
    if policy == "off" {
        return refuse(VAULT_OFF);
    }
    let site = if wallet {
        match page_site(data, me, &tab, &item.kind, here) {
            Ok(site) => site,
            Err(e) => return e,
        }
    } else {
        vault::site_of(&item.origin)
    };
    let agent_name = who(data, me);
    // Full access fills every item without asking, so a run nobody watches never waits; Auto fills
    // logins; below that, logins fill with a 30-day site grant and cards and standalone secrets
    // always ask. "Always ask" asks at every level. One-shot late approval consumes its key.
    let fill_key = (
        me.to_string(),
        tab.clone(),
        format!("fill\u{1f}{cred_id}\u{1f}{site}"),
    );
    let one_shot = lock(&HUB.grants).remove(&fill_key).is_some();
    let grants = policy == "grants" && item.kind == "login";
    let allowed = one_shot
        || (policy == "grants"
            && (level == "full"
                || (grants && (level == "auto" || vault::has_site_grant(data, &item.id, &site)))));
    if !allowed {
        let question = if site.is_empty() {
            format!("Fill {}?", item.label)
        } else {
            format!("Fill {} on {site}?", item.label)
        };
        let grant = (grants && !site.is_empty()).then(|| json!({"scope": "site", "pattern": site}));
        let id = format!("browser-{}", &core::adapters::uuid()[..8]);
        let request = json!({
            "id": id,
            "action": "browser",
            "outlives": true,
            "reason": question,
            "body": format!("Brigadier types `{}` directly into the page; the agent never sees the secret.", item.label),
            "grant": grant,
            "tab": tab,
        });
        let (to, answer) = mpsc::channel();
        lock(&CARDS).insert(
            id.clone(),
            Card {
                data: data.into(),
                session: me.into(),
                key: Some(fill_key.clone()),
                site: (grants && !site.is_empty()).then(|| site.clone()),
                approved: json!({"credId": item.id, "label": item.label, "site": site}),
                question: question.clone(),
                tab: tab.clone(),
                waiter: Some(to),
            },
        );
        let note =
            json!({"event": "browser", "item": {"kind": "approval", "id": id, "request": request}});
        if let Err(e) = host_owner::call(data, me, json!({"op": "note", "data": note})) {
            lock(&CARDS).remove(&id);
            return refuse(&format!("Could not ask permission to fill: {e}"));
        }
        let until = Instant::now() + crate::cards::WAIT;
        let mut granted_now = false;
        while here() && Instant::now() < until {
            match answer.recv_timeout(Duration::from_millis(500)) {
                Ok((true, _, _)) => {
                    lock(&HUB.grants).remove(&fill_key);
                    granted_now = true;
                    break;
                }
                Ok((false, why, who_said)) => {
                    vault::record_activity(
                        data,
                        &agent_name,
                        &item.id,
                        &item.label,
                        &site,
                        "denied",
                    );
                    return json!({"ok": true, "text": super::cards::no(who_said, &question, &why)});
                }
                Err(RecvTimeoutError::Disconnected) => {
                    return refuse("The page changed before the fill was approved.");
                }
                Err(RecvTimeoutError::Timeout) => {}
            }
        }
        if !granted_now {
            if let Some(card) = lock(&CARDS).get_mut(&id) {
                card.waiter = None;
            }
            return crate::cards::waiting(&question, "call fill again once approved.");
        }
    }
    let owner_session = owner(data, me);
    let target_ref = w
        .rest
        .first()
        .copied()
        .or_else(|| w.values.get("--ref").copied());
    let mut op = json!({
        "op": "fillSecret",
        "tab": tab,
        "target": target_ref,
        "field": field,
        "username": item.username,
        "value": item.secret,
        "expectedSite": site,
        "submit": w.flags.contains("--submit"),
        "level": level,
    });
    if wallet {
        // The form's own boxes and nothing else: a number never goes where a ref points.
        op["field"] = "form".into();
        op["value"] = "".into();
        op["submit"] = false.into();
        op["values"] = json!(item.details);
        if item.kind == "card" {
            op["values"]["cc-number"] = item.secret.as_str().into();
        }
    }
    let result = held(&owner_session, me, &agent_name, &op, here);
    if result["result"] == "failed" {
        return refuse(
            result["message"]
                .as_str()
                .unwrap_or("Could not fill the field."),
        );
    }
    if result["result"] == "paused" {
        return refuse("The tab is paused by the user; try again once handed back.");
    }
    vault::record_activity(data, &agent_name, &item.id, &item.label, &site, "filled");
    let field = if wallet { &item.kind } else { field };
    let receipt = format!("Filled `{}` ({field}) privately on {site}.", item.label);
    let mut reply = super::text::reply(data, me, w, &op, result);
    if let Some(t) = reply["text"].as_str() {
        reply["text"] = format!("{receipt}\n{t}").into();
    } else if reply["ok"] == true {
        reply["receipt"] = receipt.into();
    }
    reply
}

fn subprofile(w: &Words<'_>) -> Value {
    let sub = w.rest.first().copied().unwrap_or("list");
    let mut map = lock(&SUBPROFILES);
    prune_subprofiles(&mut map);
    match sub {
        "create" => {
            let name = w.rest.get(1).copied().unwrap_or("session");
            let mins = w
                .values
                .get("--mins")
                .and_then(|s| s.parse::<u64>().ok())
                .or_else(|| {
                    w.values
                        .get("--ms")
                        .and_then(|s| s.parse::<u64>().ok())
                        .map(|ms| if ms >= 60_000 { ms / 60_000 } else { ms })
                })
                .map(|m| m.clamp(1, MAX_TTL_MINS))
                .unwrap_or(DEFAULT_TTL_MINS);
            let id = format!("sp-{}", &core::adapters::uuid()[..8]);
            map.insert(
                id.clone(),
                SubProfile {
                    id: id.clone(),
                    name: name.to_owned(),
                    expires_at: Instant::now() + Duration::from_secs(mins * 60),
                },
            );
            if w.flags.contains("--json") {
                return json!({"ok": true, "id": id, "name": name, "ttlMins": mins});
            }
            json!({
                "ok": true,
                "text": format!("Created isolated sub-profile `{id}` ({name}), expires after {mins} min idle. Open a tab in it with `brigadier browser open <url> --new --subprofile {id}`.")
            })
        }
        "list" => {
            let now = Instant::now();
            let list: Vec<Value> = map
                .values()
                .map(|sp| {
                    let left = sp.expires_at.saturating_duration_since(now).as_secs() / 60;
                    json!({"id": sp.id, "name": sp.name, "expiresInMins": left})
                })
                .collect();
            if w.flags.contains("--json") {
                return json!({"ok": true, "subprofiles": list});
            }
            if list.is_empty() {
                return json!({"ok": true, "text": "No active sub-profiles."});
            }
            let lines: Vec<String> = list
                .iter()
                .map(|s| {
                    format!(
                        "{} · {} (expires in ~{} min)",
                        s["id"].as_str().unwrap_or(""),
                        s["name"].as_str().unwrap_or(""),
                        s["expiresInMins"].as_u64().unwrap_or(0)
                    )
                })
                .collect();
            json!({"ok": true, "text": lines.join("\n")})
        }
        "remove" => {
            let Some(id) = w.rest.get(1).copied() else {
                return refuse("`brigadier browser subprofile remove` takes a sub-profile id.");
            };
            let removed = map.remove(id).is_some();
            json!({
                "ok": true,
                "text": if removed { format!("Removed sub-profile `{id}`.") } else { format!("No active sub-profile `{id}`.") }
            })
        }
        _ => refuse("usage: brigadier browser subprofile create [name] | list | remove <id>"),
    }
}
