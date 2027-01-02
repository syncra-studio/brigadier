//! Full-text search over sessions' archived text [D72].

use super::db_err;
use brigadier_core::{fork, session_dir, sessions};
use rusqlite::{Connection, OpenFlags, params};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

/// At most this many sessions come back from a search.
const HITS: usize = 50;
/// Where a match starts and ends in a snippet, marked by `snippet()` and taken out again.
pub(crate) const OPEN: char = '\u{2}';
pub(crate) const CLOSE: char = '\u{3}';

pub(super) fn open_ro(data: &Path) -> io::Result<Connection> {
    let db = Connection::open_with_flags(data.join("index.db"), OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(db_err)?;
    let _ = db.busy_timeout(std::time::Duration::from_secs(5));
    let _ = db.execute_batch("PRAGMA temp_store=MEMORY;");
    Ok(db)
}

/// Sessions whose text holds every word, each as a whole word or a word start [D72]: archived ones last, then the
/// best match first [D197]. Each comes with its best message's snippet on one line, and where the words are in it
/// as UTF-16 offsets, the way the UI counts [D196]. `live`: archived ones left out, so they take no live one's
/// place. Its own read-only connection and a single statement, so no read transaction stays open.
pub fn search(data: &Path, q: &str, live: bool) -> io::Result<Vec<Value>> {
    let terms = words(q);
    if terms.is_empty() {
        return Ok(vec![]);
    }
    let db = open_ro(data)?;
    // A fork's past is its source's to find, but for an older version's fork, whose rows show it.
    let mut copied = sessions(data);
    copied.retain(|id| fork::copied(&session_dir(data, id)));
    let shown = "text.src IN ('user', 'agent')
         AND (text.at NOT LIKE 'i%' OR text.id IN (SELECT value FROM json_each(?2)))";
    // Each word may sit in a different message of the same session; the snippet comes from the message
    // holding the most of them. LIMIT 400 lets SQLite use a bounded top-K heap instead of sorting
    // the entire corpus on short prefix queries.
    let one = format!("SELECT id FROM text WHERE text MATCH ? AND {shown}");
    let every = vec![one.as_str(); terms.len()].join(" INTERSECT ");
    let live = if live {
        "AND sessions.archived = 0"
    } else {
        ""
    };
    let sql = format!(
        "SELECT text.id, snippet(text, 4, char(2), char(3), '…', 12) FROM text JOIN sessions ON sessions.id = text.id
         WHERE text MATCH ? AND {shown} AND text.id IN ({every}) {live}
         ORDER BY sessions.archived, text.rank LIMIT 400"
    );
    let any = format!("body : ({})", terms.join(" OR "));
    let terms: Vec<String> = terms.iter().map(|t| format!("body : {t}")).collect();
    let copied = json!(copied).to_string();
    let params = [&any, &copied].into_iter().chain(&terms);
    let mut stmt = db.prepare(&sql).map_err(db_err)?;
    let mut rows = stmt
        .query(rusqlite::params_from_iter(params))
        .map_err(db_err)?;
    let (mut hits, mut seen) = (vec![], std::collections::HashSet::new());
    // shortcut: ranks every message holding any of the words before the first comes back; fine for the
    // words people type, a per-session rank table if a common one ever profiles slow.
    while hits.len() < HITS
        && let Some(row) = rows.next().map_err(db_err)?
    {
        let id: String = row.get(0).map_err(db_err)?;
        if seen.insert(id.clone()) {
            hits.push(hit(id, &row.get::<_, String>(1).map_err(db_err)?));
        }
    }
    Ok(hits)
}

/// Each word as a whole word or a word start, quoted for FTS5.
pub(crate) fn words(q: &str) -> Vec<String> {
    q.split_whitespace()
        .map(|w| format!("\"{}\"*", w.replace('"', "\"\"")))
        .collect()
}

/// A snippet on one line with its marks taken out, and where they were.
fn hit(id: String, marked: &str) -> Value {
    let (mut snippet, mut at, mut from, mut len) = (String::new(), vec![], 0, 0);
    for word in marked.split_whitespace() {
        if !snippet.is_empty() {
            snippet.push(' ');
            len += 1;
        }
        for c in word.chars() {
            match c {
                OPEN => from = len,
                CLOSE => at.push([from, len]),
                c => {
                    snippet.push(c);
                    len += c.len_utf16();
                }
            }
        }
    }
    json!({"id": id, "snippet": snippet, "at": at})
}

pub(super) fn has_worker_furniture(s: &str) -> bool {
    s.contains("If the user wrote nothing")
        || s.contains("Measured by Brigadier:")
        || s.contains("Ran on ")
        || s.contains("Tick off on your to-do list")
        || s.contains("Only you see this, never the user")
        || s.contains(": nothing to merge")
}

/// Rebuilds a concise snippet from `body` after stripping uniform worker furniture, centered on
/// the first query word (or from the start when no literal token matches). Never drops a hit
/// unless the cleaned text itself is empty.
pub(super) fn clean_snippet(body: &str, raw_q: &str) -> Option<String> {
    let cleaned = brigadier_core::handoff::strip_worker_boilerplate(body);
    let flat = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.is_empty() {
        return None;
    }
    let lower = flat.to_lowercase();
    let center = raw_q
        .split_whitespace()
        .map(str::to_lowercase)
        .filter(|w| !w.is_empty())
        .filter_map(|w| lower.find(&w))
        .min()
        .unwrap_or(0);
    let start = flat.floor_char_boundary(center.saturating_sub(60));
    let end = flat.floor_char_boundary((start + 180).min(flat.len()));
    let lead = if start > 0 { "…" } else { "" };
    let tail = if end < flat.len() { "…" } else { "" };
    Some(format!("{lead}{}{tail}", &flat[start..end]))
}

/// Each talk hit naming a worker (`w` and 8 hex digits) gets, under `newer`, the newest entry from
/// or on that worker in the same session when it's newer than the hit; skipped on tool/output rows.
pub(super) fn newer_with(db: &Connection, hits: &mut [Value]) -> io::Result<()> {
    let mut per_hit: Vec<Vec<String>> = Vec::with_capacity(hits.len());
    let mut any = false;
    for h in hits.iter() {
        let src = h["from"].as_str().unwrap_or("");
        if matches!(src, "tool" | "output" | "error") {
            per_hit.push(vec![]);
            continue;
        }
        let body = h["body"].as_str().unwrap_or("");
        let mut wids: Vec<String> = (body.split(|c: char| !c.is_ascii_alphanumeric()))
            .filter(|w| w.len() == 9 && w.starts_with('w'))
            .filter(|w| {
                w[1..]
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            })
            .map(String::from)
            .collect();
        wids.sort();
        wids.dedup();
        any |= !wids.is_empty();
        per_hit.push(wids);
    }
    if !any {
        for h in hits.iter_mut() {
            h["newer"] = json!([]);
            h.as_object_mut().map(|o| o.remove("body"));
        }
        return Ok(());
    }
    let mut q = db
        .prepare(
            "SELECT at, ts FROM text WHERE text MATCH ?1 AND id = ?2
             AND src IN ('worker', 'brigadier') AND body LIKE ?3
             ORDER BY ts DESC, at NOT LIKE 'i%' DESC, CAST(ltrim(at, 'i') AS INTEGER) DESC LIMIT 1",
        )
        .map_err(db_err)?;
    for (h, wids) in hits.iter_mut().zip(per_hit) {
        let place = |at: &str| match at.strip_prefix('i') {
            Some(n) => (0, n.parse().unwrap_or(0u64)),
            None => (1, at.parse().unwrap_or(0)),
        };
        let (id, ts) = (h["id"].clone(), h["ts"].as_i64().unwrap_or(0));
        let at = place(h["at"].as_str().unwrap_or(""));
        let mut newer = vec![];
        for wid in wids {
            let row = q.query_row(
                params![format!("body : \"{wid}\""), id.as_str(), format!("{wid} %")],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
            );
            match row {
                Ok((n, t)) if (t, place(&n)) > (ts, at) => newer
                    .push(json!({"on": wid, "ref": format!("{}#{n}", id.as_str().unwrap_or(""))})),
                Ok(_) | Err(rusqlite::Error::QueryReturnedNoRows) => {}
                Err(e) => return Err(db_err(e)),
            }
        }
        h["newer"] = json!(newer);
        h.as_object_mut().map(|o| o.remove("body"));
    }
    Ok(())
}
