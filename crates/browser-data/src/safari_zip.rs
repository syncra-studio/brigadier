//! Safari export ZIP (`File › Export Browsing Data to File…`) and Apple Passwords CSV /
//! Credential Exchange JSON parsing.

mod archive;
mod browsing;

use std::path::Path;

use serde_json::Value;

use crate::sqlite::io_error;
use crate::{Error, Readout, SafariArchive, SavedLogin};

/// Parses a Safari `Export Browsing Data to File…` ZIP archive from disk.
pub fn read_safari_zip(path: &Path) -> Result<SafariArchive, Error> {
    let data = std::fs::read(path).map_err(|err| io_error(path, err))?;
    parse_safari_zip_bytes(&data)
}

/// Parses a Safari export ZIP archive in memory. File names follow the Mac's language and each
/// profile adds a history file of its own, so files are told apart by type and content.
pub fn parse_safari_zip_bytes(data: &[u8]) -> Result<SafariArchive, Error> {
    let mut out = SafariArchive::default();
    for (name, content) in archive::entries(data)? {
        let lower = name.to_ascii_lowercase();
        if lower.contains("__macosx/") {
            continue;
        }
        let text = content.and_then(|content| String::from_utf8(content).ok());
        if lower.ends_with(".html") {
            join(&mut out.bookmarks, text.map(|t| browsing::bookmarks(&t)));
        } else if lower.ends_with(".csv") {
            join(&mut out.logins, text.map(|t| parse_passwords_csv(&t)));
        } else if lower.ends_with(".json") {
            let json = text.and_then(|t| serde_json::from_str::<Value>(&t).ok());
            let Some(json) = json else {
                join(&mut out.history, None);
                continue;
            };
            if let Some(list) = json.get("history").and_then(Value::as_array) {
                join(&mut out.history, Some(browsing::history(list)));
            } else if LOGIN_LISTS.iter().any(|key| json.get(key).is_some()) {
                join(&mut out.logins, Some(json_logins(&json)));
            } else if let Some(list) = json.get("payment_cards").and_then(Value::as_array) {
                join(&mut out.cards, Some(crate::wallet::safari_cards(list)));
            }
        }
    }
    Ok(out)
}

/// Adds what one file holds; `None` for a file that can't be read.
fn join<T>(all: &mut Readout<T>, file: Option<Readout<T>>) {
    let file = file.unwrap_or_else(unreadable);
    all.items.extend(file.items);
    all.left.merge(&file.left);
    all.error = all.error.take().or(file.error);
}

fn unreadable<T>() -> Readout<T> {
    Readout {
        error: Some("unreadable".to_owned()),
        ..Readout::default()
    }
}

/// Adds one login from an export row, or counts why not: it has no password, as notes and cards
/// don't, or no web address. Bitwarden lists several addresses in one field, and other schemes
/// (`android://`) aren't web logins.
fn login(
    out: &mut Readout<SavedLogin>,
    origin: &str,
    username: &str,
    password: &str,
    notes: &str,
    otpauth: &str,
) {
    if password.is_empty() {
        out.left.add("no_password", 1);
        return;
    }
    let origin = origin
        .split(',')
        .map(str::trim)
        .find(|candidate| {
            !candidate.is_empty()
                && match candidate.split_once("://") {
                    Some((scheme, _)) => {
                        scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https")
                    }
                    None => !candidate.contains(' '),
                }
        })
        .unwrap_or("");
    if origin.is_empty() {
        out.left.add("not_web", 1);
        return;
    }
    let origin = match origin.split_once("://") {
        Some((scheme, rest)) => format!("{}://{rest}", scheme.to_ascii_lowercase()),
        None => format!("https://{origin}"),
    };
    out.items.push(SavedLogin {
        origin,
        action_url: String::new(),
        username: username.trim().to_owned(),
        password: password.to_owned(),
        notes: notes.trim().to_owned(),
        otpauth: otpauth.trim().to_owned(),
        changed_ms: None,
    });
}

/// Parses a password manager's CSV export by its header: Apple Passwords and Safari
/// (`Title,URL,Username,Password,Notes,OTPAuth`), 1Password, Bitwarden (`login_uri`, `login_totp`),
/// Proton Pass, NordPass, Dashlane (`otpSecret`), LastPass (`extra`, `totp`), Chromium and Firefox.
pub fn parse_passwords_csv(text: &str) -> Readout<SavedLogin> {
    let rows = parse_csv(text);
    let Some(header) = rows.first() else {
        return unreadable();
    };
    let clean: Vec<String> = header
        .iter()
        .map(|h| h.trim().trim_start_matches('\u{feff}').to_ascii_lowercase())
        .collect();
    // Every column a name may go by, in order: a row takes the first that isn't empty.
    let cols = |names: &[&str]| -> Vec<usize> {
        names
            .iter()
            .filter_map(|n| clean.iter().position(|h| h == n))
            .collect()
    };
    let url = cols(&["url", "website", "login_uri", "origin", "uri"]);
    let user = cols(&[
        "username",
        "login_username",
        "login",
        "email",
        "user",
        "username2",
    ]);
    let pass = cols(&["password", "login_password"]);
    let notes = cols(&["notes", "note", "extra", "comments"]);
    let otp = cols(&[
        "otpauth",
        "totp",
        "login_totp",
        "otp",
        "otpsecret",
        "otp_secret",
    ]);
    if url.is_empty() || pass.is_empty() {
        return unreadable();
    }
    let mut out = Readout::default();
    for row in &rows[1..] {
        // A blank line.
        if row.iter().all(String::is_empty) {
            continue;
        }
        let pick = |idx: &[usize]| {
            idx.iter()
                .filter_map(|&i| row.get(i))
                .find(|v| !v.trim().is_empty())
                .map_or("", String::as_str)
        };
        login(
            &mut out,
            pick(&url),
            pick(&user),
            pick(&pass),
            pick(&notes),
            pick(&otp),
        );
    }
    out
}

