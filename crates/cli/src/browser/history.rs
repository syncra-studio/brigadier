//! Per-profile browsing history and bookmarks in `browser.sqlite`, used for browser imports and
//! address-bar autocomplete suggestions.

use super::now;
use super::store::Store;
use brigadier_browser_data::{Bookmark, HistoryEntry};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::io;

/// Maximum history entries kept from one browser import.
pub(crate) const IMPORT_HISTORY_LIMIT: usize = 3_000;

/// The site icons kept per profile, the newest; each a small PNG of at most `ICON_MAX` bytes.
const ICONS_KEPT: i64 = 500;
const ICON_MAX: usize = 16 * 1024;

/// A site's key for its icon: the address's host, lowercase, without `www.`.
fn host_of(url: &str) -> String {
    let host = url
        .split_once("://")
        .map_or(url, |(_, rest)| rest)
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    host.strip_prefix("www.").map(str::to_owned).unwrap_or(host)
}

/// Adds each entry's site icon, where one is kept.
fn with_icons(store: &Store, items: &mut [Value]) {
    let Ok(mut stmt) = store
        .db
        .prepare_cached("SELECT icon FROM site_icons WHERE host = ?1")
    else {
        return;
    };
    for item in items {
        let Some(host) = item["url"].as_str().map(host_of) else {
            continue;
        };
        if let Ok(icon) = stmt.query_row([host], |row| row.get::<_, String>(0)) {
            item["icon"] = Value::String(icon);
        }
    }
}

/// Inserts imported history entries into `visits`, keeping the newest timestamp per URL.
pub(crate) fn import_history(store: &Store, entries: &[HistoryEntry]) -> io::Result<usize> {
    if entries.is_empty() {
        return Ok(0);
    }
    let sql = io::Error::other;
    let db = &store.db;
    let tx = db.unchecked_transaction().map_err(sql)?;
    let mut existing: HashSet<String> = {
        let mut stmt = tx.prepare("SELECT url FROM visits").map_err(sql)?;
        let iter = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(sql)?;
        iter.flatten().collect()
    };
    let mut added = 0usize;
    for entry in entries {
        if !(entry.url.starts_with("http://") || entry.url.starts_with("https://")) {
            continue;
        }
        if !existing.insert(entry.url.clone()) {
            let _ = tx.execute(
                "UPDATE visits SET title = CASE WHEN ?1 != '' THEN ?1 ELSE title END,
                                   at_ms = MAX(at_ms, ?2)
                 WHERE url = ?3",
                rusqlite::params![entry.title, entry.last_visit_ms, entry.url],
            );
            continue;
        }
        tx.execute(
            "INSERT INTO visits (url, title, at_ms, agent) VALUES (?1, ?2, ?3, 0)",
            rusqlite::params![entry.url, entry.title, entry.last_visit_ms],
        )
        .map_err(sql)?;
        added += 1;
    }
    tx.commit().map_err(sql)?;
    Ok(added)
}

/// Inserts imported bookmarks into `bookmarks`, updating title/folder if already present.
pub(crate) fn import_bookmarks(store: &Store, bookmarks: &[Bookmark]) -> io::Result<usize> {
    if bookmarks.is_empty() {
        return Ok(0);
    }
    let sql = io::Error::other;
    let db = &store.db;
    let tx = db.unchecked_transaction().map_err(sql)?;
    let mut added = 0usize;
    for b in bookmarks {
        if !(b.url.starts_with("http://") || b.url.starts_with("https://")) {
            continue;
        }
        tx.execute(
            "INSERT INTO bookmarks (url, title, folder, added_ms) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (url) DO UPDATE SET
               title = CASE WHEN excluded.title != '' THEN excluded.title ELSE bookmarks.title END,
               folder = CASE WHEN excluded.folder != '' THEN excluded.folder ELSE bookmarks.folder END",
            rusqlite::params![b.url, b.title, b.folder, b.added_ms.unwrap_or(0)],
        )
        .map_err(sql)?;
        added += 1;
    }
    tx.commit().map_err(sql)?;
    Ok(added)
}

