//! Identity, scoping, freshness, and check-preservation helpers for per-session `prs.json`.

use super::super::{Repo, hosted_slug, ref_of, row, slug, split_pr_url};
use super::Key;
use serde_json::{Map, Value};
use std::time::Duration;

/// How long a closed PR or unresolved lookup is skipped on background watches before re-checking.
pub(super) const CLOSED_RECHECK_MS: u64 = 30 * 60 * 1000;
pub(super) const CLOSED_RECHECK: Duration = Duration::from_secs(30 * 60);
pub(super) const MAX_MEM_CACHE: usize = 512;

const CHECK_FIELDS: [&str; 8] = [
    "failed",
    "running",
    "passed",
    "cancelled",
    "skipped",
    "checks",
    "failedChecks",
    "failedCheckItems",
];

/// Lowercase repository scope recorded on `prs.json` (`host/path`, or `host` for a folder chat).
pub(super) fn scope_key(repo: &Repo, chat: bool) -> String {
    if chat {
        repo.host.to_ascii_lowercase()
    } else {
        repo.key().to_ascii_lowercase()
    }
}

/// Whether `kept` was written for `repo`'s scope (legacy files without `repo` are checked by URL).
pub(super) fn same_scope(kept: &Value, repo: &Repo, chat: bool) -> bool {
    if let Some(was) = kept["repo"].as_str() {
        return was.eq_ignore_ascii_case(&scope_key(repo, chat));
    }
    kept["prs"].as_array().into_iter().flatten().all(|p| {
        if !p["repo"].is_null() {
            return true;
        }
        p["url"]
            .as_str()
            .and_then(split_pr_url)
            .is_none_or(|(host, path, _)| {
                host.eq_ignore_ascii_case(&repo.host)
                    && (chat || path.eq_ignore_ascii_case(&repo.path))
            })
    })
}

/// Normalizes a PR key for `repo`'s host and repository; drops invalid or cross-host keys.
pub(super) fn key_for_repo((other, n): Key, repo: &Repo, chat: bool) -> Option<Key> {
    if n == 0 {
        return None;
    }
    match other {
        None if chat => None,
        None => Some((None, n)),
        Some(r) => {
            let r = r.trim().to_ascii_lowercase();
            let path = if hosted_slug(&r) {
                let (host, path) = r.split_once('/')?;
                if !host.eq_ignore_ascii_case(&repo.host) {
                    return None;
                }
                path.to_string()
            } else if slug(&r) {
                r
            } else {
                return None;
            };
            if !chat && path.eq_ignore_ascii_case(&repo.path) {
                Some((None, n))
            } else {
                Some((Some(path), n))
            }
        }
    }
}

/// Extracts `row`'s normalized key under `repo`, rejecting cross-host rows and stale own-repo rows
/// whose URL points at a different repository after a remote change.
pub(super) fn row_key_for_repo(row: &Value, repo: &Repo, chat: bool) -> Option<Key> {
    if let Some((host, path, tail)) = row["url"].as_str().and_then(split_pr_url) {
        if !host.eq_ignore_ascii_case(&repo.host) {
            return None;
        }
        let n = row["number"]
            .as_u64()
            .filter(|n| *n > 0)
            .or_else(|| tail.split(['/', '?', '#']).next()?.parse().ok())
            .filter(|n| *n > 0)?;
        if !chat && row["repo"].is_null() && !path.eq_ignore_ascii_case(&repo.path) {
            return None;
        }
        return if !chat && path.eq_ignore_ascii_case(&repo.path) {
            Some((None, n))
        } else {
            Some((Some(path.to_ascii_lowercase()), n))
        };
    }
    let n = row["number"].as_u64().filter(|n| *n > 0)?;
    key_for_repo((row["repo"].as_str().map(String::from), n), repo, chat)
}

/// Canonical lowercase `host/owner/name#n` identity for a PR row.
pub(super) fn row_ref(row: &Value, fallback: Option<&Repo>) -> Option<String> {
    if let Some(r) = row["url"].as_str().and_then(ref_of) {
        return Some(r.to_ascii_lowercase());
    }
    let n = row["number"].as_u64().filter(|n| *n > 0)?;
    match row["repo"].as_str() {
        Some(r) if hosted_slug(r) => Some(format!("{}#{n}", r.to_ascii_lowercase())),
        Some(r) if slug(r) => {
            let repo = fallback?;
            Some(format!(
                "{}/{}#{n}",
                repo.host.to_ascii_lowercase(),
                r.to_ascii_lowercase()
            ))
        }
        None => {
            let repo = fallback.filter(|r| !r.path.is_empty())?;
            Some(format!(
                "{}/{}#{n}",
                repo.host.to_ascii_lowercase(),
                repo.path.to_ascii_lowercase()
            ))
        }
        _ => None,
    }
}

