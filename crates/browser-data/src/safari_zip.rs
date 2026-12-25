//! Safari export ZIP (`File › Export Browsing Data to File…`) and Apple Passwords CSV /
//! Credential Exchange JSON parsing.

use std::path::Path;

use serde_json::Value;

use crate::sqlite::io_error;
use crate::{Bookmark, Error, HistoryEntry, SafariArchive, SavedLogin};

/// Cap decompressed ZIP entries to prevent zip bombs (64 MB per file).
const MAX_ENTRY_BYTES: usize = 64 * 1024 * 1024;

/// Parses a Safari `Export Browsing Data to File…` ZIP archive from disk.
pub fn read_safari_zip(path: &Path) -> Result<SafariArchive, Error> {
    let data = std::fs::read(path).map_err(|err| io_error(path, err))?;
    parse_safari_zip_bytes(&data)
}

/// Parses a Safari export ZIP archive in memory.
pub fn parse_safari_zip_bytes(data: &[u8]) -> Result<SafariArchive, Error> {
    let entries = extract_zip(data)?;
    let mut archive = SafariArchive::default();
    for (name, content) in entries {
        let lower = name.to_ascii_lowercase();
        if lower.contains("__macosx/") {
            continue;
        }
        if lower.ends_with("history.json") {
            if let Ok(text) = std::str::from_utf8(&content) {
                archive
                    .history
                    .items
                    .extend(parse_safari_history_json(text));
            }
        } else if lower.ends_with("bookmarks.html") {
            if let Ok(text) = std::str::from_utf8(&content) {
                archive.bookmarks.items.extend(parse_bookmarks_html(text));
            }
        } else if lower.ends_with(".csv") && lower.contains("password") {
            if let Ok(text) = std::str::from_utf8(&content) {
                archive.logins.items.extend(parse_passwords_csv(text));
            }
        } else if lower.ends_with(".json")
            && lower.contains("password")
            && let Ok(text) = std::str::from_utf8(&content)
        {
            archive
                .logins
                .items
                .extend(parse_credential_exchange_json(text));
        }
    }
    Ok(archive)
}

/// One login from an export row; `None` without a web address or a password. Bitwarden lists
/// several addresses in one field, and other schemes (`android://`) aren't web logins.
fn login(
    origin: &str,
    username: &str,
    password: &str,
    notes: &str,
    otpauth: &str,
) -> Option<SavedLogin> {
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
    if origin.is_empty() || password.is_empty() {
        return None;
    }
    let origin = match origin.split_once("://") {
        Some((scheme, rest))
            if scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https") =>
        {
            format!("{}://{rest}", scheme.to_ascii_lowercase())
        }
        Some(_) => return None,
        None => format!("https://{origin}"),
    };
    Some(SavedLogin {
        origin,
        action_url: String::new(),
        username: username.trim().to_owned(),
        password: password.to_owned(),
        notes: notes.trim().to_owned(),
        otpauth: otpauth.trim().to_owned(),
        changed_ms: None,
    })
}

