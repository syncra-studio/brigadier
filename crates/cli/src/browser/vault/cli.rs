//! `browser - credentials ...`: Brigadier's own window's commands on the vault. Only that window
//! (session `-`) may run them; agents reach the vault through `brigadier browser` (hub/secrets.rs),
//! which never hands them a secret.

use super::{
    CredentialGrant, CredentialItem, GRANT_TTL_MS, all_items, edit_item, fills, for_origin,
    get_item, list_summaries, load_unlocked, mutate, now_ms, passkeys, same_site, save_item,
    site_of, str_of, summary, totp, wallet,
};
use serde_json::{Value, json};
use std::io::{self, Write};
use std::path::Path;

const USAGE: &str = "usage: credentials list [ORIGIN] | view | save JSON | edit ID JSON | delete ID | reveal ID | totp ID [ORIGIN...] | for-origin ORIGIN | user-fill ID ORIGIN... | export csv|json PATH | revoke ID | revoke-all | offer-check JSON | never-save ORIGIN | passkey-list | passkey-look JSON | passkey-create JSON | passkey-get JSON | passkey-delete ID";

fn unix_secs() -> u64 {
    u64::try_from(now_ms() / 1_000).unwrap_or(0)
}

fn item(data: &Path, id: &str) -> io::Result<CredentialItem> {
    get_item(data, id)?.ok_or_else(|| io::Error::other(format!("No saved credential `{id}`.")))
}

/// The frames' origins after `args`' id that `it` may be filled in.
fn page_origins(it: &CredentialItem, args: &[String]) -> io::Result<Vec<String>> {
    let origins: Vec<&str> = args.iter().skip(2).map(String::as_str).collect();
    fills(it, &origins).map_err(io::Error::other)
}

/// A CSV field, always quoted: Apple Passwords' shape, so an export imports back.
fn csv(field: &str) -> String {
    format!("\"{}\"", field.replace('"', "\"\""))
}

/// Writes every item, secrets included, to `path` readable by the user alone.
fn export(data: &Path, format: &str, path: &str) -> io::Result<Value> {
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err(io::Error::other(
            "Choose where to save the export by its full path.",
        ));
    }
    let items = all_items(data)?;
    let body = match format {
        "csv" => {
            let mut out = String::from("Title,URL,Username,Password,Notes,OTPAuth,Kind\n");
            for i in &items {
                let row = [
                    &i.label,
                    &i.origin,
                    &i.username,
                    &i.secret,
                    &wallet::notes(i),
                    &i.otpauth,
                    &i.kind,
                ];
                out += &row.map(|f| csv(f)).join(",");
                out.push('\n');
            }
            out
        }
        "json" => {
            let rows: Vec<Value> = (items.iter())
                .map(|i| {
                    json!({"title": i.label, "url": i.origin, "username": i.username, "password": i.secret,
                        "notes": i.notes, "otpauth": i.otpauth, "kind": i.kind,
                        "details": i.details})
                })
                .collect();
            serde_json::to_string_pretty(&json!({"items": rows}))?
        }
        _ => return Err(io::Error::other("Export as csv or json.")),
    };
    let mut open = std::fs::File::options();
    open.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut open, 0o600);
    let mut file = open.open(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    }
    file.write_all(body.as_bytes())?;
    Ok(json!({"ok": true, "count": items.len()}))
}

/// What a sign-in that just worked calls for: `ignore`, `save`, or `update` with the login it changes. Never a secret.
fn offer_check(data: &Path, body: &Value) -> io::Result<Value> {
    let vault = load_unlocked(data)?;
    let origin = str_of(body, "origin").unwrap_or("");
    let site = site_of(origin);
    let username = str_of(body, "username").unwrap_or("").trim();
    let secret = str_of(body, "secret").unwrap_or("");
    let same_user = |i: &CredentialItem| i.username.eq_ignore_ascii_case(username);
    let mut logins = vault.items.iter().filter(|i| i.kind == "login");
    // A page that names no one (a "confirm your password" step) is known by its password alone.
    let known = logins.clone().any(|i| {
        same_site(&i.origin, origin) && i.secret == secret && (username.is_empty() || same_user(i))
    });
    if site.is_empty() || secret.is_empty() || known || vault.never_save.contains(&site) {
        return Ok(json!({"ok": true, "status": "ignore", "site": site}));
    }
    // Only the very same host and port updates: a subdomain's login may be another account with the same name.
    Ok(
        match logins
            .find(|i| site_of(&i.origin) == site && same_site(&i.origin, origin) && same_user(i))
        {
            Some(i) => json!({"ok": true, "status": "update", "itemId": i.id, "site": site}),
            None => json!({"ok": true, "status": "save", "site": site}),
        },
    )
}

