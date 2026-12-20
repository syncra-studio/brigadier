//! In-flight request coalescing, cross-process cache locking, stale/partial/cursor guards,
//! and normalized identity deduplication for `Pr::search`.

use super::super::cache::auth_issue;
use super::super::prs::mark;
use super::super::query::search_row;
use super::super::repo::{hosted_slug, split_pr_url};
use super::super::view::{keep, read_kept};
use super::super::{Pr, Repo};
use super::{KEPT, kept_key, path};
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io;
use std::path::PathBuf;
use std::sync::{Arc, Condvar, LazyLock, Mutex};

const STALE_CURSOR: &str = "Refresh pull requests to load more.";

type SearchRead = Result<(Value, Option<String>), String>;

pub(super) struct Target<'a> {
    pub review: bool,
    pub home: &'a Repo,
    pub scope: &'a [String],
}

struct CommitCtx<'a> {
    after: Option<&'a str>,
    started_at: u64,
    home: &'a Repo,
    auth_host: &'a str,
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct FlightKey {
    dir: PathBuf,
    review: bool,
    home: String,
    scope: Vec<String>,
    account: Option<String>,
    query: String,
    after: Option<String>,
}

struct Flight {
    done: Mutex<Option<Result<Value, String>>>,
    ready: Condvar,
}

impl Flight {
    fn new() -> Self {
        Self {
            done: Mutex::new(None),
            ready: Condvar::new(),
        }
    }

    fn finish(&self, result: Result<Value, String>) {
        let mut done = self.done.lock().unwrap_or_else(|e| e.into_inner());
        if done.is_none() {
            *done = Some(result);
            self.ready.notify_all();
        }
    }

    fn wait(&self) -> Result<Value, String> {
        let mut done = self.done.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if let Some(res) = done.as_ref() {
                return res.clone();
            }
            done = self.ready.wait(done).unwrap_or_else(|e| e.into_inner());
        }
    }
}

static IN_FLIGHT: LazyLock<Mutex<HashMap<FlightKey, Arc<Flight>>>> = LazyLock::new(Mutex::default);

fn remove_flights(owned: &[(FlightKey, Arc<Flight>)]) {
    let mut map = IN_FLIGHT.lock().unwrap_or_else(|e| e.into_inner());
    for (key, flight) in owned {
        if map.get(key).is_some_and(|cur| Arc::ptr_eq(cur, flight)) {
            map.remove(key);
        }
    }
}

/// Ensures every claimed in-flight entry is removed and waiters are woken even on panic.
struct FlightGuard {
    owned: Vec<(FlightKey, Arc<Flight>)>,
}

impl FlightGuard {
    fn resolve(mut self, results: Vec<Result<Value, String>>) {
        let owned = std::mem::take(&mut self.owned);
        remove_flights(&owned);
        let mut results = results.into_iter();
        for (_, flight) in owned {
            let res = results
                .next()
                .unwrap_or_else(|| Err("The search stopped.".into()));
            flight.finish(res);
        }
    }
}

impl Drop for FlightGuard {
    fn drop(&mut self) {
        if self.owned.is_empty() {
            return;
        }
        let owned = std::mem::take(&mut self.owned);
        remove_flights(&owned);
        for (_, flight) in owned {
            flight.finish(Err("The search stopped.".into()));
        }
    }
}

pub(super) fn scope_keys(pr: &Pr, repo: &Repo) -> Vec<String> {
    let mut keys: Vec<String> = pr
        .scope
        .iter()
        .chain(pr.scope.is_empty().then_some(repo))
        .map(repo_key)
        .collect();
    keys.sort();
    keys.dedup();
    keys
}

fn repo_key(repo: &Repo) -> String {
    format!(
        "{}:{}/{}",
        repo.name(),
        repo.host.to_ascii_lowercase(),
        repo.path.to_ascii_lowercase()
    )
}

fn claim_flights(
    pr: &Pr,
    target: &Target<'_>,
    queries: &[&str],
    after: Option<&str>,
) -> (Vec<Arc<Flight>>, Vec<String>, FlightGuard) {
    let home_key = repo_key(target.home);
    let after_key = after.map(String::from);
    let mut slots = Vec::with_capacity(queries.len());
    let mut owned_queries = Vec::new();
    let mut owned = Vec::new();
    let mut map = IN_FLIGHT.lock().unwrap_or_else(|e| e.into_inner());
    for &query in queries {
        let key = FlightKey {
            dir: pr.dir.clone(),
            review: target.review,
            home: home_key.clone(),
            scope: target.scope.to_vec(),
            account: pr.account.clone(),
            query: query.to_string(),
            after: after_key.clone(),
        };
        if let Some(flight) = map.get(&key) {
            slots.push(flight.clone());
        } else {
            let flight = Arc::new(Flight::new());
            map.insert(key.clone(), flight.clone());
            slots.push(flight.clone());
            owned_queries.push(query.to_string());
            owned.push((key, flight));
        }
    }
    drop(map);
    (slots, owned_queries, FlightGuard { owned })
}

