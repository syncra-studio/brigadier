//! Firefox and the browsers built on it: cookies, history and bookmarks. Their profiles are found in
//! [`discovery`], and saved passwords read in [`passwords`].

mod discovery;
mod passwords;

use std::cmp::Reverse;
use std::collections::HashMap;
use std::path::Path;

pub(crate) use discovery::{discover, is_known_key};
pub(crate) use passwords::read as read_passwords;

use crate::sqlite::{columns, each_row, open_copy, text};
use crate::{Bookmark, Cookie, Cookies, Error, HistoryEntry, LeftOut, Readout, SameSite, is_web};

/// Reads the cookies in `cookies.sqlite`, which Firefox doesn't encrypt.
pub(crate) fn read_cookies(dir: &Path, now_unix: i64) -> Result<Cookies, Error> {
    let conn = open_copy(&dir.join("cookies.sqlite"))?;
    let cols = columns(&conn, "moz_cookies")?;
    if !cols.contains("host") || !cols.contains("name") {
        return Err(Error::Format("no Firefox moz_cookies table".to_owned()));
    }
    let pick = |name: &'static str, fallback: &'static str| {
        if cols.contains(name) { name } else { fallback }
    };
    let sql = format!(
        "SELECT host, name, value, path, expiry, isSecure, isHttpOnly, {}, {}, {} FROM moz_cookies",
        pick("sameSite", "-1"),
        pick("originAttributes", "''"),
        pick("schemeMap", "0"),
    );
    let mut out = Cookies::default();
    let mut left = LeftOut::default();
    each_row(&conn, &sql, &mut left, |row, left| {
        let number = |index| row.get::<_, Option<i64>>(index);
        let host: String = row.get(0)?;
        // What sets a cookie apart from the site's ordinary one, such as `^userContextId=2`.
        let apart = text(row, 8)?;
        if apart.contains("partitionKey=") || apart.contains("firstPartyDomain=") {
            out.partitioned += 1;
            return Ok(());
        }
        if !apart.is_empty() {
            left.add("container", 1);
            return Ok(());
        }
        let name: String = row.get(1)?;
        if crate::is_bound_auth_cookie(&host, &name) {
            out.skipped_bound += 1;
            return Ok(());
        }
        // Newer versions store milliseconds, older ones seconds.
        let expires_unix = match number(4)?.unwrap_or(0) {
            ..=0 => None,
            ms @ 1_000_000_000_001.. => Some(ms / 1_000),
            secs => Some(secs),
        };
        if expires_unix.is_some_and(|at| at < now_unix) {
            out.expired += 1;
            return Ok(());
        }
        out.cookies.push(Cookie {
            name,
            value: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
            host_only: !host.starts_with('.'),
            domain: host,
            path: row
                .get::<_, Option<String>>(3)?
                .unwrap_or_else(|| "/".to_owned()),
            expires_unix,
            secure: number(5)?.unwrap_or(0) != 0,
            http_only: number(6)?.unwrap_or(0) != 0,
            same_site: match number(7)? {
                Some(0) => Some(SameSite::None),
                Some(1) => Some(SameSite::Lax),
                Some(2) => Some(SameSite::Strict),
                _ => None,
            },
            // A set of the schemes that set it: 1 is http, 2 https.
            source_insecure: number(9)? == Some(1),
        });
        Ok(())
    })?;
    out.left = left;
    Ok(out)
}

pub(crate) fn count_cookies(dir: &Path) -> Result<usize, Error> {
    let conn = open_copy(&dir.join("cookies.sqlite"))?;
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM moz_cookies", [], |row| row.get(0))?;
    Ok(usize::try_from(count).unwrap_or(0))
}

