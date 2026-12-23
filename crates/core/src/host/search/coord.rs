//! In-flight request coalescing, cross-process cache locking, stale/partial/cursor guards,
//! and normalized identity deduplication for `Pr::search`.

use super::super::cache::auth_issue;
use super::super::prs::mark;
use super::super::query::search_row;
use super::super::repo::{hosted_slug, split_pr_url};
use super::super::view::{keep, read_kept};
use super::super::{Pr, Repo};
use super::{KEPT, folders::pages_in, kept_key, path};
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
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
    write_seq: u64,
    done: Mutex<Option<Result<Value, String>>>,
    ready: Condvar,
}

impl Flight {
    fn new(write_seq: u64) -> Self {
        Self {
            write_seq,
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
static WRITE_SEQS: LazyLock<Mutex<HashMap<PathBuf, u64>>> = LazyLock::new(Mutex::default);

fn write_seq_dir(data: &Path) -> PathBuf {
    super::super::dir(data, super::super::REVIEW).join("pr")
}

fn read_write_seq_file(dir: &Path) -> u64 {
    std::fs::read_to_string(dir.join("write.seq"))
        .ok()
        .and_then(|raw| raw.trim().parse::<u64>().ok())
        .unwrap_or(0)
}

pub(super) fn current_write_seq(data: &Path) -> u64 {
    let dir = write_seq_dir(data);
    let file_seq = read_write_seq_file(&dir);
    let mut map = WRITE_SEQS.lock().unwrap_or_else(|e| e.into_inner());
    let entry = map.entry(dir).or_insert(0);
    *entry = (*entry).max(file_seq);
    *entry
}

/// Advances the shared write generation for `data` after a PR mutation so post-write searches fetch fresh.
pub(super) fn note_write(data: &Path) {
    let dir = write_seq_dir(data);
    let _lock = crate::projects::lock(&dir, "write.lock")
        .inspect_err(|e| eprintln!("brigadier: locking {}: {e}", dir.display()))
        .ok();
    let file_seq = read_write_seq_file(&dir);
    let next = {
        let mut map = WRITE_SEQS.lock().unwrap_or_else(|e| e.into_inner());
        let entry = map.entry(dir.clone()).or_insert(0);
        *entry = (*entry).max(file_seq).saturating_add(1);
        *entry
    };
    let seq_path = dir.join("write.seq");
    if let Err(e) = crate::write_atomic(&seq_path, next.to_string().as_bytes()) {
        eprintln!("brigadier: writing {}: {e}", seq_path.display());
    }
}

fn remove_flight(key: &FlightKey, flight: &Arc<Flight>) {
    let mut map = IN_FLIGHT.lock().unwrap_or_else(|e| e.into_inner());
    if map.get(key).is_some_and(|cur| Arc::ptr_eq(cur, flight)) {
        map.remove(key);
    }
}

/// Ensures a claimed in-flight entry is removed and waiters are woken even on panic.
struct FlightGuard {
    owned: Option<(FlightKey, Arc<Flight>)>,
}

impl FlightGuard {
    fn resolve(mut self, result: Result<Value, String>) {
        if let Some((key, flight)) = self.owned.take() {
            remove_flight(&key, &flight);
            flight.finish(result);
        }
    }
}

impl Drop for FlightGuard {
    fn drop(&mut self) {
        if let Some((key, flight)) = self.owned.take() {
            remove_flight(&key, &flight);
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

/// Runs `Pr::search` with per-query in-flight coalescing, cross-process locking, and cache guards.
pub(super) fn run(
    pr: &Pr,
    target: &Target<'_>,
    queries: &[&str],
    after: Option<&str>,
    fetch: impl Fn(&[&str], &mut String) -> SearchRead + Sync,
) -> io::Result<Vec<Value>> {
    if queries.is_empty() {
        return Ok(Vec::new());
    }
    let need_seq = current_write_seq(&pr.data);
    let home_key = repo_key(target.home);
    let reader = pr.account.as_deref().filter(|_| target.review);
    let one = |query: &str| {
        let key = FlightKey {
            dir: pr.dir.clone(),
            review: target.review,
            home: home_key.clone(),
            scope: target.scope.to_vec(),
            account: pr.account.clone(),
            query: query.to_string(),
            after: after.map(String::from),
        };
        run_one(pr, reader, target.home, key, query, after, need_seq, &fetch)
    };
    if let &[query] = queries {
        return Ok(vec![one(query).map_err(io::Error::other)?]);
    }
    let results: Vec<Result<Value, String>> = std::thread::scope(|s| {
        let one = &one;
        let handles: Vec<_> = queries
            .iter()
            .map(|&query| s.spawn(move || one(query)))
            .collect();
        handles
            .into_iter()
            .map(|h| {
                h.join()
                    .unwrap_or_else(|_| Err("The search stopped.".into()))
            })
            .collect()
    });
    results
        .into_iter()
        .map(|res| res.map_err(io::Error::other))
        .collect()
}

#[allow(clippy::too_many_arguments)]
fn run_one(
    pr: &Pr,
    reader: Option<&str>,
    home: &Repo,
    key: FlightKey,
    query: &str,
    after: Option<&str>,
    need_seq: u64,
    fetch: &(impl Fn(&[&str], &mut String) -> SearchRead + Sync),
) -> Result<Value, String> {
    loop {
        let seq = current_write_seq(&pr.data);
        let existing = {
            let mut map = IN_FLIGHT.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(flight) = map.get(&key) {
                Some(flight.clone())
            } else {
                let flight = Arc::new(Flight::new(seq));
                map.insert(key.clone(), flight.clone());
                drop(map);
                let guard = FlightGuard {
                    owned: Some((key, flight)),
                };
                let res = fetch_and_commit(pr, reader, home, query, after, fetch);
                guard.resolve(res.clone());
                return res;
            }
        };
        if let Some(flight) = existing {
            if flight.write_seq >= need_seq {
                return flight.wait();
            }
            let _ = flight.wait();
        }
    }
}

fn fetch_and_commit(
    pr: &Pr,
    reader: Option<&str>,
    home: &Repo,
    query: &str,
    after: Option<&str>,
    fetch: &(impl Fn(&[&str], &mut String) -> SearchRead + Sync),
) -> Result<Value, String> {
    let kept = kept_key(query, reader);
    if let Some(cursor) = after {
        let current = read_kept(path(&pr.dir));
        let was = cached_entry(&current, &kept);
        if !cursor_matches(was.as_ref(), cursor) {
            return Ok(was.unwrap_or_else(|| error_entry(&kept, STALE_CURSOR, &home.host)));
        }
    }
    let started_at = now_ms();
    let mut only = String::new();
    let read = fetch(&[query], &mut only);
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
    let _file_lock = crate::projects::lock(pr_dir, "search.lock")
        .inspect_err(|e| eprintln!("brigadier: locking {}: {e}", pr_dir.display()))
        .ok();
    let all = read_kept(search_path.clone());
    let was = cached_entry(&all, &kept);
    let (entry, persist) = merge_query(&kept, was.clone(), &read, &ctx);
    if persist {
        let older = (all["queries"].as_array().into_iter().flatten())
            .filter(|q| q["query"].as_str() != Some(kept.as_str()))
            .cloned();
        let kept_all: Vec<Value> = std::iter::once(entry.clone())
            .chain(older)
            .take(KEPT)
            .collect();
        keep(&search_path, &json!({"queries": kept_all}));
        let moved = |old: Value| ["prs", "error", "next"].iter().any(|k| old[k] != entry[k]);
        if pr.id == super::super::REVIEW && was.is_none_or(moved) {
            super::pulls_moved();
        }
    }
    Ok(entry)
}

fn merge_query(
    query: &str,
    was: Option<Value>,
    read: &SearchRead,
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
            let list = &data["l0"];
            if !list.is_object() {
                let why = data["e0"]
                    .as_str()
                    .or(partial.as_deref())
                    .unwrap_or("The search failed.");
                return keep_error(query, was, why, ctx.auth_host);
            }
            if let Some(why) = partial.as_deref() {
                if was_ok_at.is_some() || ctx.after.is_some() {
                    return keep_error(query, was, why, ctx.auth_host);
                }
                let prs = dedup_rows(page_rows(list, ctx.home), ctx.home);
                let err_val = Value::from(why);
                let issue = auth_issue(ctx.auth_host, &err_val);
                return (
                    json!({"query": query, "okAt": null, "error": err_val, "authIssue": issue, "prs": prs, "next": null}),
                    true,
                );
            }
            let page = page_rows(list, ctx.home);
            let pages = (ctx.after.and(was.as_ref())).map_or(pages_in(data), |w| pages_in(w) + 1);
            let prs = match ctx.after {
                Some(_) => dedup_rows(kept_rows(&was).chain(page), ctx.home),
                None => dedup_rows(page, ctx.home),
            };
            (
                json!({"query": query, "okAt": ctx.started_at, "error": null, "authIssue": null, "prs": prs, "next": next_cursor(list), "pages": pages}),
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

pub(super) fn next_cursor(list: &Value) -> Option<&str> {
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
    json!({"query": query, "okAt": null, "error": err_val, "authIssue": issue, "prs": [], "next": null})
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
