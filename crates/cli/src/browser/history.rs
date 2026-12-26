//! Per-profile browsing history and bookmarks in `browser.sqlite`, used for browser imports and
//! address-bar autocomplete suggestions.

use super::now;
use super::store::Store;
use brigadier_browser_data::{Bookmark, HistoryEntry};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io;

/// The site icons kept per profile, the newest, besides bookmarks' and pins'; each a small PNG of at most `ICON_MAX` bytes.
const ICONS_KEPT: i64 = 2000;
const ICON_MAX: usize = 16 * 1024;
/// The most sites the address field completes from.
const SITES_MAX: usize = 500;

/// A site's key for its icon: the address's host, lowercase, without `www.`.
pub(super) fn host_of(url: &str) -> String {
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
pub(super) fn with_icons(store: &Store, items: &mut [Value]) {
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

/// Keeps the newest `ICONS_KEPT` icons, and those of bookmarks and pins however old.
pub(super) fn trim_icons(db: &rusqlite::Connection) -> rusqlite::Result<()> {
    let column = |sql: &str| -> rusqlite::Result<Vec<String>> {
        db.prepare_cached(sql)?
            .query_map([], |row| row.get(0))?
            .collect()
    };
    let past = column(&format!(
        "SELECT host FROM site_icons ORDER BY at_ms DESC LIMIT -1 OFFSET {ICONS_KEPT}"
    ))?;
    if past.is_empty() {
        return Ok(());
    }
    let saved: HashSet<String> =
        column("SELECT url FROM bookmarks UNION SELECT url FROM pinned_sites")?
            .iter()
            .map(|url| host_of(url))
            .collect();
    let mut drop = db.prepare_cached("DELETE FROM site_icons WHERE host = ?1")?;
    for host in past.iter().filter(|host| !saved.contains(*host)) {
        drop.execute([host])?;
    }
    Ok(())
}

/// Whether an address is a web page's, the only kind kept here.
fn on_web(url: &str) -> bool {
    url.starts_with("http://") || url.starts_with("https://")
}

/// Adds imported history to `visits`, one row a visit, topped up to how often the source went there, so
/// importing again adds nothing. The source dates only the last visit, so the others share its date.
pub(crate) fn import_history(
    store: &Store,
    entries: &[HistoryEntry],
) -> io::Result<super::imports::Tally> {
    let sql = io::Error::other;
    let tx = store.db.unchecked_transaction().map_err(sql)?;
    let mut tally = super::imports::Tally::default();
    let mut seen = HashSet::new();
    {
        let mut kept = tx
            .prepare("SELECT COUNT(*), COALESCE(MAX(at_ms), 0) FROM visits WHERE url = ?1")
            .map_err(sql)?;
        let mut rename = tx
            .prepare("UPDATE visits SET title = ?1 WHERE url = ?2 AND title != ?1")
            .map_err(sql)?;
        let mut visit = tx
            .prepare("INSERT INTO visits (url, title, at_ms, agent) VALUES (?1, ?2, ?3, 0)")
            .map_err(sql)?;
        for entry in entries {
            if !on_web(&entry.url) {
                tally.left.add("not_web", 1);
                continue;
            }
            let (rows, newest): (i64, i64) = kept
                .query_row([&entry.url], |row| Ok((row.get(0)?, row.get(1)?)))
                .map_err(sql)?;
            // An export can list a page once per visit: it's still one page.
            if seen.insert(entry.url.as_str()) {
                if rows == 0 {
                    tally.added += 1;
                } else {
                    tally.already += 1;
                }
            }
            if rows > 0 && !entry.title.is_empty() {
                rename.execute([&entry.title, &entry.url]).map_err(sql)?;
            }
            let missing = i64::from(entry.visit_count.max(1)) - rows;
            for _ in 0..missing.max(i64::from(entry.last_visit_ms > newest)) {
                visit
                    .execute(rusqlite::params![
                        entry.url,
                        entry.title,
                        entry.last_visit_ms
                    ])
                    .map_err(sql)?;
            }
        }
    }
    tx.commit().map_err(sql)?;
    Ok(tally)
}

/// Adds imported bookmarks to `bookmarks`, updating the title and folder of one already there.
pub(crate) fn import_bookmarks(
    store: &Store,
    bookmarks: &[Bookmark],
) -> io::Result<super::imports::Tally> {
    let sql = io::Error::other;
    let tx = store.db.unchecked_transaction().map_err(sql)?;
    let mut tally = super::imports::Tally::default();
    let mut seen = HashSet::new();
    for b in bookmarks {
        if !on_web(&b.url) {
            tally.left.add("not_web", 1);
            continue;
        }
        // An address has one bookmark here: the first of several folders keeps it.
        if !seen.insert(b.url.as_str()) {
            tally.left.add("duplicate", 1);
            continue;
        }
        let new = tx
            .execute(
                "INSERT OR IGNORE INTO bookmarks (url, title, folder, added_ms) VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![b.url, b.title, b.folder, b.added_ms.unwrap_or(0)],
            )
            .map_err(sql)?;
        if new == 1 {
            tally.added += 1;
            continue;
        }
        tx.execute(
            "UPDATE bookmarks SET title = CASE WHEN ?2 != '' THEN ?2 ELSE title END,
                                  folder = CASE WHEN ?3 != '' THEN ?3 ELSE folder END
             WHERE url = ?1",
            rusqlite::params![b.url, b.title, b.folder],
        )
        .map_err(sql)?;
        tally.already += 1;
    }
    tx.commit().map_err(sql)?;
    Ok(tally)
}

/// A page visited: its latest title, and how much it is used, each visit counting for less as it ages.
pub(super) struct Page {
    pub(super) url: String,
    pub(super) title: String,
    score: i64,
    pub(super) at: i64,
}

const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// Every page visited, the most used first.
pub(super) fn pages(store: &Store) -> io::Result<Vec<Page>> {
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
pub(super) fn bare(url: &str) -> &str {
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
    let mut seen = HashSet::new();
    let mut best = |mut items: Vec<Value>| {
        items.retain(|item| {
            let url = item["url"].as_str().unwrap_or("");
            has_words(&words, url, item["title"].as_str().unwrap_or(""))
                && seen.insert(bare(url).to_owned())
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

/// Whether an address or its title has every one of `words`, lowercase.
pub(super) fn has_words(words: &[&str], url: &str, title: &str) -> bool {
    let text = format!("{} {}", bare(url), title).to_lowercase();
    words.iter().all(|word| text.contains(word))
}

pub(super) fn page_json(page: &Page) -> Value {
    json!({"url": page.url, "title": page.title, "at": page.at})
}

/// Every bookmark, the newest first.
pub(super) fn read_bookmarks(store: &Store) -> io::Result<Vec<Value>> {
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

/// Pinned sites, the recent pages and the newest bookmarks, for the New tab page.
fn top(store: &Store) -> io::Result<Value> {
    let pins = read_pins(store)?;
    let mut pages = pages(store)?;
    pages.sort_by_key(|page| std::cmp::Reverse(page.at));
    let mut recent: Vec<Value> = pages.iter().take(10).map(page_json).collect();
    with_icons(store, &mut recent);
    let mut bookmarks = read_bookmarks(store)?;
    bookmarks.truncate(12);
    Ok(json!({"ok": true, "pins": pins, "recent": recent, "bookmarks": bookmarks}))
}

/// `history suggest <query> | sites | top | pin <url> [title] | unpin <url> | record <url> [title] | icon <url> <png data: URL> | stats | clear`,
/// and the Library's own (library.rs).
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
            trim_icons(&store.db).map_err(sql)?;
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
            for table in ["visits", "site_icons", "downloads"] {
                match since {
                    Some(ms) => store
                        .db
                        .execute(&format!("DELETE FROM {table} WHERE at_ms >= ?1"), [ms]),
                    None => store.db.execute(&format!("DELETE FROM {table}"), []),
                }
                .map_err(sql)?;
            }
            if args.iter().any(|a| a == "--bookmarks") {
                store.db.execute("DELETE FROM bookmarks", []).map_err(sql)?;
            }
            Ok(json!({"ok": true}))
        }
        _ => super::library::run(store, args),
    }
}
