//! Per-profile browsing history and bookmarks in `browser.sqlite`, used for browser imports and
//! address-bar autocomplete suggestions.

use super::now;
use super::store::Store;
use brigadier_browser_data::{Bookmark, HistoryEntry};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io;

/// Maximum history entries kept from one browser import.
pub(crate) const IMPORT_HISTORY_LIMIT: usize = 3_000;

/// The site icons kept per profile, the newest; each a small PNG of at most `ICON_MAX` bytes.
const ICONS_KEPT: i64 = 500;
const ICON_MAX: usize = 16 * 1024;
/// The most sites the address field completes from.
const SITES_MAX: usize = 500;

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

/// A page visited: its latest title, and how much it is used, each visit counting for less as it ages.
struct Page {
    url: String,
    title: String,
    score: i64,
    at: i64,
}

const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// Every page visited, the most used first.
fn pages(store: &Store) -> io::Result<Vec<Page>> {
    let sql = io::Error::other;
    let mut stmt = store
        .db
        .prepare_cached(
            "SELECT url, title, MAX(at_ms),
                    SUM(CASE WHEN at_ms > ?1 THEN 100 WHEN at_ms > ?2 THEN 70
                             WHEN at_ms > ?3 THEN 50 WHEN at_ms > ?4 THEN 30 ELSE 10 END)
             FROM visits
             WHERE url LIKE 'http://%' OR url LIKE 'https://%'
             GROUP BY url",
        )
        .map_err(sql)?;
    let ago = |days: i64| now() - days * DAY_MS;
    let mut pages: Vec<Page> = stmt
        .query_map([ago(4), ago(14), ago(31), ago(90)], |row| {
            Ok(Page {
                url: row.get(0)?,
                title: row.get(1)?,
                at: row.get(2)?,
                score: row.get(3)?,
            })
        })
        .and_then(Iterator::collect::<Result<Vec<_>, _>>)
        .map_err(sql)?;
    pages.sort_by_key(|page| std::cmp::Reverse((page.score, page.at)));
    Ok(pages)
}

/// Each site visited, the most used first: its front page, with that page's title where it was visited.
fn sites(pages: &[Page]) -> Vec<Page> {
    let mut at: HashMap<String, usize> = HashMap::new();
    let mut sites: Vec<Page> = Vec::new();
    for page in pages {
        let host = host_of(&page.url);
        let Some(url) = front_page(&page.url) else {
            continue;
        };
        let index = *at.entry(host.clone()).or_insert_with(|| {
            sites.push(Page {
                url,
                title: String::new(),
                score: 0,
                at: 0,
            });
            sites.len() - 1
        });
        let site = &mut sites[index];
        site.score += page.score;
        site.at = site.at.max(page.at);
        if site.title.is_empty() && bare(&page.url) == host {
            site.title.clone_from(&page.title);
        }
    }
    sites.sort_by_key(|site| std::cmp::Reverse((site.score, site.at)));
    sites
}

fn front_page(url: &str) -> Option<String> {
    let (scheme, rest) = url.split_once("://")?;
    let host = rest.split(['/', '?', '#']).next()?;
    // Never one with a password in it.
    (!host.is_empty() && !host.contains('@')).then(|| format!("{scheme}://{host}/"))
}

/// An address as it is typed and compared: no scheme, `www.` or last slash.
fn bare(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let rest = rest.strip_prefix("www.").unwrap_or(rest);
    rest.strip_suffix('/').unwrap_or(rest)
}

/// The sites the address field completes, the pinned ones first, then the most used, then the bookmarked.
fn known_sites(store: &Store) -> io::Result<Value> {
    let saved = |items: Vec<Value>| -> Vec<String> {
        let front = |item: &Value| item["url"].as_str().and_then(front_page);
        items.iter().filter_map(front).collect()
    };
    let visited = sites(&pages(store)?).into_iter().map(|site| site.url);
    let mut seen = HashSet::new();
    let list: Vec<Value> = saved(read_pins(store)?)
        .into_iter()
        .chain(visited)
        .chain(saved(read_bookmarks(store)?))
        .filter(|url| seen.insert(host_of(url)))
        .take(SITES_MAX)
        .map(Value::String)
        .collect();
    Ok(json!({"ok": true, "sites": list}))
}

