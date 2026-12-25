//! Chromium history, bookmarks and saved passwords (`History`, `Bookmarks`, `Login Data`).

use std::path::Path;

use serde_json::Value;

use super::{Opened, open_sealed};
use crate::sqlite::{columns, io_error, open_copy};
use crate::{
    Bookmark, ChromiumKeys, Error, HistoryEntry, Passwords, SavedLogin, WEBKIT_EPOCH_OFFSET_SECS,
};

/// Converts a Chromium WebKit microsecond timestamp (since 1601-01-01) to Unix milliseconds.
pub(crate) fn webkit_to_unix_ms(usec: i64) -> Option<i64> {
    if usec <= 0 {
        return None;
    }
    let ms = usec.div_euclid(1_000) - WEBKIT_EPOCH_OFFSET_SECS * 1_000;
    (ms > 0).then_some(ms)
}

/// Reads the most recent browsing history entries from Chromium's `History` database.
pub(crate) fn read_history(dir: &Path, limit: usize) -> Result<Vec<HistoryEntry>, Error> {
    let conn = open_copy(&dir.join("History"))?;
    let cols = columns(&conn, "urls")?;
    if !cols.contains("url") {
        return Err(Error::Format("no Chromium urls table".to_owned()));
    }
    let title_col = if cols.contains("title") {
        "title"
    } else {
        "''"
    };
    let visits_col = if cols.contains("visit_count") {
        "visit_count"
    } else {
        "1"
    };
    let time_col = if cols.contains("last_visit_time") {
        "last_visit_time"
    } else {
        "0"
    };
    let sql = format!(
        "SELECT url, {title_col}, {visits_col}, {time_col} FROM urls
         WHERE url LIKE 'http://%' OR url LIKE 'https://%'
         ORDER BY {time_col} DESC LIMIT ?1"
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([i64::try_from(limit).unwrap_or(2000)])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let url: String = row.get(0)?;
        let title: String = row.get::<_, Option<String>>(1)?.unwrap_or_default();
        let visits: i64 = row.get::<_, Option<i64>>(2)?.unwrap_or(1);
        let raw_time: i64 = row.get::<_, Option<i64>>(3)?.unwrap_or(0);
        out.push(HistoryEntry {
            url,
            title,
            visit_count: u32::try_from(visits.max(1)).unwrap_or(1),
            typed_count: 0,
            last_visit_ms: webkit_to_unix_ms(raw_time).unwrap_or(0),
        });
    }
    Ok(out)
}

/// Reads Chromium's JSON `Bookmarks` file across bookmark bar, other bookmarks and synced folders.
pub(crate) fn read_bookmarks(dir: &Path) -> Result<Vec<Bookmark>, Error> {
    let path = dir.join("Bookmarks");
    let bytes = std::fs::read(&path).map_err(|err| io_error(&path, err))?;
    let json: Value = serde_json::from_slice(&bytes)
        .map_err(|err| Error::Format(format!("Bookmarks JSON: {err}")))?;
    let mut out = Vec::new();
    let Some(roots) = json.get("roots").and_then(Value::as_object) else {
        return Ok(out);
    };
    for (root_key, node) in roots {
        let folder = node
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(root_key);
        collect_bookmarks(node, folder, &mut out);
    }
    Ok(out)
}

fn collect_bookmarks(node: &Value, folder: &str, out: &mut Vec<Bookmark>) {
    let kind = node.get("type").and_then(Value::as_str).unwrap_or("");
    if kind == "url" {
        if let Some(url) = node
            .get("url")
            .and_then(Value::as_str)
            .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
        {
            let title = node
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or(url)
                .to_owned();
            let added_ms = node
                .get("date_added")
                .and_then(Value::as_str)
                .and_then(|s| s.parse::<i64>().ok())
                .and_then(webkit_to_unix_ms);
            out.push(Bookmark {
                title,
                url: url.to_owned(),
                folder: folder.to_owned(),
                added_ms,
            });
        }
        return;
    }
    let next_folder = match node.get("name").and_then(Value::as_str) {
        Some(name) if !name.is_empty() && name != folder => {
            if folder.is_empty() {
                name.to_owned()
            } else {
                format!("{folder} / {name}")
            }
        }
        _ => folder.to_owned(),
    };
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            collect_bookmarks(child, &next_folder, out);
        }
    }
}

/// Reads and decrypts saved logins from Chromium's `Login Data` and `Login Data For Account` stores.
pub(crate) fn read_passwords(dir: &Path, keys: &ChromiumKeys) -> Result<Passwords, Error> {
    let mut out = Passwords::default();
    let mut read_any = false;
    let mut last_err: Option<Error> = None;
    for filename in ["Login Data", "Login Data For Account"] {
        let path = dir.join(filename);
        match read_passwords_file(&path, keys) {
            Ok(pw) => {
                read_any = true;
                out.logins.extend(pw.logins);
                out.left.merge(&pw.left);
            }
            Err(Error::NotFound(_)) => {}
            Err(err) => last_err = Some(err),
        }
    }
    if !read_any && let Some(err) = last_err {
        return Err(err);
    }
    Ok(out)
}

fn read_passwords_file(path: &Path, keys: &ChromiumKeys) -> Result<Passwords, Error> {
    let conn = open_copy(path)?;
    let cols = columns(&conn, "logins")?;
    if !cols.contains("origin_url") || !cols.contains("password_value") {
        return Err(Error::Format("no Chromium logins table".to_owned()));
    }
    let action_col = if cols.contains("action_url") {
        "action_url"
    } else {
        "''"
    };
    let user_col = if cols.contains("username_value") {
        "username_value"
    } else {
        "''"
    };
    let block_filter = if cols.contains("blacklisted_by_user") {
        "WHERE COALESCE(blacklisted_by_user, 0) = 0"
    } else {
        ""
    };
    let sql = format!(
        "SELECT origin_url, {action_col}, {user_col}, password_value FROM logins {block_filter}"
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let mut out = Passwords::default();
    while let Some(row) = rows.next()? {
        let origin: String = row.get::<_, Option<String>>(0)?.unwrap_or_default();
        if !(origin.starts_with("http://") || origin.starts_with("https://")) {
            continue;
        }
        let action_url: String = row.get::<_, Option<String>>(1)?.unwrap_or_default();
        let username: String = row.get::<_, Option<String>>(2)?.unwrap_or_default();
        let sealed: Vec<u8> = row.get::<_, Option<Vec<u8>>>(3)?.unwrap_or_default();
        if sealed.is_empty() {
            continue;
        }
        let password = match open_sealed(&sealed, keys, &|bytes| String::from_utf8(bytes).ok()) {
            Opened::Value(p) if !p.is_empty() => p,
            Opened::Value(_) => continue,
            Opened::Unreadable => {
                out.left.add("unreadable", 1);
                continue;
            }
        };
        out.logins.push(SavedLogin {
            origin,
            action_url,
            username,
            password,
            notes: String::new(),
            otpauth: String::new(),
            changed_ms: None,
        });
    }
    Ok(out)
}
