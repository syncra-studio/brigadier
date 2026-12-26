//! Chromium history, bookmarks and saved passwords (`History`, `Bookmarks`, `Login Data`).
//!
//! Someone signed in to the browser can have two stores of bookmarks and of passwords: this
//! device's own, and their account's.

use std::cmp::Reverse;
use std::path::Path;

use rusqlite::types::ValueRef;
use serde_json::Value;

use super::{Opened, open_sealed};
use crate::sqlite::{columns, each_row, io_error, open_copy, text};
use crate::{
    Bookmark, ChromiumKeys, Error, HistoryEntry, LeftOut, Passwords, Readout, SavedLogin,
    WEBKIT_EPOCH_OFFSET_SECS,
};

/// Converts a Chromium WebKit microsecond timestamp (since 1601-01-01) to Unix milliseconds.
pub(crate) fn webkit_to_unix_ms(usec: i64) -> Option<i64> {
    if usec <= 0 {
        return None;
    }
    let ms = usec.div_euclid(1_000) - WEBKIT_EPOCH_OFFSET_SECS * 1_000;
    (ms > 0).then_some(ms)
}

fn is_web(url: &str) -> bool {
    url.starts_with("http://") || url.starts_with("https://")
}

/// A visit counter as Chromium keeps it.
fn count(row: &rusqlite::Row<'_>, index: usize) -> rusqlite::Result<u32> {
    let count = row.get::<_, Option<i64>>(index)?.unwrap_or(0).max(0);
    Ok(u32::try_from(count).unwrap_or(u32::MAX))
}

/// What the device's and the account's store hold together. One that fails while the other reads
/// gives the second value, why; a missing one just adds nothing. No key fails both: it opens either.
pub(crate) fn both<T: Default>(
    device: Result<T, Error>,
    account: Result<T, Error>,
    join: impl FnOnce(&mut T, T),
) -> Result<(T, Option<String>), Error> {
    match (device, account) {
        (Ok(mut all), Ok(more)) => {
            join(&mut all, more);
            Ok((all, None))
        }
        (Err(err @ Error::Secret(_)), _) | (_, Err(err @ Error::Secret(_))) => Err(err),
        (Ok(only), Err(Error::NotFound(_))) | (Err(Error::NotFound(_)), Ok(only)) => {
            Ok((only, None))
        }
        (Err(Error::NotFound(_)), Err(Error::NotFound(_))) => Ok((T::default(), None)),
        (Ok(only), Err(err)) | (Err(err), Ok(only)) => {
            tracing::warn!("one of the profile's two stores couldn't be read: {err}");
            let why = match err {
                Error::PermissionDenied(_) => "needs_full_disk_access",
                Error::Locked(_) => "browser_running",
                _ => "unreadable",
            };
            Ok((only, Some(why.to_owned())))
        }
        (Err(Error::NotFound(_)), Err(err)) | (Err(err), Err(_)) => Err(err),
    }
}

/// Reads browsing history from Chromium's `History` database, newest first.
pub(crate) fn read_history(dir: &Path, limit: usize) -> Result<Readout<HistoryEntry>, Error> {
    let conn = open_copy(&dir.join("History"))?;
    let cols = columns(&conn, "urls")?;
    if !cols.contains("url") {
        return Err(Error::Format("no Chromium urls table".to_owned()));
    }
    let pick = |name: &'static str, fallback: &'static str| {
        if cols.contains(name) { name } else { fallback }
    };
    let sql = format!(
        "SELECT url, {}, {}, {}, {}, {} FROM urls",
        pick("title", "''"),
        pick("visit_count", "1"),
        pick("typed_count", "0"),
        pick("last_visit_time", "0"),
        pick("hidden", "0"),
    );
    let mut out = Readout::default();
    let items = &mut out.items;
    each_row(&conn, &sql, &mut out.left, |row, left| {
        let url: String = row.get(0)?;
        if !is_web(&url) {
            left.add("not_web", 1);
            return Ok(());
        }
        // What the browser itself never suggests, such as frames and redirects.
        if row.get::<_, Option<i64>>(5)?.unwrap_or(0) != 0 {
            left.add("hidden", 1);
            return Ok(());
        }
        let last_visit: i64 = row.get::<_, Option<i64>>(4)?.unwrap_or(0);
        items.push(HistoryEntry {
            url,
            title: text(row, 1)?,
            visit_count: count(row, 2)?.max(1),
            typed_count: count(row, 3)?,
            last_visit_ms: webkit_to_unix_ms(last_visit).unwrap_or(0),
        });
        Ok(())
    })?;
    items.sort_by_key(|entry| Reverse(entry.last_visit_ms));
    let over = items.len().saturating_sub(limit);
    items.truncate(limit);
    out.left.add("over_limit", over);
    Ok(out)
}