fn list(v: Option<&Value>) -> impl Iterator<Item = &Value> + Clone {
    v.and_then(Value::as_array).into_iter().flatten()
}

fn text(v: Option<&Value>) -> &str {
    v.and_then(|v| v.get("value").unwrap_or(v).as_str())
        .unwrap_or("")
}

/// Parses a JSON password export: FIDO Credential Exchange (Apple Passwords), Bitwarden
/// (`items[].login`) and Proton Pass (`vaults.*.items[].data`).
pub fn parse_credential_exchange_json(text_in: &str) -> Readout<SavedLogin> {
    serde_json::from_str::<Value>(text_in).map_or_else(|_| unreadable(), |json| json_logins(&json))
}

/// What a JSON password export keeps its logins under.
const LOGIN_LISTS: [&str; 3] = ["accounts", "items", "vaults"];

fn json_logins(val: &Value) -> Readout<SavedLogin> {
    let mut out = Readout::default();
    let vaults = val.get("vaults").and_then(Value::as_object);
    for item in vaults
        .into_iter()
        .flat_map(|m| m.values())
        .flat_map(|v| list(v.get("items")))
    {
        let (data, content) = (&item["data"], &item["data"]["content"]);
        let user = ["itemUsername", "username", "itemEmail", "email"]
            .iter()
            .map(|k| text(content.get(*k)))
            .find(|u| !u.is_empty())
            .unwrap_or("");
        let url = text(list(content.get("urls")).next());
        let note = text(data.pointer("/metadata/note"));
        login(
            &mut out,
            url,
            user,
            text(content.get("password")),
            note,
            text(content.get("totpUri")),
        );
    }
    let items = list(val.get("accounts"))
        .flat_map(|a| list(a.get("items")))
        .chain(list(val.get("items")));
    for item in items {
        if let Some(l) = item.get("login") {
            let url = list(l.get("uris"))
                .map(|u| text(u.get("uri")))
                .find(|u| !u.is_empty() && !u.starts_with("android://") && !u.starts_with("ios://"))
                .unwrap_or("");
            let (user, pass) = (text(l.get("username")), text(l.get("password")));
            login(
                &mut out,
                url,
                user,
                pass,
                text(item.get("notes")),
                text(l.get("totp")),
            );
            continue;
        }
        // Brigadier Vault's own JSON export format (`url`, `username`, `password`, `notes`, `otpauth`).
        if item.get("credentials").is_none() && item.get("password").is_some() {
            let url = text(item.get("url"));
            login(
                &mut out,
                url,
                text(item.get("username")),
                text(item.get("password")),
                text(item.get("notes")),
                text(item.get("otpauth")),
            );
            continue;
        }
        let creds = list(item.get("credentials"));
        let of = |kind: &str| {
            creds
                .clone()
                .find(|c| c.get("type").and_then(Value::as_str) == Some(kind))
        };
        let note = of("note").map_or("", |n| text(n.get("content")));
        let otp = of("totp").and_then(|t| {
            let secret = text(t.get("secret"));
            if secret.is_empty() {
                return None;
            }
            let num = |k: &str, d: u64| t.get(k).and_then(Value::as_u64).unwrap_or(d);
            let alg = t.get("algorithm").and_then(Value::as_str).unwrap_or("sha1");
            Some(format!(
                "otpauth://totp/?secret={secret}&period={}&digits={}&algorithm={}",
                num("period", 30),
                num("digits", 6),
                alg.to_ascii_uppercase()
            ))
        });
        let url = text(item.pointer("/scope/urls/0"));
        // A passkey, note or card.
        if of("basic-auth").is_none() {
            out.left.add("no_password", 1);
        }
        for cred in creds
            .clone()
            .filter(|c| c.get("type").and_then(Value::as_str) == Some("basic-auth"))
        {
            let origin = [text(list(cred.get("urls")).next()), url]
                .into_iter()
                .find(|o| !o.is_empty())
                .unwrap_or("");
            let (user, pass) = (text(cred.get("username")), text(cred.get("password")));
            login(
                &mut out,
                origin,
                user,
                pass,
                note,
                otp.as_deref().unwrap_or(""),
            );
        }
    }
    out
}

/// RFC 4180 CSV parser supporting quoted fields and escaped `""`.
fn parse_csv(text: &str) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut chars = text.chars().peekable();
    let mut in_quotes = false;
    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(c);
            }
        } else {
            match c {
                '"' if field.is_empty() => in_quotes = true,
                ',' => {
                    row.push(std::mem::take(&mut field));
                }
                '\r' => {
                    if chars.peek() == Some(&'\n') {
                        chars.next();
                    }
                    row.push(std::mem::take(&mut field));
                    rows.push(std::mem::take(&mut row));
                }
                '\n' => {
                    row.push(std::mem::take(&mut field));
                    rows.push(std::mem::take(&mut row));
                }
                other => field.push(other),
            }
        }
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        rows.push(row);
    }
    rows
}