/// Parses a password manager's CSV export by its header: Apple Passwords and Safari
/// (`Title,URL,Username,Password,Notes,OTPAuth`), 1Password, Bitwarden (`login_uri`, `login_totp`),
/// Proton Pass, NordPass, Dashlane (`otpSecret`), LastPass (`extra`, `totp`), Chromium and Firefox.
pub fn parse_passwords_csv(text: &str) -> Vec<SavedLogin> {
    let rows = parse_csv(text);
    let Some(header) = rows.first() else {
        return Vec::new();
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
        return Vec::new();
    }
    rows.iter()
        .skip(1)
        .filter_map(|row| {
            let pick = |idx: &[usize]| {
                idx.iter()
                    .filter_map(|&i| row.get(i))
                    .find(|v| !v.trim().is_empty())
                    .map_or("", String::as_str)
            };
            login(
                pick(&url),
                pick(&user),
                pick(&pass),
                pick(&notes),
                pick(&otp),
            )
        })
        .collect()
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
pub fn parse_credential_exchange_json(text_in: &str) -> Vec<SavedLogin> {
    let Ok(val) = serde_json::from_str::<Value>(text_in) else {
        return Vec::new();
    };
    let mut out = Vec::new();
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
        out.extend(login(
            url,
            user,
            text(content.get("password")),
            note,
            text(content.get("totpUri")),
        ));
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
            out.extend(login(
                url,
                user,
                pass,
                text(item.get("notes")),
                text(l.get("totp")),
            ));
            continue;
        }
        // Brigadier Vault's own JSON export format (`url`, `username`, `password`, `notes`, `otpauth`).
        if item.get("credentials").is_none() && item.get("password").is_some() {
            let url = text(item.get("url"));
            out.extend(login(
                url,
                text(item.get("username")),
                text(item.get("password")),
                text(item.get("notes")),
                text(item.get("otpauth")),
            ));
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
        for cred in creds
            .clone()
            .filter(|c| c.get("type").and_then(Value::as_str) == Some("basic-auth"))
        {
            let origin = [text(list(cred.get("urls")).next()), url]
                .into_iter()
                .find(|o| !o.is_empty())
                .unwrap_or("");
            let (user, pass) = (text(cred.get("username")), text(cred.get("password")));
            out.extend(login(
                origin,
                user,
                pass,
                note,
                otp.as_deref().unwrap_or(""),
            ));
        }
    }
    out
}

fn parse_safari_history_json(text: &str) -> Vec<HistoryEntry> {
    let Ok(val) = serde_json::from_str::<Value>(text) else {
        return Vec::new();
    };
    let Some(list) = val.get("history").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in list {
        let Some(url) = item
            .get("url")
            .and_then(Value::as_str)
            .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
        else {
            continue;
        };
        let title = item
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let visits = item.get("visit_count").and_then(Value::as_u64).unwrap_or(1) as u32;
        let last_visit_ms = item
            .get("time_usec")
            .and_then(Value::as_i64)
            .map(|u| u / 1_000)
            .unwrap_or(0);
        out.push(HistoryEntry {
            url: url.to_owned(),
            title,
            visit_count: visits.max(1),
            typed_count: 0,
            last_visit_ms,
        });
    }
    out
}

/// Minimal Netscape Bookmarks HTML parser (`<H3>Folder</H3>`, `<A HREF="..." ADD_DATE="...">Title</A>`).
fn parse_bookmarks_html(html: &str) -> Vec<Bookmark> {
    let mut out = Vec::new();
    let mut folders: Vec<String> = Vec::new();
    for line in html.lines() {
        let trimmed = line.trim();
        let upper = trimmed.to_ascii_uppercase();
        if upper.contains("</DL>") {
            folders.pop();
        }
        if let Some(h3) = upper.find("<H3")
            && let Some(gt) = trimmed[h3..].find('>')
            && let Some(end) = upper[h3 + gt + 1..].find("</H3>")
        {
            folders.push(decode_html(&trimmed[h3 + gt + 1..h3 + gt + 1 + end]));
        }
        if let Some(a) = upper.find("<A ")
            && let Some(gt) = trimmed[a..].find('>')
            && let Some(end) = upper[a + gt + 1..].find("</A>")
        {
            let attrs = &trimmed[a..a + gt];
            let Some(href) = extract_attr(attrs, "HREF") else {
                continue;
            };
            if !(href.starts_with("http://") || href.starts_with("https://")) {
                continue;
            }
            let title = decode_html(&trimmed[a + gt + 1..a + gt + 1 + end]);
            let added_ms = extract_attr(attrs, "ADD_DATE")
                .and_then(|s| s.parse::<i64>().ok())
                .map(|secs| secs * 1_000);
            out.push(Bookmark {
                title,
                url: href,
                folder: folders.last().cloned().unwrap_or_default(),
                added_ms,
            });
        }
    }
    out
}