/// Stable deduplication key for `sort`: canonical full ref, else normalized URL or local fallback.
pub(super) fn dedup_key(row: &Value) -> String {
    if let Some(r) = row_ref(row, None) {
        return r;
    }
    if let Some(url) = row["url"].as_str().filter(|u| !u.is_empty()) {
        return url.trim_end_matches('/').to_ascii_lowercase();
    }
    format!(
        "local:{}#{}",
        row["repo"].as_str().unwrap_or("").to_ascii_lowercase(),
        row["number"].as_u64().unwrap_or(0)
    )
}

pub(super) fn row_health(r: &Value) -> &'static str {
    let count = |k: &str| r[k].as_u64().and_then(|n| usize::try_from(n).ok());
    row::health(&row::Facts {
        failed: count("failed"),
        running: count("running"),
        cancelled: count("cancelled"),
        conflicts: r["mergeable"] == false || r["mergeState"] == "dirty",
        changes: r["review"] == "changes_requested",
        behind: r["mergeState"] == "behind",
    })
}

/// Builds a GitHub `prs.json` row; missing or null `statusCheckRollup` stays unknown (`failed: null`,
/// never `ready`) so prior same-SHA checks can be preserved.
pub(super) fn gh_row(pr: &Value) -> Value {
    let mut r = row::row(pr);
    let has_rollup =
        pr["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["contexts"]["nodes"].is_array();
    if r["state"] == "open" && !has_rollup {
        for field in CHECK_FIELDS {
            r[field] = Value::Null;
        }
        r["health"] = row_health(&r).into();
    }
    r
}

/// Preserves prior checks from the same PR and non-empty head SHA when `failed` is null, and ensures
/// an open row with unknown checks is never marked `ready`.
pub(super) fn preserve_checks(was: Option<&Value>, fresh: &mut Value) {
    if fresh["state"] != "open" {
        return;
    }
    if fresh["failed"].is_null() {
        let same_head = fresh["head"]
            .as_str()
            .filter(|h| !h.is_empty())
            .is_some_and(|h| was.and_then(|o| o["head"].as_str()) == Some(h));
        if let Some(o) = was.filter(|o| same_head && !o["failed"].is_null()) {
            for field in CHECK_FIELDS {
                fresh[field] = o[field].clone();
            }
        }
        fresh["health"] = row_health(fresh).into();
    } else if fresh["health"] == "unknown" {
        fresh["health"] = row_health(fresh).into();
    }
}

/// Whether `fresh` is strictly older than `was` and must not supersede it.
pub(super) fn is_older_row(was: &Value, fresh: &Value, read_started: Option<u64>) -> bool {
    if was["state"] == "merged" && fresh["state"] != "merged" {
        return true;
    }
    if let (Some(old_upd), Some(new_upd)) =
        (was["updatedAtMs"].as_i64(), fresh["updatedAtMs"].as_i64())
        && old_upd > new_upd
    {
        return true;
    }
    if let (Some(fetched), Some(started)) = (was["fetchedAtMs"].as_u64(), read_started)
        && fetched > started
    {
        return true;
    }
    false
}

/// Row equality ignoring timestamp-only metadata (`viewedAtMs`, `fetchedAtMs`).
pub(super) fn row_body_eq(a: &Value, b: &Value) -> bool {
    let (Some(ma), Some(mb)) = (a.as_object(), b.as_object()) else {
        return a == b;
    };
    let ignore = |k: &str| matches!(k, "viewedAtMs" | "fetchedAtMs");
    let same = |left: &Map<String, Value>, right: &Map<String, Value>| {
        left.iter()
            .filter(|(k, _)| !ignore(k))
            .all(|(k, v)| right.get(k) == Some(v))
    };
    same(ma, mb) && same(mb, ma)
}

pub(super) fn rows_body_eq(a: &Value, b: &Value) -> bool {
    match (a.as_array(), b.as_array()) {
        (Some(a), Some(b)) => a.len() == b.len() && a.iter().zip(b).all(|(x, y)| row_body_eq(x, y)),
        _ => a == b,
    }
}

pub(super) fn fresh_closed(row: &Value, kept: &Value, now: u64) -> bool {
    row["fetchedAtMs"]
        .as_u64()
        .or_else(|| kept["okAt"].as_u64())
        .is_some_and(|at| now.saturating_sub(at) < CLOSED_RECHECK_MS)
}