/// Reads Chromium's JSON `Bookmarks` files across bookmark bar, other bookmarks and synced folders.
pub(crate) fn read_bookmarks(dir: &Path) -> Result<Readout<Bookmark>, Error> {
    let (mut out, error) = both(
        read_bookmarks_file(dir, "Bookmarks"),
        read_bookmarks_file(dir, "AccountBookmarks"),
        |all, more: Readout<Bookmark>| {
            all.items.extend(more.items);
            all.left.merge(&more.left);
        },
    )?;
    out.error = error;
    Ok(out)
}

fn read_bookmarks_file(dir: &Path, name: &str) -> Result<Readout<Bookmark>, Error> {
    let path = dir.join(name);
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        // Chromium can keep only an encrypted copy (components/bookmarks/common).
        // shortcut: reported, not opened. Pass the keys here once a browser drops the plain file.
        Err(err)
            if err.kind() == std::io::ErrorKind::NotFound
                && dir.join(format!("Encrypted{name}2")).exists() =>
        {
            return Err(Error::NotReadable("bookmarks kept only encrypted"));
        }
        Err(err) => return Err(io_error(&path, err)),
    };
    let json: Value = serde_json::from_slice(&bytes)
        .map_err(|err| Error::Format(format!("{name} JSON: {err}")))?;
    let roots = json
        .get("roots")
        .and_then(Value::as_object)
        .ok_or_else(|| Error::Format(format!("{name} has no roots")))?;
    let mut out = Readout::default();
    let is_folder = |node: &Value| node.get("children").is_some();
    // Opera keeps folders of its own one level down, in `custom_root`.
    let nested = roots
        .values()
        .filter(|node| !is_folder(node))
        .filter_map(Value::as_object)
        .flatten();
    // Only folders: older files keep sync's own strings beside them.
    for (root_key, node) in roots
        .iter()
        .chain(nested)
        .filter(|(_, node)| is_folder(node))
    {
        let folder = node
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(root_key);
        let left_as = match root_key.as_str() {
            // Vivaldi's and Opera's deleted bookmarks.
            "trash" => Some("deleted"),
            // Edge's own for its workspaces, not among the user's bookmarks.
            "workspaces_v2" => Some("hidden"),
            _ => None,
        };
        if let Some(why) = left_as {
            let mut skipped = Readout::default();
            collect_bookmarks(node, folder, &mut skipped);
            out.left
                .add(why, skipped.items.len() + skipped.left.total());
            continue;
        }
        collect_bookmarks(node, folder, &mut out);
    }
    Ok(out)
}

fn collect_bookmarks(node: &Value, folder: &str, out: &mut Readout<Bookmark>) {
    let text = |key: &str| node.get(key).and_then(Value::as_str);
    let children = node.get("children").and_then(Value::as_array);
    if text("type") == Some("url") || children.is_none() {
        let Some(url) = text("url") else {
            out.left.add("malformed", 1);
            return;
        };
        if !is_web(url) {
            out.left.add("not_web", 1);
            return;
        }
        out.items.push(Bookmark {
            title: text("name").unwrap_or(url).to_owned(),
            url: url.to_owned(),
            folder: folder.to_owned(),
            added_ms: text("date_added")
                .and_then(|s| s.parse::<i64>().ok())
                .and_then(webkit_to_unix_ms),
        });
        return;
    }
    let next_folder = match text("name") {
        Some(name) if !name.is_empty() && name != folder => {
            if folder.is_empty() {
                name.to_owned()
            } else {
                format!("{folder} / {name}")
            }
        }
        _ => folder.to_owned(),
    };
    for child in children.into_iter().flatten() {
        collect_bookmarks(child, &next_folder, out);
    }
}

