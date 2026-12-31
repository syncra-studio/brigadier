//! Local Porter FTS5 session index and verbatim record formatting for Regime 2 retrieval.
//! Uses `text_ids` for O(session_rows) loading, verifies snapshot consistency against the active
//! post-rewind log length (falling back to an in-memory active-log DB when stale), preserves `i<n>`
//! fork frame ordering, and distinguishes human `user` messages from automated `answer` records.

use super::text::{build_epoch_map, center_excerpt, is_stop, raw_terms, split_words_lower};
use crate::Spec;
use rusqlite::{Connection, OpenFlags, params_from_iter};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::time::Duration;

/// Chronological integer ordering for both inherited (`i<n>` -> `-1_000_000 + n`) and own frames.
const AT_ORDER_SQL: &str = "CASE WHEN at LIKE 'i%' THEN -1000000 + CAST(substr(at, 2) AS INTEGER) ELSE CAST(at AS INTEGER) END";

#[derive(Clone)]
pub(super) struct Row {
    pub rowid: i64,
    pub sid: String,
    pub at: String,
    pub at_num: i64,
    pub src: String,
    pub body: String,
}

/// Only human-authored messages (`"user"`); `"answer"` holds automated Overnight/reviewer/parent answers.
pub(super) fn is_user(src: &str) -> bool {
    src == "user"
}

pub(super) fn is_talk(src: &str) -> bool {
    matches!(src, "user" | "answer" | "agent" | "worker" | "peer")
}

pub(super) fn parse_at_num(at: &str) -> i64 {
    at.strip_prefix('i')
        .and_then(|s| s.parse::<i64>().ok().map(|n| -1_000_000 + n))
        .or_else(|| at.parse::<i64>().ok())
        .unwrap_or(0)
}

pub(super) struct SessionDb {
    conn: Connection,
    sid: String,
    pub rows: Vec<Row>,
    rid_to_idx: HashMap<i64, usize>,
    pub by_at: HashMap<String, Vec<usize>>,
    pub pos_by_at: HashMap<String, usize>,
    pub talk_indices: Vec<usize>,
    pub row_to_talk: Vec<usize>,
    df: HashMap<String, usize>,
    pub epoch_map: String,
}