/// Runs `Pr::search` with per-query in-flight coalescing, cross-process locking, and cache guards.
pub(super) fn run(
    pr: &Pr,
    target: &Target<'_>,
    queries: &[&str],
    after: Option<&str>,
    fetch: impl FnOnce(&[&str], &mut String) -> SearchRead,
) -> io::Result<Vec<Value>> {
    if queries.is_empty() {
        return Ok(Vec::new());
    }
    let (slots, owned_queries, guard) = claim_flights(pr, target, queries, after);
    if !owned_queries.is_empty() {
        let reader = pr.account.as_deref().filter(|_| target.review);
        let results = run_owned(pr, reader, target.home, &owned_queries, after, fetch);
        guard.resolve(results);
    }
    let mut found = Vec::with_capacity(slots.len());
    for slot in slots {
        found.push(slot.wait().map_err(io::Error::other)?);
    }
    Ok(found)
}

fn run_owned(
    pr: &Pr,
    reader: Option<&str>,
    home: &Repo,
    owned_queries: &[String],
    after: Option<&str>,
    fetch: impl FnOnce(&[&str], &mut String) -> SearchRead,
) -> Vec<Result<Value, String>> {
    let keys: Vec<String> = owned_queries.iter().map(|q| kept_key(q, reader)).collect();
    let mut results: Vec<Option<Value>> = vec![None; owned_queries.len()];
    let mut fetch_idx: Vec<usize> = Vec::with_capacity(owned_queries.len());
    if let Some(cursor) = after {
        let current = read_kept(path(&pr.dir));
        for (i, key) in keys.iter().enumerate() {
            let was = cached_entry(&current, key);
            if cursor_matches(was.as_ref(), cursor) {
                fetch_idx.push(i);
            } else {
                results[i] =
                    Some(was.unwrap_or_else(|| error_entry(key, STALE_CURSOR, &home.host)));
            }
        }
    } else {
        fetch_idx.extend(0..owned_queries.len());
    }
    if !fetch_idx.is_empty() {
        let to_fetch: Vec<&str> = fetch_idx
            .iter()
            .map(|&i| owned_queries[i].as_str())
            .collect();
        let started_at = now_ms();
        let mut only = String::new();
        let read = fetch(&to_fetch, &mut only);
        let auth_host = if only.is_empty() { &home.host } else { &only };
        let ctx = CommitCtx {
            after,
            started_at,
            home,
            auth_host,
        };
        let one = pr.one();
        let _held = one.lock().unwrap_or_else(|e| e.into_inner());
        let search_path = path(&pr.dir);
        let pr_dir = search_path.parent().unwrap_or(&pr.dir);
        let _file_lock = match crate::projects::lock(pr_dir, "search.lock") {
            Ok(lock) => Some(lock),
            Err(e) => {
                eprintln!("brigadier: locking {}: {e}", pr_dir.display());
                None
            }
        };
        let all = read_kept(search_path.clone());
        let mut persisted: Vec<Value> = Vec::new();
        let mut persisted_keys: Vec<&str> = Vec::new();
        for (pos, &i) in fetch_idx.iter().enumerate() {
            let key = &keys[i];
            let was = cached_entry(&all, key);
            let (entry, persist) = merge_query(key, was, &read, pos, &ctx);
            if persist {
                persisted.push(entry.clone());
                persisted_keys.push(key.as_str());
            }
            results[i] = Some(entry);
        }
        if !persisted.is_empty() {
            let older = (all["queries"].as_array().into_iter().flatten())
                .filter(|q| {
                    q["query"]
                        .as_str()
                        .is_none_or(|name| !persisted_keys.contains(&name))
                })
                .cloned();
            let kept: Vec<Value> = persisted.into_iter().chain(older).take(KEPT).collect();
            keep(&search_path, &json!({"queries": kept}));
        }
    }
    results
        .into_iter()
        .map(|entry| entry.ok_or_else(|| "The search stopped.".into()))
        .collect()
}

fn merge_query(
    query: &str,
    was: Option<Value>,
    read: &SearchRead,
    idx: usize,
    ctx: &CommitCtx<'_>,
) -> (Value, bool) {
    let was_ok_at = was.as_ref().and_then(|w| w["okAt"].as_u64());
    if was_ok_at.is_some_and(|ok_at| ctx.started_at < ok_at) {
        return (was.unwrap_or(Value::Null), false);
    }
    if let Some(cursor) = ctx.after
        && !cursor_matches(was.as_ref(), cursor)
    {
        return match was {
            Some(was) => (was, false),
            None => (error_entry(query, STALE_CURSOR, ctx.auth_host), false),
        };
    }
    match read {
        Err(why) => keep_error(query, was, why, ctx.auth_host),
        Ok((data, partial)) => {
            let list = &data[format!("l{idx}")];
            if !list.is_object() {
                let why = data[format!("e{idx}")]
                    .as_str()
                    .or(partial.as_deref())
                    .unwrap_or("The search failed.");
                return keep_error(query, was, why, ctx.auth_host);
            }
            if let Some(why) = partial.as_deref() {
                if was_ok_at.is_some() || ctx.after.is_some() {
                    return keep_error(query, was, why, ctx.auth_host);
                }
                let prs = dedup_rows(kept_rows(&was).chain(page_rows(list, ctx.home)), ctx.home);
                let err_val = Value::from(why);
                let issue = auth_issue(ctx.auth_host, &err_val);
                return (
                    json!({"query": query, "okAt": null, "error": err_val, "authIssue": issue, "prs": prs, "next": null}),
                    true,
                );
            }
            let page = page_rows(list, ctx.home);
            let prs = match ctx.after {
                Some(_) => dedup_rows(kept_rows(&was).chain(page), ctx.home),
                None => dedup_rows(page, ctx.home),
            };
            (
                json!({"query": query, "okAt": ctx.started_at, "error": null, "authIssue": null, "prs": prs, "next": next_cursor(list)}),
                true,
            )
        }
    }
}

