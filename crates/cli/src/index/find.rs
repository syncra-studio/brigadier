//! Agents' search over the archive's entries [D103].

use super::db_err;
use super::search::{CLOSE, OPEN, clean_snippet, has_worker_furniture, newer_with, open_ro, words};
use brigadier_core as core;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

/// At most this many entries come back from an agent's search.
const FOUND: usize = 30;
/// Cap on tool/output/error hits appended after talk hits when `--from` is omitted.
const STEP_CAP_WITH_TALK: usize = 6;
const STEP_CAP_ALONE: usize = 10;

const TALK_SQL: &str = "src IN ('user', 'answer', 'agent', 'peer', 'worker', 'brigadier')";
const STEP_SQL: &str = "src IN ('tool', 'output', 'error')";

fn build_match(q: &str, file: Option<&str>) -> Option<String> {
    let mut parts = vec![];
    if !q.trim().is_empty() {
        parts.push(format!("body : ({q})"));
    }
    if let Some(file) = file {
        parts.push(format!("files : \"{}\"", file.replace('"', "\"\"")));
    }
    (!parts.is_empty()).then(|| parts.join(" AND "))
}

struct Scope<'a> {
    within: Option<&'a str>,
    from: Option<&'a str>,
    file: Option<&'a str>,
    only: Option<&'a [String]>,
}

struct SplitResult {
    hits: Vec<Value>,
    talk_total: usize,
    step_total: usize,
}

fn run_split(
    db: &Connection,
    expr: &str,
    raw_q: &str,
    scope: &Scope<'_>,
    order: &str,
) -> io::Result<SplitResult> {
    if scope.from.is_some() {
        let total = count_rows(db, expr, scope, None)?;
        let hits = query(db, expr, raw_q, scope, None, order, FOUND)?;
        return Ok(SplitResult {
            hits,
            talk_total: total,
            step_total: 0,
        });
    }
    let talk_total = count_rows(db, expr, scope, Some(TALK_SQL))?;
    let talk = query(db, expr, raw_q, scope, Some(TALK_SQL), order, FOUND)?;
    let step_total = count_rows(db, expr, scope, Some(STEP_SQL))?;
    let step_lim = if talk.is_empty() {
        STEP_CAP_ALONE
    } else {
        STEP_CAP_WITH_TALK
    }
    .min(FOUND.saturating_sub(talk.len()));
    let steps = if step_lim > 0 && step_total > 0 {
        query(db, expr, raw_q, scope, Some(STEP_SQL), order, step_lim)?
    } else {
        vec![]
    };
    let mut hits = talk;
    hits.extend(steps);
    Ok(SplitResult {
        hits,
        talk_total,
        step_total,
    })
}

fn find(db: &Connection, q: &str, scope: &Scope<'_>) -> io::Result<(SplitResult, bool)> {
    let all = run_split(db, &words(q).join(" "), q, scope, "ts DESC")?;
    if !all.hits.is_empty() || words(q).len() < 2 {
        return Ok((all, false));
    }
    let any = run_split(db, &words(q).join(" OR "), q, scope, "bm25(text)")?;
    Ok((any, true))
}

