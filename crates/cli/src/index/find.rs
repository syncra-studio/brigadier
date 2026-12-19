//! Agents' search over the archive's entries [D103].

use super::db_err;
use super::search::{CLOSE, OPEN, words};
use rusqlite::{Connection, OpenFlags, params};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

/// At most this many entries come back from an agent's search.
const FOUND: usize = 30;

/// The archive entries holding every word, all in the same entry, newest first [D103]: from one
/// session (`within`), one sender (`from`), and touching a file (`file`, a path's words in order),
/// as any of these asks. Each as `{id, at, from, ts, snippet}`. With none and two words or more,
/// the closest by any of the words, best first by bm25, and `true` [H-1, D14].
fn open_ro(data: &Path) -> io::Result<Connection> {
    let db = Connection::open_with_flags(data.join("index.db"), OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(db_err)?;
    let _ = db.busy_timeout(std::time::Duration::from_secs(5));
    let _ = db.execute_batch("PRAGMA temp_store=MEMORY;");
    Ok(db)
}

fn find(
    db: &Connection,
    q: &str,
    within: Option<&str>,
    from: Option<&str>,
    file: Option<&str>,
    only: Option<&[String]>,
) -> io::Result<(Vec<Value>, bool)> {
    let all = query(db, &words(q).join(" "), within, from, file, only, "ts DESC")?;
    if !all.is_empty() || words(q).len() < 2 {
        return Ok((all, false));
    }
    let any = query(
        db,
        &words(q).join(" OR "),
        within,
        from,
        file,
        only,
        "bm25(text)",
    )?;
    Ok((any, true))
}

/// `search`: the archive entries holding every word, each with its session's title [D103].
pub fn found(
    data: &Path,
    me: &str,
    words: &str,
    value: &dyn Fn(&str) -> Option<String>,
    rows: &[Value],
) -> Value {
    let (within, from, file) = (value("--in"), value("--from"), value("--file"));
    if words.trim().is_empty() && file.is_none() {
        return json!({"ok": false, "error": "`brigadier search` needs words, in quotes, or --file."});
    }
    let senders = [
        "user",
        "agent",
        "worker",
        "peer",
        "tool",
        "error",
        "brigadier",
        "output",
        "answer",
    ];
    if from.as_deref().is_some_and(|f| !senders.contains(&f)) {
        return json!({"ok": false, "error": format!("--from takes one of {}.", senders.join(", "))});
    }
    // A worker searches only its own session tree [D65 Q6].
    let tree = crate::workers::tree(data, me);
    if let Some(no) = within
        .as_deref()
        .and_then(|id| crate::workers::outside(data, me, id))
    {
        return no;
    }
    let db = match open_ro(data) {
        Ok(db) => db,
        Err(e) => return json!({"ok": false, "error": e.to_string()}),
    };
    let found = find(
        &db,
        words,
        within.as_deref(),
        from.as_deref(),
        file.as_deref(),
        tree.as_deref(),
    );
    let (mut hits, closest) = match found {
        Ok(h) => h,
        Err(e) => return json!({"ok": false, "error": e.to_string()}),
    };
    if let Err(e) = newer_with(&db, &mut hits) {
        return json!({"ok": false, "error": e.to_string()});
    }
    let titles: std::collections::HashMap<&str, &str> = rows
        .iter()
        .filter_map(|r| {
            let id = r["id"].as_str()?;
            let t = r["title"].as_str().filter(|t| !t.is_empty())?;
            Some((id, t))
        })
        .collect();
    let title = |id: &Value| {
        id.as_str()
            .and_then(|s| titles.get(s).copied())
            .unwrap_or("Untitled")
            .to_string()
    };
    let list: Vec<Value> = (hits.iter())
        .map(|h| {
            let at = format!("{}#{}", h["id"].as_str().unwrap_or(""), h["at"].as_str().unwrap_or(""));
            json!({"ref": at, "session": h["id"], "title": title(&h["id"]), "from": h["from"], "ts": h["ts"],
                "line": h["snippet"], "files": h["files"], "newer": h["newer"]})
        })
        .collect();
    let text = listed(&list, closest);
    json!({"ok": true, "found": list, "closest": closest, "text": text})
}

fn query(
    db: &Connection,
    q: &str,
    within: Option<&str>,
    from: Option<&str>,
    file: Option<&str>,
    only: Option<&[String]>,
    order: &str,
) -> io::Result<Vec<Value>> {
    let mut parts = vec![];
    if !q.trim().is_empty() {
        parts.push(format!("body : ({q})"));
    }
    if let Some(file) = file {
        parts.push(format!("files : \"{}\"", file.replace('"', "\"\"")));
    }
    if parts.is_empty() {
        return Ok(vec![]);
    }
    let sql = format!(
        "SELECT id, at, src, ts, snippet(text, 4, char(2), char(3), '…', 16), files, body FROM text
               WHERE text MATCH ?1 AND (?2 IS NULL OR id = ?2) AND (?3 IS NULL OR src = ?3)
               AND (?5 IS NULL OR id IN (SELECT value FROM json_each(?5)))
               ORDER BY {order} LIMIT ?4"
    );
    let mut stmt = db.prepare(&sql).map_err(db_err)?;
    let rows = stmt
        .query_map(
            params![parts.join(" AND "), within, from, FOUND as i64, only.map(|o| json!(o).to_string())],
            |r| {
                let marked: String = r.get(4)?;
                let snippet: String = marked.chars().filter(|c| ![OPEN, CLOSE].contains(c)).collect();
                Ok(json!({"id": r.get::<_, String>(0)?, "at": r.get::<_, String>(1)?, "from": r.get::<_, String>(2)?,
                    "ts": r.get::<_, i64>(3)?, "snippet": snippet.split_whitespace().collect::<Vec<_>>().join(" "),
                    "files": r.get::<_, String>(5)?, "body": r.get::<_, String>(6)?}))
            },
        )
        .map_err(db_err)?;
    rows.collect::<Result<_, _>>().map_err(db_err)
}

/// Each hit naming a worker (`w` and 8 hex digits) gets, under `newer`, the newest entry from or
/// on that worker in the same session when it's newer than the hit: a later result or Brigadier's
/// line on it, which may supersede what the hit says.
fn newer_with(db: &Connection, hits: &mut [Value]) -> io::Result<()> {
    // Extract worker ids first so we avoid preparing/running SQLite queries when none appear.
    let mut per_hit: Vec<Vec<String>> = Vec::with_capacity(hits.len());
    let mut any = false;
    for h in hits.iter() {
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
        // Frames of one millisecond go by the archive's order: a fork's inherited lines, then its own.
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

/// `search`'s text for the agent: each entry's reference, sender, age and title, then its line.
/// A closest answer has its heading, and stays under the agent's cap [H-1].
pub fn listed(list: &[Value], closest: bool) -> String {
    let head = "Nothing holds every word in one message. Closest, by any of the words, best match first:\n";
    let mut text = String::from(if closest { head } else { "" });
    for line in (list.iter()).map(|h| {
        let s = |k: &str| h[k].as_str().unwrap_or("").to_string();
        let line = match (s("line"), s("files")) {
            (l, f) if l.is_empty() => f,
            (l, _) => l,
        };
        let age = crate::agent::ago(h["ts"].as_u64().unwrap_or(0));
        let (at, from, title) = (s("ref"), s("from"), s("title"));
        let newer: Vec<String> = (h["newer"].as_array().into_iter().flatten())
            .map(|n| {
                format!(
                    "{} → {}",
                    n["on"].as_str().unwrap_or(""),
                    n["ref"].as_str().unwrap_or("")
                )
            })
            .collect();
        let newer = match newer.is_empty() {
            true => String::new(),
            false => format!("  newer: {}\n", newer.join(", ")),
        };
        format!("{at} · {from} · {age} · {title}\n  {line}\n{newer}")
    }) {
        // Best first: past the agent's cap the worst go (the best is cut), never the heading [H-1].
        let room = crate::agent::CAP.saturating_sub(text.len());
        if closest && line.len() >= room {
            let first = text.len() == head.len();
            text.extend(line.chars().take(if first { room / 4 } else { 0 }));
            break;
        }
        text += &line;
    }
    if list.is_empty() {
        text = "Nothing holds every word in one message. Try fewer words.\n".into();
    }
    text
}