fn keep_error(query: &str, was: Option<Value>, why: &str, auth_host: &str) -> (Value, bool) {
    match was {
        Some(was) => (with_error(was, why, auth_host), true),
        None => (error_entry(query, why, auth_host), true),
    }
}

fn kept_rows(was: &Option<Value>) -> impl Iterator<Item = Value> + '_ {
    was.as_ref()
        .and_then(|w| w["prs"].as_array())
        .into_iter()
        .flatten()
        .cloned()
}

fn cached_entry(all: &Value, query: &str) -> Option<Value> {
    all["queries"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|q| q.is_object() && q["query"].as_str() == Some(query) && q["prs"].is_array())
        .cloned()
}

fn cursor_matches(was: Option<&Value>, cursor: &str) -> bool {
    !cursor.is_empty() && was.and_then(|w| w["next"].as_str()) == Some(cursor)
}

fn next_cursor(list: &Value) -> Option<&str> {
    let info = &list["pageInfo"];
    (info["hasNextPage"] == true)
        .then(|| info["endCursor"].as_str().filter(|s| !s.is_empty()))
        .flatten()
}

fn with_error(mut was: Value, why: &str, auth_host: &str) -> Value {
    let err_val = Value::from(why);
    if was.get("okAt").is_none() {
        was["okAt"] = Value::Null;
    }
    if was.get("next").is_none() {
        was["next"] = Value::Null;
    }
    was["authIssue"] = auth_issue(auth_host, &err_val);
    was["error"] = err_val;
    was
}

fn error_entry(query: &str, why: &str, auth_host: &str) -> Value {
    let err_val = Value::from(why);
    let issue = auth_issue(auth_host, &err_val);
    json!({
        "query": query,
        "okAt": null,
        "error": err_val,
        "authIssue": issue,
        "prs": [],
        "next": null,
    })
}

fn page_rows<'a>(list: &'a Value, home: &'a Repo) -> impl Iterator<Item = Value> + 'a {
    list["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|p| p["number"].is_u64())
        .map(move |p| mark(search_row(p), home))
}

fn row_identity(row: &Value, home: &Repo) -> String {
    if let Some((host, path, tail)) = row["url"].as_str().and_then(split_pr_url)
        && let Some(number) = tail.split(['/', '?', '#']).next().filter(|n| !n.is_empty())
    {
        return format!(
            "{}/{}#{number}",
            host.to_ascii_lowercase(),
            path.to_ascii_lowercase()
        );
    }
    if let Some(named) = row["ref"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
        return named.to_ascii_lowercase();
    }
    if let Some(url) = row["url"]
        .as_str()
        .map(|s| s.trim().trim_end_matches('/'))
        .filter(|s| !s.is_empty())
    {
        return url.to_ascii_lowercase();
    }
    let number = row["number"].as_u64().unwrap_or(0);
    if let Some(repo) = row["repo"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if hosted_slug(repo) || home.host.is_empty() {
            return format!("{}#{number}", repo.to_ascii_lowercase());
        }
        return format!(
            "{}/{}#{number}",
            home.host.to_ascii_lowercase(),
            repo.to_ascii_lowercase()
        );
    }
    if !home.host.is_empty() && !home.path.is_empty() {
        return format!(
            "{}/{}#{number}",
            home.host.to_ascii_lowercase(),
            home.path.to_ascii_lowercase()
        );
    }
    format!("#{number}")
}

fn row_freshness(row: &Value) -> (u64, u64) {
    (
        row["updatedAtMs"].as_u64().unwrap_or(0),
        row["mergedAtMs"].as_u64().unwrap_or(0),
    )
}

fn dedup_rows(rows: impl IntoIterator<Item = Value>, home: &Repo) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    let mut seen: HashMap<String, usize> = HashMap::new();
    for row in rows {
        let id = row_identity(&row, home);
        if let Some(&idx) = seen.get(&id) {
            if row_freshness(&row) >= row_freshness(&out[idx]) {
                out[idx] = row;
            }
        } else {
            seen.insert(id, out.len());
            out.push(row);
        }
    }
    out
}
