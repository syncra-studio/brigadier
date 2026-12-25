//! The history and bookmarks in a Safari export.

use serde_json::Value;

use crate::{Bookmark, HistoryEntry, Readout, is_web};

/// The entries of a history file, whose keys Apple documents in "Importing data exported from
/// Safari".
pub(super) fn history(list: &[Value]) -> Readout<HistoryEntry> {
    let mut out = Readout::default();
    for item in list {
        let Some(url) = item.get("url").and_then(Value::as_str) else {
            out.left.add("malformed", 1);
            continue;
        };
        if !is_web(url) {
            out.left.add("not_web", 1);
            continue;
        }
        let number = |key: &str| item.get(key).and_then(Value::as_i64);
        out.items.push(HistoryEntry {
            url: url.to_owned(),
            title: item
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned(),
            visit_count: u32::try_from(number("visits_count").unwrap_or(1).max(1))
                .unwrap_or(u32::MAX),
            typed_count: 0,
            last_visit_ms: number("time_usec").unwrap_or(0) / 1_000,
        });
    }
    out
}

/// Reads a Netscape bookmarks file tag by tag: `<H3>` names the folder its next `<DL>` lists, and
/// `</DL>` ends it.
pub(super) fn bookmarks(html: &str) -> Readout<Bookmark> {
    // Changes ASCII letters only, so both have the same offsets.
    let upper = html.to_ascii_uppercase();
    let mut out = Readout::default();
    let mut folders: Vec<String> = Vec::new();
    let mut named = None;
    let mut at = 0;
    while let Some(start) = upper[at..].find('<').map(|found| at + found + 1) {
        let Some(end) = tag_end(&html[start..]).map(|len| start + len) else {
            break;
        };
        at = end + 1;
        // What the tag holds, moving past it.
        let mut inside = |close: &str| {
            let from = at;
            let len = upper[from..].find(close)?;
            at = from + len + close.len();
            Some(decode_html(html[from..from + len].trim()))
        };
        match upper[start..end].split_whitespace().next() {
            Some("H3") => named = inside("</H3>"),
            Some("DL") => folders.push(named.take().unwrap_or_default()),
            Some("/DL") => {
                folders.pop();
            }
            Some("A") => {
                let attrs = &html[start..end];
                let (Some(url), Some(title)) = (extract_attr(attrs, "HREF"), inside("</A>")) else {
                    out.left.add("malformed", 1);
                    continue;
                };
                if !is_web(&url) {
                    out.left.add("not_web", 1);
                    continue;
                }
                let path = folders.iter().filter(|name| !name.is_empty());
                out.items.push(Bookmark {
                    title: if title.is_empty() { url.clone() } else { title },
                    url,
                    folder: path.cloned().collect::<Vec<_>>().join(" / "),
                    added_ms: extract_attr(attrs, "ADD_DATE")
                        .and_then(|secs| secs.parse::<i64>().ok())
                        .map(|secs| secs.saturating_mul(1_000)),
                });
            }
            _ => {}
        }
    }
    out
}

/// Where the tag `rest` starts in ends, past any `>` in a quoted attribute.
fn tag_end(rest: &str) -> Option<usize> {
    let mut quoted = false;
    rest.bytes().position(|byte| {
        quoted ^= byte == b'"';
        byte == b'>' && !quoted
    })
}

fn extract_attr(attrs: &str, name: &str) -> Option<String> {
    let upper = attrs.to_ascii_uppercase();
    let needle = format!("{name}=\"");
    let start = upper.find(&needle)? + needle.len();
    let end = attrs[start..].find('"')?;
    Some(decode_html(&attrs[start..start + end]))
}

fn decode_html(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        // Last, so what it uncovers isn't decoded again.
        .replace("&amp;", "&")
}