fn extract_attr(attrs: &str, name: &str) -> Option<String> {
    let upper = attrs.to_ascii_uppercase();
    let needle = format!("{name}=\"");
    let start = upper.find(&needle)? + needle.len();
    let end = attrs[start..].find('"')?;
    Some(decode_html(&attrs[start..start + end]))
}

fn decode_html(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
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

/// Minimal PKZIP reader (Store=0 and Deflate=8) reading via the Central Directory.
fn extract_zip(data: &[u8]) -> Result<Vec<(String, Vec<u8>)>, Error> {
    let bad = |msg: &str| Error::Format(format!("Safari ZIP: {msg}"));
    // Find End of Central Directory (signature 0x06054b50) within last 64 KiB + 22 bytes.
    let search_start = data.len().saturating_sub(65_557);
    let eocd = (search_start..=data.len().saturating_sub(22))
        .rev()
        .find(|&i| data.get(i..i + 4) == Some(b"PK\x05\x06"))
        .ok_or_else(|| bad("not a ZIP archive"))?;
    let u16_le = |at: usize| -> Option<u16> {
        Some(u16::from_le_bytes(data.get(at..at + 2)?.try_into().ok()?))
    };
    let u32_le = |at: usize| -> Option<u32> {
        Some(u32::from_le_bytes(data.get(at..at + 4)?.try_into().ok()?))
    };
    let count = usize::from(u16_le(eocd + 10).ok_or_else(|| bad("truncated header"))?);
    let cd_offset = usize::try_from(u32_le(eocd + 16).ok_or_else(|| bad("truncated offset"))?)
        .map_err(|_| bad("offset overflow"))?;
    let mut pos = cd_offset;
    let mut out = Vec::new();
    for _ in 0..count {
        if data.get(pos..pos + 4) != Some(b"PK\x01\x02") {
            return Err(bad("invalid central directory entry"));
        }
        let method = u16_le(pos + 10).ok_or_else(|| bad("method"))?;
        let comp_size = usize::try_from(u32_le(pos + 20).ok_or_else(|| bad("comp size"))?)
            .map_err(|_| bad("size"))?;
        let uncomp_size = usize::try_from(u32_le(pos + 24).ok_or_else(|| bad("uncomp size"))?)
            .map_err(|_| bad("size"))?;
        let name_len = usize::from(u16_le(pos + 28).ok_or_else(|| bad("name len"))?);
        let extra_len = usize::from(u16_le(pos + 30).ok_or_else(|| bad("extra len"))?);
        let comment_len = usize::from(u16_le(pos + 32).ok_or_else(|| bad("comment len"))?);
        let local_offset = usize::try_from(u32_le(pos + 42).ok_or_else(|| bad("local offset"))?)
            .map_err(|_| bad("offset"))?;
        let name_bytes = data
            .get(pos + 46..pos + 46 + name_len)
            .ok_or_else(|| bad("name bounds"))?;
        let name = String::from_utf8_lossy(name_bytes).into_owned();
        pos += 46 + name_len + extra_len + comment_len;

        if name.ends_with('/') || uncomp_size > MAX_ENTRY_BYTES {
            continue;
        }
        if data.get(local_offset..local_offset + 4) != Some(b"PK\x03\x04") {
            continue;
        }
        let l_name_len = usize::from(u16_le(local_offset + 26).ok_or_else(|| bad("local name"))?);
        let l_extra_len = usize::from(u16_le(local_offset + 28).ok_or_else(|| bad("local extra"))?);
        let payload_start = local_offset + 30 + l_name_len + l_extra_len;
        let payload = data
            .get(payload_start..payload_start.saturating_add(comp_size))
            .ok_or_else(|| bad("entry payload bounds"))?;
        let content = match method {
            0 => payload.to_vec(),
            8 => miniz_oxide::inflate::decompress_to_vec_with_limit(payload, MAX_ENTRY_BYTES)
                .map_err(|_| bad("corrupt deflate stream"))?,
            _ => continue,
        };
        out.push((name, content));
    }
    Ok(out)
}