/// Reads the pages the user visited, newest first. `places.sqlite` lists every address Firefox
/// knows, so one without a visit is a bookmark and no part of the history.
pub(crate) fn read_history(dir: &Path, limit: usize) -> Result<Readout<HistoryEntry>, Error> {
    let conn = open_copy(&dir.join("places.sqlite"))?;
    let mut out = Readout::default();
    let items = &mut out.items;
    each_row(
        &conn,
        "SELECT url, title, visit_count, typed, last_visit_date, hidden FROM moz_places
         WHERE last_visit_date IS NOT NULL",
        &mut out.left,
        |row, left| {
            let number = |index| row.get::<_, Option<i64>>(index);
            let url: String = row.get(0)?;
            if !is_web(&url) {
                left.add("not_web", 1);
                return Ok(());
            }
            // Frames and redirects, which Firefox itself doesn't list.
            if number(5)?.unwrap_or(0) != 0 {
                left.add("hidden", 1);
                return Ok(());
            }
            let count = |n: Option<i64>| u32::try_from(n.unwrap_or(0).max(0)).unwrap_or(u32::MAX);
            items.push(HistoryEntry {
                url,
                title: text(row, 1)?,
                visit_count: count(number(2)?).max(1),
                typed_count: count(number(3)?),
                last_visit_ms: (row.get::<_, i64>(4)? / 1_000).max(0),
            });
            Ok(())
        },
    )?;
    items.sort_by_key(|entry| Reverse(entry.last_visit_ms));
    let over = items.len().saturating_sub(limit);
    items.truncate(limit);
    out.left.add("over_limit", over);
    Ok(out)
}

/// A bookmark folder: the one it's in, and its name.
type Folders = HashMap<i64, (i64, String)>;

/// Reads the bookmarks with the folders they're in.
pub(crate) fn read_bookmarks(dir: &Path) -> Result<Readout<Bookmark>, Error> {
    let conn = open_copy(&dir.join("places.sqlite"))?;
    let mut out = Readout::default();
    let mut folders = Folders::new();
    let mut tags = None;
    each_row(
        &conn,
        "SELECT id, parent, title, guid FROM moz_bookmarks WHERE type = 2",
        &mut LeftOut::default(),
        |row, _| {
            let id: i64 = row.get(0)?;
            let guid = text(row, 3)?;
            let name = match guid.as_str() {
                "root________" => String::new(),
                "toolbar_____" => "Bookmarks Toolbar".to_owned(),
                "menu________" => "Bookmarks Menu".to_owned(),
                "unfiled_____" => "Other Bookmarks".to_owned(),
                "mobile______" => "Mobile Bookmarks".to_owned(),
                _ => text(row, 2)?,
            };
            if guid == "tags________" {
                tags = Some(id);
            }
            folders.insert(id, (row.get::<_, Option<i64>>(1)?.unwrap_or(0), name));
            Ok(())
        },
    )?;
    let items = &mut out.items;
    each_row(
        &conn,
        "SELECT b.parent, b.title, p.title, p.url, b.dateAdded
         FROM moz_bookmarks b LEFT JOIN moz_places p ON b.fk = p.id
         WHERE b.type = 1",
        &mut out.left,
        |row, left| {
            let parent: i64 = row.get(0)?;
            // Tagging a page adds a row of its own in the tag's folder, beside its bookmark.
            if tags.is_some() && folders.get(&parent).map(|(above, _)| *above) == tags {
                return Ok(());
            }
            let url: String = row.get(3)?;
            if !is_web(&url) {
                left.add("not_web", 1);
                return Ok(());
            }
            let title = [text(row, 1)?, text(row, 2)?]
                .into_iter()
                .find(|title| !title.is_empty())
                .unwrap_or_else(|| url.clone());
            let added = row.get::<_, Option<i64>>(4)?.filter(|usec| *usec > 0);
            items.push(Bookmark {
                title,
                url,
                folder: folder_path(&folders, parent),
                added_ms: added.map(|usec| usec / 1_000),
            });
            Ok(())
        },
    )?;
    Ok(out)
}

/// Every folder from the top down to `folder`, as `A / B`.
fn folder_path(folders: &Folders, folder: i64) -> String {
    let mut names = Vec::new();
    let mut at = folder;
    while let Some((above, name)) = folders.get(&at) {
        // A broken file can put a folder inside itself.
        if names.len() > folders.len() {
            break;
        }
        names.push(name.as_str());
        at = *above;
    }
    names.retain(|name| !name.is_empty());
    names.reverse();
    names.join(" / ")
}