impl SessionDb {
    pub(super) fn open(spec: &Spec) -> Result<Self, String> {
        let log_len = std::fs::metadata(spec.dir.join("log")).map_or(0, |m| m.len());
        let data = crate::data_of(spec);
        let db_path = data.join("index.db");
        let mut loaded_from_index = None;
        if db_path.exists()
            && let Ok(conn) =
                Connection::open_with_flags(&db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        {
            let _ = conn.busy_timeout(Duration::from_secs(2));
            // Hold a read snapshot so `sessions.folded` and `text` agree across all queries.
            let _ = conn.execute_batch("BEGIN DEFERRED;");
            let sql_def: String = conn
                .query_row(
                    "SELECT sql FROM sqlite_master WHERE type='table' AND name='text'",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or_default();
            let has_porter = sql_def.to_ascii_lowercase().contains("porter");
            let has_map = conn
                .query_row(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='text_ids'",
                    [],
                    |_| Ok(()),
                )
                .is_ok();
            let folded_pos: Option<u64> = conn
                .query_row(
                    "SELECT folded FROM sessions WHERE id = ?1",
                    [spec.id.as_str()],
                    |r| r.get::<_, Option<Vec<u8>>>(0),
                )
                .ok()
                .flatten()
                .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
                .and_then(|v| v["pos"].as_u64());
            let has_rows = conn
                .query_row(
                    "SELECT 1 FROM text_ids WHERE id = ?1 LIMIT 1",
                    [spec.id.as_str()],
                    |_| Ok(()),
                )
                .is_ok();
            // Trust `index.db` only when its committed fold matches the current active log length
            // (so rewound messages can never resurface before async re-indexing finishes).
            if has_porter && has_map && has_rows && folded_pos == Some(log_len) {
                loaded_from_index = Some(conn);
            }
        }
        let (conn, use_map) = match loaded_from_index {
            Some(c) => (c, true),
            None => (build_memory_db(spec)?, false),
        };
        let withdrawn = crate::handoff::records::withdrawn(&spec.dir)
            .map(|w| w.ats)
            .unwrap_or_default();
        let mut rows = Vec::new();
        {
            let sql = if use_map {
                "SELECT t.rowid, t.id, t.at, t.src, t.body FROM text t JOIN text_ids m ON m.rid = t.rowid WHERE m.id = ?1"
            } else {
                "SELECT rowid, id, at, src, body FROM text WHERE id = ?1"
            };
            let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
            let iter = stmt
                .query_map([spec.id.as_str()], |r| {
                    let at: String = r.get(2)?;
                    Ok(Row {
                        rowid: r.get(0)?,
                        sid: r.get(1)?,
                        at_num: parse_at_num(&at),
                        at,
                        src: r.get(3)?,
                        body: r.get(4)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for r in iter.flatten() {
                if !withdrawn.contains(&r.at)
                    && !(r.src == "agent" && crate::fold::no_words(&r.body))
                {
                    rows.push(r);
                }
            }
        }
        rows.sort_by_key(|r| (r.at_num, r.rowid));

        let mut rid_to_idx: HashMap<i64, usize> = HashMap::with_capacity(rows.len());
        let mut by_at: HashMap<String, Vec<usize>> = HashMap::new();
        let mut pos_by_at: HashMap<String, usize> = HashMap::new();
        let mut talk_indices = Vec::new();
        let mut row_to_talk = Vec::with_capacity(rows.len());
        let mut df: HashMap<String, usize> = HashMap::new();
        for (i, r) in rows.iter().enumerate() {
            rid_to_idx.insert(r.rowid, i);
            by_at.entry(r.at.clone()).or_default().push(i);
            pos_by_at.entry(r.at.clone()).or_insert(i);
            if is_talk(&r.src) {
                row_to_talk.push(talk_indices.len());
                talk_indices.push(i);
            } else {
                row_to_talk.push(talk_indices.len().saturating_sub(1));
            }
            let mut seen = HashSet::new();
            for w in split_words_lower(&r.body) {
                if w.chars().count() >= 2 && seen.insert(w.clone()) {
                    *df.entry(w).or_insert(0) += 1;
                }
            }
        }
        let epoch_map = build_epoch_map(&rows, 20);
        Ok(Self {
            conn,
            sid: spec.id.clone(),
            rows,
            rid_to_idx,
            by_at,
            pos_by_at,
            talk_indices,
            row_to_talk,
            df,
            epoch_map,
        })
    }

    pub(super) fn search(
        &self,
        q: &str,
        src_filter: Option<&[&str]>,
        after_at: Option<i64>,
        limit_and: usize,
        limit_or: usize,
    ) -> Vec<(Vec<String>, usize)> {
        let raw = raw_terms(q);
        if raw.is_empty() {
            return vec![];
        }
        let n_rows = self.rows.len().max(1);
        let mut scored = raw.clone();
        scored.sort_by_key(|w| self.df.get(&w.to_lowercase()).copied().unwrap_or(1));
        let fts = |ws: &[&String]| -> Vec<String> {
            ws.iter()
                .map(|w| format!("\"{}\"*", w.replace('"', "\"\"")))
                .collect()
        };

        let mut seen_rid = HashSet::new();
        let mut hits: Vec<(Vec<String>, usize)> = Vec::new();
        let desc_order = format!("{AT_ORDER_SQL} DESC");
        let run_q = |expr: String,
                     order: &str,
                     lim: usize,
                     seen_rid: &mut HashSet<i64>,
                     hits: &mut Vec<(Vec<String>, usize)>| {
            if lim == 0 {
                return;
            }
            let mut sql = String::from("SELECT rowid FROM text WHERE text MATCH ?1 AND id = ?2");
            let mut vals: Vec<rusqlite::types::Value> = vec![expr.into(), self.sid.clone().into()];
            if let Some(srcs) = src_filter {
                sql.push_str(" AND src IN (");
                for (k, s) in srcs.iter().enumerate() {
                    if k > 0 {
                        sql.push(',');
                    }
                    vals.push((*s).to_string().into());
                    sql.push_str(&format!("?{}", vals.len()));
                }
                sql.push(')');
            }
            if let Some(after) = after_at {
                vals.push(after.into());
                sql.push_str(&format!(" AND ({AT_ORDER_SQL}) > ?{}", vals.len()));
            }
            vals.push((lim as i64).into());
            sql.push_str(&format!(" ORDER BY {order} LIMIT ?{}", vals.len()));
            let Ok(mut stmt) = self.conn.prepare(&sql) else {
                return;
            };
            let Ok(rows) = stmt.query_map(params_from_iter(vals), |r| r.get::<_, i64>(0)) else {
                return;
            };
            for rid in rows.flatten() {
                if seen_rid.insert(rid)
                    && let Some(&idx) = self.rid_to_idx.get(&rid)
                {
                    hits.push((raw.clone(), idx));
                }
            }
        };

        let top4: Vec<&String> = scored.iter().take(4).collect();
        run_q(
            format!("body : ({})", fts(&top4).join(" ")),
            &desc_order,
            limit_and,
            &mut seen_rid,
            &mut hits,
        );
        if hits.len() < limit_and && scored.len() >= 2 {
            let p1 = [&scored[0], &scored[1]];
            run_q(
                format!("body : ({})", fts(&p1).join(" ")),
                &desc_order,
                limit_and,
                &mut seen_rid,
                &mut hits,
            );
        }
        if hits.len() < limit_and && scored.len() >= 3 {
            let p2 = [&scored[0], &scored[2]];
            run_q(
                format!("body : ({})", fts(&p2).join(" ")),
                &desc_order,
                6,
                &mut seen_rid,
                &mut hits,
            );
        }
        if hits.len() < limit_and {
            let d0 = self.df.get(&scored[0].to_lowercase()).copied().unwrap_or(0);
            if d0 <= (n_rows as f64 * 0.04) as usize {
                let r1 = [&scored[0]];
                run_q(
                    format!("body : ({})", fts(&r1)[0]),
                    &desc_order,
                    8,
                    &mut seen_rid,
                    &mut hits,
                );
            }
        }
        if limit_or > 0 && hits.len() < limit_and + 4 && scored.len() >= 2 {
            let top3: Vec<&String> = scored.iter().take(3).collect();
            run_q(
                format!("body : ({})", fts(&top3).join(" OR ")),
                "bm25(text)",
                limit_or,
                &mut seen_rid,
                &mut hits,
            );
        }
        hits
    }

    pub(super) fn distinctive_words(&self, text: &str, k: usize) -> Vec<String> {
        let n = self.rows.len().max(1) as f64;
        let mut seen = HashSet::new();
        let mut scored: Vec<(f64, String)> = Vec::new();
        for w in split_words_lower(text) {
            if w.chars().count() < 3
                || is_stop(&w)
                || w.chars().all(|c| c.is_ascii_digit())
                || w.starts_with("s-")
                || !seen.insert(w.clone())
            {
                continue;
            }
            let d = self.df.get(&w).copied().unwrap_or(0);
            if d >= 2 && (d as f64) <= n * 0.08 {
                scored.push(((n / d as f64).ln(), w));
            }
        }
        scored.sort_by(|a, b| b.0.total_cmp(&a.0));
        scored.into_iter().take(k).map(|(_, w)| w).collect()
    }

    pub(super) fn around_talk_and_raw(
        &self,
        at: &str,
        talk_rad: usize,
        raw_rad: usize,
    ) -> Vec<usize> {
        let Some(&idx) = self.pos_by_at.get(at) else {
            return vec![];
        };
        let mut set = BTreeSet::new();
        if !self.talk_indices.is_empty() {
            let tpos = self.row_to_talk[idx];
            let lo = tpos.saturating_sub(talk_rad);
            let hi = (tpos + talk_rad + 1).min(self.talk_indices.len());
            for &ti in &self.talk_indices[lo..hi] {
                set.insert(ti);
            }
        }
        let lo = idx.saturating_sub(raw_rad);
        let hi = (idx + raw_rad + 1).min(self.rows.len());
        for j in lo..hi {
            set.insert(j);
        }
        set.into_iter().collect()
    }

    pub(super) fn format_row(&self, idx: usize, terms: &[String], max_chars: usize) -> String {
        let r = &self.rows[idx];
        let mut raw = r.body.as_str();
        if r.src == "worker"
            && let Some((_, tail)) = raw.split_once("\nIts words:\n")
        {
            raw = tail;
        }
        let txt = center_excerpt(raw, terms, max_chars);
        format!("[#{} | {}] {txt}", r.at, r.src)
    }

    pub(super) fn format_verbatim(&self, idx: usize, terms: &[String]) -> String {
        let r = &self.rows[idx];
        let trimmed = r.body.trim();
        if is_user(&r.src) {
            return format!(
                ">>> [#{} | USER'S EXACT WORDS | `brigadier read {}#{}`] <<<\n{trimmed}\n>>> [END USER'S EXACT WORDS #{}] <<<",
                r.at, r.sid, r.at, r.at
            );
        }
        let src_label = if r.src == "answer" {
            "automated answer"
        } else {
            r.src.as_str()
        };
        let body = if trimmed.len() > 2_600 {
            format!(
                "{}\n(full record: `brigadier read {}#{} --raw`)",
                center_excerpt(trimmed, terms, 2_400),
                r.sid,
                r.at
            )
        } else {
            trimmed.to_string()
        };
        format!(
            "[#{} | {src_label} | `brigadier read {}#{}`]\n{body}",
            r.at, r.sid, r.at
        )
    }
}

fn build_memory_db(spec: &Spec) -> Result<Connection, String> {
    let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
    conn.execute_batch(
        "CREATE VIRTUAL TABLE text USING fts5(id UNINDEXED, at UNINDEXED, src UNINDEXED, ts UNINDEXED, body, files, tokenize='porter unicode61');",
    )
    .map_err(|e| e.to_string())?;
    let entries = crate::archive::read(&spec.dir).map_err(|e| e.to_string())?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    {
        let mut stmt = tx
            .prepare(
                "INSERT INTO text(id, at, src, ts, body, files) VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
            )
            .map_err(|e| e.to_string())?;
        for e in entries {
            let body = if e.who.is_empty() {
                e.text
            } else {
                format!("{} {}", e.who, e.text)
            };
            let _ = stmt.execute(rusqlite::params![
                spec.id.as_str(),
                e.at,
                e.from,
                e.ts as i64,
                body,
                e.files.join(" ")
            ]);
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(conn)
}