/// Suggests matching bookmarks and history entries for address-bar typing; nothing typed, the recent sites alone.
fn suggest(store: &Store, query: &str, limit: usize) -> io::Result<Value> {
    let sql = io::Error::other;
    let db = &store.db;
    let trimmed = query.trim();
    let like = format!(
        "%{}%",
        trimmed
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    );
    let cap = i64::try_from(limit.clamp(1, 20)).unwrap_or(6);
    let mut b_stmt = db
        .prepare(
            "SELECT url, title, folder FROM bookmarks
             WHERE url LIKE ?1 ESCAPE '\\' OR title LIKE ?1 ESCAPE '\\'
             ORDER BY added_ms DESC LIMIT ?2",
        )
        .map_err(sql)?;
    let bookmarks: Vec<Value> = b_stmt
        .query_map(
            rusqlite::params![&like, if trimmed.is_empty() { 0 } else { cap }],
            |row| {
                Ok(json!({
                    "url": row.get::<_, String>(0)?,
                    "title": row.get::<_, String>(1)?,
                    "folder": row.get::<_, String>(2)?,
                }))
            },
        )
        .and_then(Iterator::collect::<Result<Vec<_>, _>>)
        .map_err(sql)?;

    let mut seen: HashSet<String> = bookmarks
        .iter()
        .filter_map(|v| v["url"].as_str().map(str::to_owned))
        .collect();

    let mut h_stmt = db
        .prepare(
            "SELECT url, title, MAX(at_ms) AS recent FROM visits
             WHERE url LIKE ?1 ESCAPE '\\' OR title LIKE ?1 ESCAPE '\\'
             GROUP BY url
             ORDER BY recent DESC LIMIT ?2",
        )
        .map_err(sql)?;
    let mut history = Vec::new();
    let rows = h_stmt
        .query_map(rusqlite::params![&like, cap * 2], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(sql)?;
    for row in rows.flatten() {
        if seen.insert(row.0.clone()) {
            history.push(json!({"url": row.0, "title": row.1}));
            if history.len() >= limit {
                break;
            }
        }
    }
    with_icons(store, &mut history);
    Ok(json!({"ok": true, "bookmarks": bookmarks, "history": history}))
}

fn read_pins(store: &Store) -> io::Result<Vec<Value>> {
    let sql = io::Error::other;
    let mut stmt = store
        .db
        .prepare(
            "SELECT url, COALESCE(NULLIF(title, ''), url)
             FROM pinned_sites
             ORDER BY at_ms ASC",
        )
        .map_err(sql)?;
    let mut pins: Vec<Value> = stmt
        .query_map([], |row| {
            Ok(json!({
                "url": row.get::<_, String>(0)?,
                "title": row.get::<_, String>(1)?,
            }))
        })
        .and_then(Iterator::collect::<Result<Vec<_>, _>>)
        .map_err(sql)?;
    with_icons(store, &mut pins);
    Ok(pins)
}

/// Top pinned sites, frequent sites, recent visits, and bookmarks for the New Tab page.
fn top(store: &Store) -> io::Result<Value> {
    let sql = io::Error::other;
    let db = &store.db;
    let pins = read_pins(store)?;
    let mut freq_stmt = db
        .prepare(
            "SELECT url, COALESCE(NULLIF(title, ''), NULLIF(MAX(title), ''), url) AS title, COUNT(*) AS hits, MAX(at_ms) AS recent
             FROM visits
             WHERE url LIKE 'http://%' OR url LIKE 'https://%'
             GROUP BY url
             ORDER BY hits DESC, recent DESC
             LIMIT 120",
        )
        .map_err(sql)?;
    let mut seen_hosts = HashSet::new();
    let mut frequent = Vec::new();
    let freq_rows = freq_stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
            ))
        })
        .map_err(sql)?;
    for (url, title, hits, at_ms) in freq_rows.flatten() {
        let host = host_of(&url);
        if !host.is_empty() && seen_hosts.insert(host) {
            frequent.push(json!({"url": url, "title": title, "hits": hits, "at": at_ms}));
            if frequent.len() >= 8 {
                break;
            }
        }
    }

    let mut rec_stmt = db
        .prepare(
            "SELECT url, COALESCE(NULLIF(title, ''), NULLIF(MAX(title), ''), url), MAX(at_ms) AS recent
             FROM visits
             WHERE url LIKE 'http://%' OR url LIKE 'https://%'
             GROUP BY url
             ORDER BY recent DESC
             LIMIT 10",
        )
        .map_err(sql)?;
    let mut recent: Vec<Value> = rec_stmt
        .query_map([], |row| {
            Ok(json!({
                "url": row.get::<_, String>(0)?,
                "title": row.get::<_, String>(1)?,
                "at": row.get::<_, i64>(2)?,
            }))
        })
        .and_then(Iterator::collect::<Result<Vec<_>, _>>)
        .map_err(sql)?;

    with_icons(store, &mut recent);

    let mut b_stmt = db
        .prepare(
            "SELECT url, COALESCE(NULLIF(title, ''), url), folder
             FROM bookmarks
             ORDER BY added_ms DESC
             LIMIT 12",
        )
        .map_err(sql)?;
    let bookmarks: Vec<Value> = b_stmt
        .query_map([], |row| {
            Ok(json!({
                "url": row.get::<_, String>(0)?,
                "title": row.get::<_, String>(1)?,
                "folder": row.get::<_, String>(2)?,
            }))
        })
        .and_then(Iterator::collect::<Result<Vec<_>, _>>)
        .map_err(sql)?;

    Ok(
        json!({"ok": true, "pins": pins, "frequent": frequent, "recent": recent, "bookmarks": bookmarks}),
    )
}