/// `search`: talk hits first, then capped tool/output hits (all with `--from output|tool`),
/// always reporting how many tool/output hits were held back and how to view them [D103].
pub fn found(
    data: &Path,
    me: &str,
    words_q: &str,
    value: &dyn Fn(&str) -> Option<String>,
    rows: &[Value],
) -> Value {
    let (within, from, file) = (value("--in"), value("--from"), value("--file"));
    if words_q.trim().is_empty() && file.is_none() {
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
    let scope = Scope {
        within: within.as_deref(),
        from: from.as_deref(),
        file: file.as_deref(),
        only: tree.as_deref(),
    };
    let found = find(&db, words_q, &scope);
    let (mut res, closest) = match found {
        Ok(h) => h,
        Err(e) => return json!({"ok": false, "error": e.to_string()}),
    };
    if let Err(e) = newer_with(&db, &mut res.hits) {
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
    let list: Vec<Value> = (res.hits.iter())
        .map(|h| {
            let at = format!("{}#{}", h["id"].as_str().unwrap_or(""), h["at"].as_str().unwrap_or(""));
            json!({"ref": at, "session": h["id"], "title": title(&h["id"]), "from": h["from"], "ts": h["ts"],
                "line": h["snippet"], "files": h["files"], "newer": h["newer"]})
        })
        .collect();
    let cap = crate::agent::cap_for(data, me);
    let q_part = if words_q.trim().is_empty() {
        String::new()
    } else {
        format!(" \"{}\"", words_q.trim().replace('"', "\\\""))
    };
    let in_part = within
        .as_deref()
        .map_or(String::new(), |w| format!(" --in {w}"));
    let file_part = file
        .as_deref()
        .map_or(String::new(), |f| format!(" --file \"{f}\""));
    let cmd_base = format!("brigadier search{q_part}{in_part}{file_part}");
    let (text, talk_unshown, steps_unshown) = listed(
        &list,
        closest,
        within.is_some(),
        from.as_deref(),
        res.talk_total,
        res.step_total,
        &cmd_base,
        cap,
    );
    json!({
        "ok": true,
        "found": list,
        "closest": closest,
        "talk_not_shown": talk_unshown,
        "steps_not_shown": steps_unshown,
        "held_back": steps_unshown,
        "text": text,
    })
}

fn count_rows(
    db: &Connection,
    expr: &str,
    scope: &Scope<'_>,
    src_clause: Option<&str>,
) -> io::Result<usize> {
    let Some(m) = build_match(expr, scope.file) else {
        return Ok(0);
    };
    let extra = src_clause.map_or(String::new(), |c| format!(" AND {c}"));
    let sql = format!(
        "SELECT COUNT(*) FROM text
         WHERE text MATCH ?1 AND (?2 IS NULL OR id = ?2) AND (?3 IS NULL OR src = ?3)
         AND NOT (src = 'agent' AND trim(body) = 'NO_REPLY')
         AND (?4 IS NULL OR id IN (SELECT value FROM json_each(?4))){extra}"
    );
    let n: i64 = db
        .query_row(
            &sql,
            params![
                m,
                scope.within,
                scope.from,
                scope.only.map(|o| json!(o).to_string())
            ],
            |r| r.get(0),
        )
        .map_err(db_err)?;
    Ok(n.max(0) as usize)
}

fn query(
    db: &Connection,
    expr: &str,
    raw_q: &str,
    scope: &Scope<'_>,
    src_clause: Option<&str>,
    order: &str,
    limit: usize,
) -> io::Result<Vec<Value>> {
    let Some(m) = build_match(expr, scope.file) else {
        return Ok(vec![]);
    };
    let extra = src_clause.map_or(String::new(), |c| format!(" AND {c}"));
    let sql = format!(
        "SELECT id, at, src, ts, snippet(text, 4, char(2), char(3), '…', 16), files, body FROM text
         WHERE text MATCH ?1 AND (?2 IS NULL OR id = ?2) AND (?3 IS NULL OR src = ?3)
         AND NOT (src = 'agent' AND trim(body) = 'NO_REPLY')
         AND (?5 IS NULL OR id IN (SELECT value FROM json_each(?5))){extra}
         ORDER BY {order} LIMIT ?4"
    );
    let mut stmt = db.prepare(&sql).map_err(db_err)?;
    let rows = stmt
        .query_map(
            params![
                m,
                scope.within,
                scope.from,
                limit as i64,
                scope.only.map(|o| json!(o).to_string())
            ],
            |r| {
                let marked: String = r.get(4)?;
                let snippet: String = marked
                    .chars()
                    .filter(|c| ![OPEN, CLOSE].contains(c))
                    .collect();
                let snippet = snippet.split_whitespace().collect::<Vec<_>>().join(" ");
                Ok(json!({
                    "id": r.get::<_, String>(0)?,
                    "at": r.get::<_, String>(1)?,
                    "from": r.get::<_, String>(2)?,
                    "ts": r.get::<_, i64>(3)?,
                    "snippet": snippet,
                    "files": r.get::<_, String>(5)?,
                    "body": r.get::<_, String>(6)?,
                }))
            },
        )
        .map_err(db_err)?;
    let mut out = Vec::new();
    for row in rows {
        let mut h = row.map_err(db_err)?;
        let src = h["from"].as_str().unwrap_or("");
        let body = h["body"].as_str().unwrap_or("");
        if src == "agent" && core::fold::no_words(body) {
            continue;
        }
        if matches!(src, "worker" | "peer") {
            let snip = h["snippet"].as_str().unwrap_or("");
            if has_worker_furniture(snip) {
                match clean_snippet(body, raw_q) {
                    Some(c) => h["snippet"] = c.into(),
                    None => continue,
                }
            }
        }
        out.push(h);
    }
    Ok(out)
}

/// `search`'s text for the agent: talk hits first, tool/output/error capped after, truthful
/// unshown counts for both talk and step/output hits, respecting the caller adapter's `cap`.
#[allow(clippy::too_many_arguments)]
fn listed(
    list: &[Value],
    closest: bool,
    scoped: bool,
    from: Option<&str>,
    talk_total: usize,
    step_total: usize,
    cmd_base: &str,
    cap: usize,
) -> (String, usize, usize) {
    let head = "Nothing holds every word in one message. Closest, by any of the words, best match first:\n";
    let mut text = String::from(if closest { head } else { "" });
    let budget = cap.saturating_sub(320).max(512);
    let (mut shown_talk, mut shown_steps) = (0usize, 0usize);
    for h in list {
        let s = |k: &str| h[k].as_str().unwrap_or("").to_string();
        let line_body = match (s("line"), s("files")) {
            (l, f) if l.is_empty() => f,
            (l, _) => l,
        };
        let age = crate::agent::ago(h["ts"].as_u64().unwrap_or(0));
        let (at, src, title) = (s("ref"), s("from"), s("title"));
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
        let entry = if scoped {
            format!("{at} · {src} · {age}\n  {line_body}\n{newer}")
        } else {
            format!("{at} · {src} · {age} · {title}\n  {line_body}\n{newer}")
        };
        let room = budget.saturating_sub(text.len());
        if entry.len() > room {
            let first = text.len() == if closest { head.len() } else { 0 };
            if first {
                text.extend(entry.chars().take(room / 4));
                if from.is_none() && matches!(src.as_str(), "tool" | "output" | "error") {
                    shown_steps += 1;
                } else {
                    shown_talk += 1;
                }
            }
            break;
        }
        text += &entry;
        if from.is_none() && matches!(src.as_str(), "tool" | "output" | "error") {
            shown_steps += 1;
        } else {
            shown_talk += 1;
        }
    }
    if list.is_empty() {
        text = "Nothing holds every word in one message. Try fewer words.\n".into();
    }
    let talk_unshown = talk_total.saturating_sub(shown_talk);
    let steps_unshown = step_total.saturating_sub(shown_steps);
    let narrow = match (scoped, from.is_some()) {
        (true, true) => "more words or --file <path>",
        (true, false) => "--from user|agent|worker|peer, more words, or --file <path>",
        (false, true) => "--in <id>, more words, or --file <path>",
        (false, false) => "--in <id>, --from user|agent|worker|peer, or more words",
    };
    if let Some(f) = from {
        if talk_unshown > 0 {
            text += &format!("({talk_unshown} more {f} matches not shown; narrow with {narrow})\n");
        }
    } else {
        if talk_unshown > 0 {
            text +=
                &format!("({talk_unshown} more talk matches not shown; narrow with {narrow})\n");
        }
        if steps_unshown > 0 {
            text += &format!(
                "({steps_unshown} tool/output/error matches not shown; run `{cmd_base} --from output`, `--from tool`, or `--from error` (up to {FOUND} each))\n"
            );
        }
    }
    (text, talk_unshown, steps_unshown)
}
