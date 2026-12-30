//! What a pass stores of each session as it reads it: its text, fold and title together.

use super::{Entry, Row, row};
use brigadier_core::{self as core, Folded};
use rusqlite::{Connection, params};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;

/// A replaced log's old text and the stored fold past it go together, so a stop between keeps
/// neither. Uses the indexed `text_ids` map so deletion is O(session_rows), not a full FTS scan.
pub(super) fn reset(db: &mut Connection, id: &str) -> rusqlite::Result<()> {
    let tx = db.transaction()?;
    delete_text(&tx, id)?;
    tx.execute(
        "UPDATE sessions SET folded=NULL, title='' WHERE id=?1",
        params![id],
    )?;
    tx.commit()
}

/// Deletes every FTS5 row belonging to `id` via the indexed `text_ids` mapping table.
pub(super) fn delete_text(tx: &rusqlite::Transaction<'_>, id: &str) -> rusqlite::Result<()> {
    tx.execute(
        "DELETE FROM text WHERE rowid IN (SELECT rid FROM text_ids WHERE id=?1)",
        params![id],
    )?;
    tx.execute("DELETE FROM text_ids WHERE id=?1", params![id])?;
    Ok(())
}

fn insert(
    q: &mut rusqlite::CachedStatement,
    q_map: &mut rusqlite::CachedStatement,
    id: &str,
    r: Row,
) -> rusqlite::Result<()> {
    let (at, src, ts, body, files) = r;
    let rid = q.insert(params![id, at, src, ts as i64, body, files])?;
    q_map.execute(params![id, rid]).map(|_| ())
}

/// Safe `index.db` open/recreate: uses `busy_timeout` before reading `user_version` (never treats
/// `SQLITE_BUSY` as stale) and rebuilds by dropping tables inside SQLite instead of unlinking an
/// open WAL file (which fails on Windows when search readers are active).
pub(super) fn open_db(data: &Path, cold: bool, want_ver: i64) -> std::io::Result<Connection> {
    let path = data.join("index.db");
    let open = || -> rusqlite::Result<Connection> {
        let db = Connection::open(&path)?;
        db.busy_timeout(std::time::Duration::from_secs(5))?;
        Ok(db)
    };
    let db = match open() {
        Ok(db) => db,
        Err(_) => {
            // Corrupt file: move aside into `.trash` and recreate fresh.
            for ext in ["", "-wal", "-shm"] {
                let p = std::path::PathBuf::from(format!("{}{ext}", path.display()));
                let _ = core::os::trash_aside(data, &p);
            }
            open().map_err(super::db_err)?
        }
    };
    let cur: i64 = db
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap_or(0);
    let stale = cold || cur != want_ver;
    if stale && cur != 0 {
        db.execute_batch(
            "DROP TABLE IF EXISTS text;
             DROP TABLE IF EXISTS text_ids;
             DROP TABLE IF EXISTS sessions;
             PRAGMA user_version=0;",
        )
        .map_err(super::db_err)?;
    }
    db.execute_batch(&format!(
        "PRAGMA journal_mode=WAL;
         PRAGMA synchronous=NORMAL;
         PRAGMA busy_timeout=5000;
         PRAGMA temp_store=MEMORY;
         PRAGMA cache_size=-16000;
         CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, title TEXT, state TEXT,
           backend TEXT, updated INTEGER, items INTEGER, folded BLOB, archived INTEGER NOT NULL DEFAULT 0);
         CREATE INDEX IF NOT EXISTS idx_sessions_archived ON sessions(archived);
         CREATE VIRTUAL TABLE IF NOT EXISTS text USING fts5(id UNINDEXED, at UNINDEXED, src UNINDEXED,
           ts UNINDEXED, body, files, tokenize='porter unicode61');
         CREATE TABLE IF NOT EXISTS text_ids(id TEXT NOT NULL, rid INTEGER NOT NULL,
           PRIMARY KEY(id, rid)) WITHOUT ROWID;
         PRAGMA user_version={want_ver};",
    ))
    .map_err(super::db_err)?;
    if stale && cur != 0 {
        let _ = db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    }
    Ok(db)
}