/// `history suggest <query> | top | pin <url> [title] | unpin <url> | record <url> [title] | icon <url> <png data: URL> | stats | clear`
pub(super) fn run(store: &Store, args: &[String]) -> io::Result<Value> {
    let sql = io::Error::other;
    match crate::arg(args, 0)? {
        "suggest" => suggest(store, args.get(1).map_or("", String::as_str), 6),
        "top" => top(store),
        "pin" => {
            let url = crate::arg(args, 1)?;
            super::web_address(url)?;
            let title = args
                .get(2)
                .filter(|s| !s.starts_with("--"))
                .map_or("", String::as_str)
                .trim();
            store
                .db
                .execute(
                    "INSERT INTO pinned_sites (url, title, at_ms) VALUES (?1, ?2, ?3)
                     ON CONFLICT (url) DO UPDATE SET title = CASE WHEN excluded.title != '' THEN excluded.title ELSE pinned_sites.title END",
                    rusqlite::params![url, title, now()],
                )
                .map_err(sql)?;
            Ok(json!({"ok": true, "pins": read_pins(store)?}))
        }
        "unpin" => {
            let url = crate::arg(args, 1)?;
            store
                .db
                .execute(
                    "DELETE FROM pinned_sites WHERE url = ?1",
                    rusqlite::params![url],
                )
                .map_err(sql)?;
            Ok(json!({"ok": true, "pins": read_pins(store)?}))
        }
        "record" => {
            let url = crate::arg(args, 1)?;
            super::web_address(url)?;
            let title = args
                .get(2)
                .filter(|s| !s.starts_with("--"))
                .map_or("", String::as_str);
            store
                .db
                .execute(
                    "INSERT INTO visits (url, title, at_ms, agent) VALUES (?1, ?2, ?3, 0)",
                    rusqlite::params![url, title, now()],
                )
                .map_err(sql)?;
            Ok(json!({"ok": true}))
        }
        "icon" => {
            let url = crate::arg(args, 1)?;
            super::web_address(url)?;
            let icon = crate::arg(args, 2)?;
            if icon.len() > ICON_MAX || !icon.starts_with("data:image/png;base64,") {
                return Err(io::Error::other(
                    "history icon: a PNG data: URL of at most 16 KB",
                ));
            }
            store
                .db
                .execute(
                    "INSERT INTO site_icons (host, icon, at_ms) VALUES (?1, ?2, ?3)
                     ON CONFLICT (host) DO UPDATE SET icon = excluded.icon, at_ms = excluded.at_ms",
                    rusqlite::params![host_of(url), icon, now()],
                )
                .map_err(sql)?;
            store
                .db
                .execute(
                    "DELETE FROM site_icons WHERE host NOT IN
                     (SELECT host FROM site_icons ORDER BY at_ms DESC LIMIT ?1)",
                    [ICONS_KEPT],
                )
                .map_err(sql)?;
            Ok(json!({"ok": true}))
        }
        "stats" => {
            let history: i64 = store
                .db
                .query_row("SELECT COUNT(DISTINCT url) FROM visits", [], |r| r.get(0))
                .unwrap_or(0);
            let bookmarks: i64 = store
                .db
                .query_row("SELECT COUNT(*) FROM bookmarks", [], |r| r.get(0))
                .unwrap_or(0);
            Ok(json!({"ok": true, "history": history, "bookmarks": bookmarks}))
        }
        "clear" => {
            let since = crate::flag(args, "--since")
                .and_then(|v| v.parse::<i64>().ok())
                .filter(|&v| v > 0);
            if let Some(ms) = since {
                store
                    .db
                    .execute(
                        "DELETE FROM visits WHERE at_ms >= ?1",
                        rusqlite::params![ms],
                    )
                    .map_err(sql)?;
                store
                    .db
                    .execute(
                        "DELETE FROM site_icons WHERE at_ms >= ?1",
                        rusqlite::params![ms],
                    )
                    .map_err(sql)?;
            } else {
                store.db.execute("DELETE FROM visits", []).map_err(sql)?;
                store
                    .db
                    .execute("DELETE FROM site_icons", [])
                    .map_err(sql)?;
            }
            if args.iter().any(|a| a == "--bookmarks") {
                store.db.execute("DELETE FROM bookmarks", []).map_err(sql)?;
            }
            Ok(json!({"ok": true}))
        }
        _ => Err(io::Error::other(
            "usage: history suggest QUERY | top | record URL [TITLE] | icon URL PNG_DATA_URL | stats | clear [--since MS] [--bookmarks]",
        )),
    }
}