/// Reads and decrypts saved logins from Chromium's `Login Data` and `Login Data For Account` stores.
pub(crate) fn read_passwords(dir: &Path, keys: &ChromiumKeys) -> Result<Passwords, Error> {
    let (mut out, error) = both(
        read_passwords_file(&dir.join("Login Data"), keys),
        read_passwords_file(&dir.join("Login Data For Account"), keys),
        |all, more: Passwords| {
            all.logins.extend(more.logins);
            all.left.merge(&more.left);
        },
    )?;
    out.error = error;
    Ok(out)
}

fn read_passwords_file(path: &Path, keys: &ChromiumKeys) -> Result<Passwords, Error> {
    let conn = open_copy(path)?;
    let cols = columns(&conn, "logins")?;
    if !cols.contains("origin_url") || !cols.contains("password_value") {
        return Err(Error::Format("no Chromium logins table".to_owned()));
    }
    let pick = |name: &'static str, fallback: &'static str| {
        if cols.contains(name) { name } else { fallback }
    };
    let note = if columns(&conn, "password_notes")?.contains("parent_id") {
        "(SELECT value FROM password_notes WHERE parent_id = logins.id LIMIT 1)"
    } else {
        "NULL"
    };
    let sql = format!(
        "SELECT origin_url, {}, {}, {}, password_value, {}, {}, {}, {note} FROM logins",
        pick("signon_realm", "''"),
        pick("action_url", "''"),
        pick("username_value", "''"),
        pick("blacklisted_by_user", "0"),
        pick("date_password_modified", "0"),
        pick("date_created", "0"),
    );
    let open = |sealed: &[u8]| open_sealed(sealed, keys, &|bytes| String::from_utf8(bytes).ok());
    // Chromium seals notes into a text column, passwords into a blob.
    let sealed_bytes = |row: &rusqlite::Row<'_>, index| -> rusqlite::Result<Vec<u8>> {
        Ok(match row.get_ref(index)? {
            ValueRef::Null => Vec::new(),
            value => value.as_bytes()?.to_vec(),
        })
    };
    let mut left = LeftOut::default();
    let mut out = Passwords::default();
    each_row(&conn, &sql, &mut left, |row, left| {
        // A site the user told the browser never to save for.
        if row.get::<_, Option<i64>>(5)?.unwrap_or(0) != 0 {
            left.add("never_saved", 1);
            return Ok(());
        }
        // A login saved without its page still has the site it is for.
        let Some(origin) = [text(row, 0)?, text(row, 1)?]
            .into_iter()
            .find(|url| is_web(url))
        else {
            left.add("not_web", 1);
            return Ok(());
        };
        let sealed = sealed_bytes(row, 4)?;
        let password = if sealed.is_empty() {
            Opened::Value(String::new())
        } else {
            open(&sealed)
        };
        let password = match password {
            Opened::Value(password) if !password.is_empty() => password,
            // "Sign in with" entries have none.
            Opened::Value(_) => {
                left.add("no_password", 1);
                return Ok(());
            }
            Opened::Locked => {
                left.add("locked_to_browser", 1);
                return Ok(());
            }
            Opened::Unreadable => {
                left.add("unreadable", 1);
                return Ok(());
            }
        };
        let changed: i64 = row.get::<_, Option<i64>>(6)?.unwrap_or(0);
        let created: i64 = row.get::<_, Option<i64>>(7)?.unwrap_or(0);
        let sealed_note = sealed_bytes(row, 8)?;
        let notes = match open(&sealed_note) {
            Opened::Value(notes) => notes,
            _ => {
                if !sealed_note.is_empty() {
                    left.add("note_unreadable", 1);
                }
                String::new()
            }
        };
        out.logins.push(SavedLogin {
            origin,
            action_url: text(row, 2)?,
            username: row.get::<_, Option<String>>(3)?.unwrap_or_default(),
            password,
            notes,
            otpauth: String::new(),
            changed_ms: webkit_to_unix_ms(changed).or_else(|| webkit_to_unix_ms(created)),
        });
        Ok(())
    })?;
    out.left = left;
    Ok(out)
}
