//! Safari's history (`History.db`) and bookmarks (`Bookmarks.plist`), which macOS opens only to an
//! app with Full Disk Access.

use std::cmp::Reverse;
use std::path::Path;

use plist::{Dictionary, Value};

use crate::sqlite::{each_row, io_error, open_copy, text};
use crate::{APPLE_EPOCH_OFFSET_SECS, Bookmark, Error, HistoryEntry, LeftOut, Readout, is_web};

/// Reads the pages in `<dir>/History.db`, newest first; past `limit` it only counts.
pub(crate) fn read_history(dir: &Path, limit: usize) -> Result<Readout<HistoryEntry>, Error> {
    let conn = open_copy(&dir.join("History.db"))?;
    let mut out = Readout::default();
    let items = &mut out.items;
    each_row(
        &conn,
        // SQLite takes the title from the row MAX picks, the last visit.
        "SELECT i.url, v.title, i.visit_count, MAX(v.visit_time)
         FROM history_items i LEFT JOIN history_visits v ON v.history_item = i.id
         GROUP BY i.id",
        &mut out.left,
        |row, left| {
            let url: String = row.get(0)?;
            if !is_web(&url) {
                left.add("not_web", 1);
                return Ok(());
            }
            // Its visits are gone, so Safari doesn't list it.
            let Some(visited) = row.get::<_, Option<f64>>(3)? else {
                left.add("hidden", 1);
                return Ok(());
            };
            let visits = row.get::<_, Option<i64>>(2)?.unwrap_or(1).max(1);
            items.push(HistoryEntry {
                url,
                title: text(row, 1)?,
                visit_count: u32::try_from(visits).unwrap_or(u32::MAX),
                typed_count: 0,
                last_visit_ms: ((visited + APPLE_EPOCH_OFFSET_SECS as f64) * 1_000.0) as i64,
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

/// Reads the bookmarks and the Reading List in `<dir>/Bookmarks.plist`. Every profile's are in this
/// one file.
pub(crate) fn read_bookmarks(dir: &Path) -> Result<Readout<Bookmark>, Error> {
    let path = dir.join("Bookmarks.plist");
    let data = std::fs::read(&path).map_err(|err| io_error(&path, err))?;
    let root = Value::from_reader(std::io::Cursor::new(data))
        .map_err(|err| Error::Format(format!("Safari bookmarks: {err}")))?;
    let root = root
        .as_dictionary()
        .ok_or_else(|| Error::Format("Safari bookmarks: not a list".to_owned()))?;
    let mut out = Readout::default();
    folder(root, "", &mut out.items, &mut out.left);
    Ok(out)
}

fn string<'a>(from: &'a Dictionary, key: &str) -> &'a str {
    from.get(key).and_then(Value::as_string).unwrap_or("")
}

/// Adds the bookmarks in `list`, whose own full path is `path`, and in the folders under it.
fn folder(list: &Dictionary, path: &str, items: &mut Vec<Bookmark>, left: &mut LeftOut) {
    let children = list.get("Children").and_then(Value::as_array);
    for child in children.into_iter().flatten() {
        let Some(child) = child.as_dictionary() else {
            left.add("malformed", 1);
            continue;
        };
        match string(child, "WebBookmarkType") {
            "WebBookmarkTypeList" => {
                let name = match string(child, "Title") {
                    "BookmarksBar" => "Favorites",
                    "BookmarksMenu" => "Bookmarks Menu",
                    "com.apple.ReadingList" => "Reading List",
                    title => title,
                };
                let path = match (path, name) {
                    ("", only) | (only, "") => only.to_owned(),
                    _ => format!("{path} / {name}"),
                };
                folder(child, &path, items, left);
            }
            "WebBookmarkTypeLeaf" => {
                let url = string(child, "URLString");
                if url.is_empty() {
                    left.add("malformed", 1);
                    continue;
                }
                if !is_web(url) {
                    left.add("not_web", 1);
                    continue;
                }
                let title = child
                    .get("URIDictionary")
                    .and_then(Value::as_dictionary)
                    .map_or("", |uri| string(uri, "title"));
                // Only the Reading List keeps when a page was added.
                let added = child
                    .get("ReadingList")
                    .and_then(Value::as_dictionary)
                    .and_then(|entry| entry.get("DateAdded")?.as_date())
                    .map(std::time::SystemTime::from)
                    .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok());
                items.push(Bookmark {
                    title: if title.is_empty() { url } else { title }.to_owned(),
                    url: url.to_owned(),
                    folder: path.to_owned(),
                    added_ms: added.and_then(|at| i64::try_from(at.as_millis()).ok()),
                });
            }
            // Safari's own row for its History, which holds nothing.
            "WebBookmarkTypeProxy" => {}
            _ => left.add("malformed", 1),
        }
    }
}