/// `credentials list [origin] | view | save JSON | edit ID JSON | delete ID | reveal ID | totp ID |
/// for-origin ORIGIN | user-fill ID | export csv|json PATH | revoke ID | revoke-all |
/// offer-check JSON | never-save ORIGIN`, and the passkeys' own (passkeys.rs).
pub(in crate::browser) fn run(data: &Path, session: &str, args: &[String]) -> io::Result<Value> {
    if session != "-" {
        return Err(io::Error::other(
            "Saved credentials open only in Brigadier's own window.",
        ));
    }
    match crate::arg(args, 0)? {
        "list" => {
            let items = list_summaries(data, args.get(1).map(String::as_str))?;
            Ok(json!({"ok": true, "items": items}))
        }
        "for-origin" => Ok(json!({"ok": true, "items": for_origin(data, crate::arg(args, 1)?)?})),
        "view" => {
            let vault = load_unlocked(data)?;
            let now = now_ms();
            let items: Vec<Value> = (vault.items.iter())
                .map(|i| wallet::listed(i, summary(i)))
                .collect();
            let grants: Vec<&CredentialGrant> = (vault.grants.iter())
                .filter(|g| now - g.last_used_ms < GRANT_TTL_MS)
                .collect();
            let keys: Vec<Value> = vault.passkeys.iter().map(|p| p.summary()).collect();
            Ok(
                json!({"ok": true, "items": items, "passkeys": keys, "grants": grants, "activity": vault.activity}),
            )
        }
        "save" => {
            let body: Value = serde_json::from_str(crate::arg(args, 1)?)?;
            Ok(json!({"ok": true, "item": save_item(data, &body)?}))
        }
        "edit" => {
            let id = crate::arg(args, 1)?;
            let body: Value = serde_json::from_str(crate::arg(args, 2)?)?;
            let edited = edit_item(data, id, &body)?;
            let edited =
                edited.ok_or_else(|| io::Error::other(format!("No saved credential `{id}`.")))?;
            Ok(json!({"ok": true, "item": edited}))
        }
        "reveal" => {
            let it = item(data, crate::arg(args, 1)?)?;
            let code = totp::code(&it.otpauth, unix_secs());
            Ok(
                json!({"ok": true, "secret": it.secret, "notes": it.notes, "otpauth": it.otpauth, "totp": code,
                    "details": it.details}),
            )
        }
        // For a page, by its frames' origins; without them, to copy.
        "totp" => {
            let it = item(data, crate::arg(args, 1)?)?;
            let origins = match args.get(2) {
                Some(_) => page_origins(&it, args)?,
                None => vec![],
            };
            let code = totp::code(&it.otpauth, unix_secs())
                .ok_or_else(|| io::Error::other("This item has no one-time code."))?;
            Ok(
                json!({"ok": true, "code": code["code"], "remaining": code["remaining"], "period": code["period"],
                "origins": origins}),
            )
        }
        // The user's own autofill: main types these into the page's frames that `origins` names;
        // they never reach an agent.
        "user-fill" => {
            let it = item(data, crate::arg(args, 1)?)?;
            let origins = page_origins(&it, args)?;
            Ok(
                json!({"ok": true, "kind": it.kind, "username": it.username, "secret": it.secret,
                "details": it.details, "origins": origins}),
            )
        }
        "export" => export(data, crate::arg(args, 1)?, crate::arg(args, 2)?),
        "delete" => {
            let id = crate::arg(args, 1)?;
            let removed = mutate(data, |vault| {
                let before = vault.items.len();
                vault.items.retain(|i| i.id != id);
                vault.grants.retain(|g| g.item_id != id);
                vault.items.len() < before
            })?;
            Ok(json!({"ok": true, "removed": removed}))
        }
        "revoke" => {
            let id = crate::arg(args, 1)?;
            mutate(data, |vault| vault.grants.retain(|g| g.id != id))?;
            Ok(json!({"ok": true}))
        }
        "offer-check" => offer_check(data, &serde_json::from_str(crate::arg(args, 1)?)?),
        "never-save" => {
            let site = site_of(crate::arg(args, 1)?);
            if site.is_empty() {
                return Err(io::Error::other("Name the site never to save."));
            }
            mutate(data, |vault| {
                if !vault.never_save.contains(&site) {
                    vault.never_save.push(site);
                }
            })?;
            Ok(json!({"ok": true}))
        }
        "revoke-all" => {
            mutate(data, |vault| vault.grants.clear())?;
            Ok(json!({"ok": true}))
        }
        verb if verb.starts_with("passkey-") => passkeys::run(data, verb, args),
        _ => Err(io::Error::other(USAGE)),
    }
}
