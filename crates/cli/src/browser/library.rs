//! The Library of one profile: every page visited and every bookmark, searched, renamed and deleted by the user.

use super::history::{bare, has_words, page_json, pages, read_bookmarks, with_icons};
use super::{now, store::Store};
use serde_json::{Value, json};
use std::io;

/// The most rows one list shows; a search reaches the rest.
const ROWS: usize = 200;

/// `history pages [query] | forget <url> | bookmarks [query] | bookmarked <url> | bookmark <url> [title] | unbookmark <url>`
pub(super) fn run(store: &Store, args: &[String]) -> io::Result<Value> {
    let word = |at: usize| {
        args.get(at)
            .filter(|s| !s.starts_with("--"))
            .map_or("", String::as_str)
            .trim()
    };
    let delete = |sql: &str| -> io::Result<Value> {
        store
            .db
            .execute(sql, [crate::arg(args, 1)?])
            .map_err(io::Error::other)?;
        Ok(json!({"ok": true}))
    };
    match crate::arg(args, 0)? {
        "pages" => {
            let mut pages = pages(store)?;
            pages.sort_by_key(|page| std::cmp::Reverse(page.at));
            Ok(list(store, pages.iter().map(page_json), word(1)))
        }
        "bookmarks" => Ok(list(store, read_bookmarks(store)?.into_iter(), word(1))),
        "bookmarked" => {
            let url = crate::arg(args, 1)?;
            let found = read_bookmarks(store)?.into_iter().find(|b| b["url"] == url);
            Ok(json!({"ok": true, "bookmark": found}))
        }
        // Saves one, or renames one there already.
        "bookmark" => {
            let url = crate::arg(args, 1)?;
            super::web_address(url)?;
            store
                .db
                .execute(
                    "INSERT INTO bookmarks (url, title, added_ms) VALUES (?1, ?2, ?3)
                     ON CONFLICT (url) DO UPDATE SET title = excluded.title",
                    rusqlite::params![url, word(2), now()],
                )
                .map_err(io::Error::other)?;
            Ok(json!({"ok": true}))
        }
        "unbookmark" => delete("DELETE FROM bookmarks WHERE url = ?1"),
        "forget" => delete("DELETE FROM visits WHERE url = ?1"),
        _ => Err(io::Error::other(
            "usage: history suggest QUERY | sites | top | pin URL [TITLE] | unpin URL | record URL [TITLE] | icon URL PNG_DATA_URL | stats | clear [--since MS] [--bookmarks] | pages [QUERY] | forget URL | bookmarks [QUERY] | bookmarked URL | bookmark URL [TITLE] | unbookmark URL",
        )),
    }
}

/// The first `ROWS` of `items` with every word of `query`, a bookmark's folder counting too, with their icons, and
/// whether there are `more`.
fn list(store: &Store, items: impl Iterator<Item = Value>, query: &str) -> Value {
    let query = query.to_lowercase();
    let words: Vec<&str> = bare(&query).split_whitespace().collect();
    let text = |item: &Value, key: &str| item[key].as_str().unwrap_or("").to_owned();
    let mut items: Vec<Value> = items
        .filter(|item| {
            let title = format!("{} {}", text(item, "title"), text(item, "folder"));
            has_words(&words, &text(item, "url"), &title)
        })
        .take(ROWS + 1)
        .collect();
    let more = items.len() > ROWS;
    items.truncate(ROWS);
    with_icons(store, &mut items);
    json!({"ok": true, "items": items, "more": more})
}