/// The pins, bookmarks and visited pages whose address or title has every word of `query`, those whose site starts
/// with it first; nothing typed, the recent pages alone.
fn suggest(store: &Store, query: &str, limit: usize) -> io::Result<Value> {
    let query = query.trim().to_lowercase();
    let query = bare(&query);
    let mut pages = pages(store)?;
    if query.is_empty() {
        pages.sort_by_key(|page| std::cmp::Reverse(page.at));
        let mut history: Vec<Value> = pages.iter().take(limit).map(page_json).collect();
        with_icons(store, &mut history);
        return Ok(json!({"ok": true, "pins": [], "bookmarks": [], "history": history}));
    }
    let words: Vec<&str> = query.split_whitespace().collect();
    let matches = |url: &str, title: &str| {
        let text = format!("{} {}", bare(url), title).to_lowercase();
        words.iter().all(|word| text.contains(word))
    };
    let mut seen = HashSet::new();
    let mut best = |mut items: Vec<Value>| {
        items.retain(|item| {
            let url = item["url"].as_str().unwrap_or("");
            matches(url, item["title"].as_str().unwrap_or("")) && seen.insert(bare(url).to_owned())
        });
        items.sort_by_key(|item| !bare(item["url"].as_str().unwrap_or("")).starts_with(query));
        items.truncate(limit);
        with_icons(store, &mut items);
        items
    };
    let pins = best(read_pins(store)?);
    let bookmarks = best(read_bookmarks(store)?);
    let history = best(pages.iter().map(page_json).collect());
    Ok(json!({"ok": true, "pins": pins, "bookmarks": bookmarks, "history": history}))
}

fn page_json(page: &Page) -> Value {
    json!({"url": page.url, "title": page.title, "at": page.at})
}

/// Every bookmark, the newest first.
fn read_bookmarks(store: &Store) -> io::Result<Vec<Value>> {
    let sql = io::Error::other;
    store
        .db
        .prepare_cached(
            "SELECT url, COALESCE(NULLIF(title, ''), url), folder
             FROM bookmarks
             ORDER BY added_ms DESC",
        )
        .map_err(sql)?
        .query_map([], |row| {
            Ok(json!({
                "url": row.get::<_, String>(0)?,
                "title": row.get::<_, String>(1)?,
                "folder": row.get::<_, String>(2)?,
            }))
        })
        .and_then(Iterator::collect::<Result<Vec<_>, _>>)
        .map_err(sql)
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

/// Pinned sites, the most used other sites, the recent pages and the newest bookmarks, for the New tab page.
fn top(store: &Store) -> io::Result<Value> {
    let pins = read_pins(store)?;
    let pinned: HashSet<String> = pins
        .iter()
        .filter_map(|pin| pin["url"].as_str().map(host_of))
        .collect();
    let mut pages = pages(store)?;
    let mut frequent: Vec<Value> = sites(&pages)
        .iter()
        .filter(|site| !pinned.contains(&host_of(&site.url)))
        .take(8)
        .map(page_json)
        .collect();
    with_icons(store, &mut frequent);
    pages.sort_by_key(|page| std::cmp::Reverse(page.at));
    let mut recent: Vec<Value> = pages.iter().take(10).map(page_json).collect();
    with_icons(store, &mut recent);
    let mut bookmarks = read_bookmarks(store)?;
    bookmarks.truncate(12);
    Ok(
        json!({"ok": true, "pins": pins, "frequent": frequent, "recent": recent, "bookmarks": bookmarks}),
    )
}

/// `history suggest <query> | sites | top | pin <url> [title] | unpin <url> | record <url> [title] | icon <url> <png data: URL> | stats | clear`
pub(super) fn run(store: &Store, args: &[String]) -> io::Result<Value> {
    let sql = io::Error::other;
    match crate::arg(args, 0)? {
        "suggest" => suggest(store, args.get(1).map_or("", String::as_str), 6),
        "sites" => known_sites(store),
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
            "usage: history suggest QUERY | sites | top | record URL [TITLE] | icon URL PNG_DATA_URL | stats | clear [--since MS] [--bookmarks]",
        )),
    }
}
