//! The old browser store, with versioned SQLite migrations, one file per profile.

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::io;
use std::path::Path;

/// The schema, by `PRAGMA user_version`.
const SCHEMA: &[&str] = &[
    r"
    CREATE TABLE visits (
        id INTEGER PRIMARY KEY,
        url TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        at_ms INTEGER NOT NULL,
        agent INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX visits_at ON visits (at_ms);
    CREATE TABLE downloads (
        id INTEGER PRIMARY KEY,
        url TEXT NOT NULL,
        path TEXT NOT NULL,
        at_ms INTEGER NOT NULL,
        state TEXT NOT NULL
    );
    CREATE TABLE sites (
        origin TEXT PRIMARY KEY,
        camera TEXT NOT NULL DEFAULT 'ask',
        microphone TEXT NOT NULL DEFAULT 'ask',
        asked_ms INTEGER NOT NULL
    );
",
    r"
    CREATE TABLE imports (
        browser TEXT PRIMARY KEY,
        record TEXT,
        keychain_denied INTEGER NOT NULL DEFAULT 0
    );
",
    "ALTER TABLE sites ADD COLUMN location TEXT NOT NULL DEFAULT 'ask';",
    r"
    CREATE TABLE site_activity (origin TEXT PRIMARY KEY, last_ms INTEGER NOT NULL);
    CREATE TABLE cookie_changes (
        domain TEXT NOT NULL,
        path TEXT NOT NULL,
        name TEXT NOT NULL,
        last_ms INTEGER NOT NULL,
        PRIMARY KEY (domain, path, name)
    );
",
    r"
    CREATE TABLE bookmarks (
        url TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        folder TEXT NOT NULL DEFAULT '',
        added_ms INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS visits_url ON visits (url);
",
    r"
    CREATE TABLE pinned_sites (
        url TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        at_ms INTEGER NOT NULL DEFAULT 0
    );
",
    r"
    CREATE TABLE site_icons (
        host TEXT PRIMARY KEY,
        icon TEXT NOT NULL,
        at_ms INTEGER NOT NULL
    );
",
    // The default pins, seeded once per profile, so one unpinned never comes back.
    r"
    INSERT OR IGNORE INTO pinned_sites (url, title, at_ms) VALUES
        ('https://github.com/', 'GitHub', 0),
        ('https://brigadier.sh/', 'Brigadier', 1);
",
    // `agent`: whose tab it came from, '' the user's; `told`: that agent has heard of it.
    r"
    ALTER TABLE downloads ADD COLUMN size INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE downloads ADD COLUMN agent TEXT NOT NULL DEFAULT '';
    ALTER TABLE downloads ADD COLUMN told INTEGER NOT NULL DEFAULT 0;
",
];

/// A download that ended, as the app tells it (app/ui/src/browser/downloads.ts).
#[derive(Deserialize, Serialize)]
pub(super) struct Download {
    pub url: String,
    pub path: String,
    pub size: i64,
    /// `completed`, `cancelled` or `interrupted`.
    pub state: String,
    #[serde(skip_serializing)]
    pub agent: String,
    #[serde(default)]
    pub at_ms: i64,
    #[serde(skip)]
    pub id: i64,
    #[serde(skip)]
    pub told: bool,
}

pub struct Store {
    pub(super) db: Connection,
}

impl Store {
    pub fn open(path: &Path) -> io::Result<Self> {
        let db = Connection::open(path).map_err(io::Error::other)?;
        db.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(io::Error::other)?;
        db.pragma_update(None, "journal_mode", "WAL")
            .map_err(io::Error::other)?;
        let version: i64 = db
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .map_err(io::Error::other)?;
        if version < 0 || version as usize > SCHEMA.len() {
            return Err(io::Error::other(format!(
                "Unsupported browser data schema version {version}"
            )));
        }
        let transaction = db.unchecked_transaction().map_err(io::Error::other)?;
        for (at, step) in (0_i64..).zip(SCHEMA).skip(version as usize) {
            transaction.execute_batch(step).map_err(io::Error::other)?;
            transaction
                .pragma_update(None, "user_version", at + 1)
                .map_err(io::Error::other)?;
        }
        transaction.commit().map_err(io::Error::other)?;
        Ok(Self { db })
    }

    pub(super) fn record_download(&self, json: &str) -> io::Result<()> {
        let d: Download = serde_json::from_str(json)?;
        if !["completed", "cancelled", "interrupted"].contains(&d.state.as_str()) {
            return Err(io::Error::other("Unknown download state"));
        }
        self.db
            .execute(
                "INSERT INTO downloads (url, path, at_ms, state, size, agent) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                rusqlite::params![d.url, d.path, super::now(), d.state, d.size, d.agent],
            )
            .map_err(io::Error::other)?;
        Ok(())
    }

    /// The last 20 downloads from agent `me`'s tabs, newest first.
    pub(super) fn downloads(&self, me: &str) -> io::Result<Vec<Download>> {
        self.db
            .prepare(
                "SELECT url, path, size, state, agent, at_ms, id, told FROM downloads
                 WHERE agent = ?1 ORDER BY id DESC LIMIT 20",
            )
            .and_then(|mut found| {
                found
                    .query_map([me], |row| {
                        Ok(Download {
                            url: row.get(0)?,
                            path: row.get(1)?,
                            size: row.get(2)?,
                            state: row.get(3)?,
                            agent: row.get(4)?,
                            at_ms: row.get(5)?,
                            id: row.get(6)?,
                            told: row.get(7)?,
                        })
                    })
                    .and_then(Iterator::collect)
            })
            .map_err(io::Error::other)
    }

    /// The last 100 downloads of the profile, newest first, for the user's own list.
    pub(super) fn all_downloads(&self) -> io::Result<Vec<serde_json::Value>> {
        self.db
            .prepare(
                "SELECT id, url, path, size, state, at_ms FROM downloads ORDER BY id DESC LIMIT 100",
            )
            .and_then(|mut found| {
                found
                    .query_map([], |row| {
                        Ok(serde_json::json!({
                            "id": row.get::<_, i64>(0)?,
                            "url": row.get::<_, String>(1)?,
                            "path": row.get::<_, String>(2)?,
                            "size": row.get::<_, i64>(3)?,
                            "state": row.get::<_, String>(4)?,
                            "at": row.get::<_, i64>(5)?,
                        }))
                    })
                    .and_then(Iterator::collect)
            })
            .map_err(io::Error::other)
    }

    /// Takes a download off the list; its file stays.
    pub(super) fn remove_download(&self, id: &str) -> io::Result<()> {
        self.db
            .execute("DELETE FROM downloads WHERE id = ?1", [id])
            .map_err(io::Error::other)?;
        Ok(())
    }

    /// Agent `me` has heard of its downloads up to `id`.
    pub(super) fn told_downloads(&self, me: &str, id: i64) -> io::Result<()> {
        self.db
            .execute(
                "UPDATE downloads SET told = 1 WHERE agent = ?1 AND id <= ?2",
                rusqlite::params![me, id],
            )
            .map_err(io::Error::other)?;
        Ok(())
    }
}