/// Folds what a session's log added, each word going into search as it's read, so a cold rebuild
/// holds no more than a row at a time [D176]. Its text, fold and title commit together, and only
/// with a clean fold.
pub(super) fn fold_into(
    db: &mut Connection,
    id: &str,
    dir: &Path,
    e: &mut Entry,
    len: u64,
    keep: bool,
) -> rusqlite::Result<()> {
    let tx = db.transaction()?;
    // Parsed once, not per row: a cold rebuild inserts millions [D52].
    let mut q = tx.prepare_cached(
        "INSERT INTO text(id, at, src, ts, body, files) VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
    )?;
    let mut q_map = tx.prepare_cached("INSERT OR IGNORE INTO text_ids(id, rid) VALUES(?1, ?2)")?;
    let mut stored = Ok(());
    // A fork's past goes in with its first pass, for its agent's own search.
    if e.done.pos == 0 {
        for r in core::archive::inherited(dir) {
            stored = stored.and_then(|_| insert(&mut q, &mut q_map, id, row(r)));
        }
    }
    let mut title = e.title.clone();
    let mut rewound = false;
    let mut summary = (e.done.fold.turn.as_ref()).is_some_and(|t| t.origin == "summary");
    let folded = core::fold_from(dir, Folded::clone(&e.done), |item| {
        rewound |= item["kind"] == "note" && item["event"] == "rewound";
        let skip = core::archive::summary(item, &mut summary);
        let entry = core::archive::found(item, core::archive::at(item)).filter(|_| !skip);
        // A first message of no words is no entry, but still titles by what it carries; never a
        // control answer (e.g. a question-card click).
        let is_control = item["control"].is_object();
        let bare = entry.is_none()
            && !skip
            && !is_control
            && item["kind"] == "input"
            && item["origin"] == "user";
        if title.is_empty()
            && !is_control
            && (bare || entry.as_ref().is_some_and(|e| e.from == "user"))
        {
            let text = entry.as_ref().map_or("", |e| e.text.as_str());
            let sent = [core::message::sent(dir)];
            title = crate::title::of(text, &item["parts"], &sent);
        }
        // What it pasted goes into search with it, as a read shows it.
        if let Some(entry) = entry.filter(|_| stored.is_ok()) {
            stored = insert(
                &mut q,
                &mut q_map,
                id,
                row(core::archive::pasted(dir, entry)),
            );
        }
    });
    stored?;
    e.seen_len = len;
    match folded {
        Ok(f) if f.norm.clean() => {
            // A rewind takes its dropped words out of search and resets the derived title if turn 1 went.
            if rewound {
                drop(q);
                drop(q_map);
                delete_text(&tx, id)?;
                q = tx.prepare_cached(
                    "INSERT INTO text(id, at, src, ts, body, files) VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
                )?;
                q_map =
                    tx.prepare_cached("INSERT OR IGNORE INTO text_ids(id, rid) VALUES(?1, ?2)")?;
                let mut rebuilt_title = String::new();
                let sent = [core::message::sent(dir)];
                let _ = core::rewind::read_said(dir, |item| {
                    if !rebuilt_title.is_empty()
                        && item["kind"] == "input"
                        && item["origin"] == "user"
                    {
                        return;
                    }
                    if rebuilt_title.is_empty()
                        && !item["control"].is_object()
                        && item["kind"] == "input"
                        && item["origin"] == "user"
                    {
                        let text = item["text"].as_str().unwrap_or("");
                        rebuilt_title = crate::title::of(text, &item["parts"], &sent);
                    }
                });
                title = rebuilt_title;
                for r in core::archive::read(dir).unwrap_or_default() {
                    insert(&mut q, &mut q_map, id, row(r))?;
                }
            }
            drop(q);
            drop(q_map);
            // While streaming mid-turn, throttle writing the full Folded JSON blob to every 5s
            // (always persisting on turn end, title change, or one-shot rebuild).
            let mid_turn = keep && f.fold.turn.is_some();
            let blob_due = !mid_turn
                || title != e.title
                || e.blob_at
                    .is_none_or(|t| t.elapsed() >= std::time::Duration::from_secs(5));
            if blob_due {
                let blob = serde_json::to_vec(&f).unwrap_or_default();
                tx.execute(
                    "INSERT INTO sessions(id, title, folded) VALUES(?1, ?2, ?3)
                     ON CONFLICT(id) DO UPDATE SET title=?2, folded=?3",
                    params![id, title, blob],
                )?;
                e.blob_at = Some(std::time::Instant::now());
            }
            tx.commit()?;
            let f = Arc::new(f);
            // For this process's later reads; a one-shot rebuild has none.
            if keep {
                core::keep(dir, &f);
            }
            e.title = title;
            e.done = f;
            e.ahead = None;
            e.error = None;
        }
        // Ended mid-line, or unreadable: nothing of it stored, the next pass reads it again.
        Ok(f) => e.ahead = Some(f),
        Err(err) => e.error = Some(err.to_string()),
    }
    Ok(())
}

/// Each session's stored fold and title: where the next pass carries on from.
pub(super) fn load(db: &Connection) -> rusqlite::Result<BTreeMap<String, Entry>> {
    let mut q = db.prepare("SELECT id, title, folded FROM sessions")?;
    let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    let mut entries = BTreeMap::new();
    for row in rows {
        let (id, title, folded): (String, String, Option<Vec<u8>>) = row?;
        let done: Folded = folded
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        entries.insert(
            id,
            Entry {
                // Folded to here already: only a log that grew since is folded on.
                seen_len: done.pos,
                done: Arc::new(done),
                title,
                ..Default::default()
            },
        );
    }
    Ok(entries)
}

/// One pass's changed rows and gone sessions, in one short transaction.
pub(super) fn write(
    db: &mut Connection,
    changed: &[Value],
    gone: &[String],
) -> rusqlite::Result<()> {
    if changed.is_empty() && gone.is_empty() {
        return Ok(());
    }
    let tx = db.transaction()?;
    for row in changed {
        tx.execute(
            "INSERT INTO sessions(id, title, state, backend, updated, items, archived) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET title=?2, state=?3, backend=?4, updated=?5, items=?6, archived=?7",
            // A row says it's archived once archive exists (1v); until then every row is active.
            params![row["id"].as_str(), row["title"].as_str(), row["state"].as_str(),
                    row["backend"].as_str(), row["updated"].as_i64(), row["items"].as_i64(),
                    !matches!(row["archived"], Value::Null | Value::Bool(false))],
        )?;
    }
    for id in gone {
        tx.execute("DELETE FROM sessions WHERE id=?1", params![id])?;
        delete_text(&tx, id)?;
    }
    if gone.len() >= 5 {
        // Incremental FTS5 segment merge after bulk deletes keeps search latency flat.
        let _ = tx.execute("INSERT INTO text(text, rank) VALUES('merge', 64)", []);
    }
    tx.commit()
}
