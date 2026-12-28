//! The one PR read GitLab and Bitbucket share: which PRs are a session's, their checks, and a
//! file's two sides. Each host brings only its own calls and shapes (`Reader`) [D1030].

use super::prs::{Key, kept, mark, row_key_for_repo, same_scope, scoped_key, sort};
use super::review::unapply;
use super::row::{ChecksRead, carry_checks};
use super::view::{kept_files, kept_view};
use super::{Pr, Repo, cache, failed};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::io;
use std::process::Output;
use std::thread;

const MAX_CONCURRENT: usize = 6;

/// One host's calls, and where its PRs say what.
pub(super) trait Reader: Sync + Sized {
    const HOST: &str;
    /// What the host calls a PR.
    const NOUN: &str;
    /// JSON pointers into its PR.
    const NUMBER: &str;
    const HEAD: &str;
    const BASE: &str;
    const MERGE_COMMIT: &str;

    /// Ready to read as `account`, or why it can't.
    fn open(pr: &Pr, account: Option<&str>, repo: &Repo) -> Result<Self, String>;
    /// `branch`'s latest open or merged PRs, as an array.
    fn list(&self, repo: &Repo, branch: &str, merged: bool) -> Result<Value, String>;
    fn one(&self, repo: &Repo, number: u64) -> Result<Value, String>;
    fn checks(&self, repo: &Repo, pr: &Value) -> ChecksRead;
    /// `path` whole at `commit`; the inner error is the host saying it isn't there.
    fn file(&self, repo: &Repo, path: &str, commit: &str)
    -> Result<Result<String, String>, String>;
    fn state(pr: &Value) -> &'static str;
    fn belongs(pr: &Value, repo: &Repo, branch: &str, head: Option<&str>) -> bool;
    /// Whether it is surely this branch's: from the same repository, or at the same commit.
    fn exact(pr: &Value, repo: &Repo, head: Option<&str>) -> bool;
    fn row(pr: &Value, checks: Option<&[Value]>) -> Value;
}

/// A host CLI's reply, or why it failed. Only a failure can say the host's rate limit was hit: a
/// reply may hold the same words in a file or a description.
pub(super) fn reply(host: &str, out: Output) -> Result<Vec<u8>, String> {
    if out.status.success() {
        return Ok(out.stdout);
    }
    let said = [&out.stdout, &out.stderr].map(|s| String::from_utf8_lossy(s));
    if cache::is_rate_limit(&said.join("\n")) {
        cache::note_rate_limit(host);
    }
    Err(failed(&out))
}

fn text<'a>(pr: &'a Value, at: &str) -> Option<&'a str> {
    pr.pointer(at).and_then(Value::as_str)
}

/// `read` of each item in order, a few at a time; one that panicked is left out.
fn read_all<T: Sync, O: Send>(items: &[T], read: impl Fn(&T) -> O + Sync) -> Vec<O> {
    let read = &read;
    thread::scope(|s| {
        let mut out = Vec::new();
        for chunk in items.chunks(MAX_CONCURRENT) {
            let running: Vec<_> = (chunk.iter())
                .map(|item| s.spawn(move || read(item)))
                .collect();
            out.extend(running.into_iter().filter_map(|h| h.join().ok()));
        }
        out
    })
}

/// Reads the branch's PRs and any touched/attached PRs for `prs.json`.
pub(super) fn read_branch_and_touched<R: Reader>(
    pr: &Pr,
    repo: &Repo,
    found: Vec<Key>,
) -> Result<(Vec<Value>, Option<String>), String> {
    let host = R::open(pr, pr.account.as_deref(), repo)?;
    let old = kept(&pr.dir);
    let chat = pr.branch.is_empty();
    let scoped = same_scope(&old, repo, chat);
    let old_rows: Vec<(Key, &Value)> = if scoped || chat {
        old["prs"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|p| scoped || p["url"].as_str().and_then(super::split_pr_url).is_some())
            .filter_map(|p| row_key_for_repo(p, repo, chat).map(|k| (k, p)))
            .collect()
    } else {
        Vec::new()
    };
    let numbers: BTreeSet<Key> = old_rows
        .iter()
        .filter(|(_, p)| p["live"] == true || p["state"] == "open" || !p["repo"].is_null())
        .map(|(k, _)| k.clone())
        .chain(found.into_iter().filter_map(|k| scoped_key(k, repo, chat)))
        .chain(super::create::attached_for(&pr.dir, repo, chat, &old))
        .collect();
    let was = |k: &Key| old_rows.iter().find(|(ok, _)| ok == k).map(|(_, p)| *p);
    let merged_was = |k: &Key| {
        old_rows
            .iter()
            .find(|(ok, p)| ok == k && p["state"] == "merged")
            .map(|(_, p)| *p)
    };

    let (open_prs, merged_prs, mut missed) = if chat {
        (Vec::new(), Vec::new(), None)
    } else {
        let (open, merged) = thread::scope(|s| {
            let open = s.spawn(|| host.list(repo, &pr.branch, false));
            let merged = s.spawn(|| host.list(repo, &pr.branch, true));
            let stopped = |which| Err(format!("{} {which} {} read stopped.", R::HOST, R::NOUN));
            (
                open.join().unwrap_or_else(|_| stopped("open")),
                merged.join().unwrap_or_else(|_| stopped("merged")),
            )
        });
        let open = open?
            .as_array()
            .cloned()
            .ok_or_else(|| format!("The host didn't list this branch's {}s.", R::NOUN))?;
        match merged {
            Ok(v) => (open, v.as_array().cloned().unwrap_or_default(), None),
            Err(why) => (open, Vec::new(), Some(why)),
        }
    };

    let local_head = (!chat).then(|| pr.local_head()).flatten();
    let head = local_head.as_deref();
    let mine =
        |p: &&Value, state: &str| R::state(p) == state && R::belongs(p, repo, &pr.branch, head);
    let mine_open: Vec<&Value> = open_prs.iter().filter(|p| mine(p, "open")).collect();
    // The open one into the base, else any open one (preferring same-repo/same-commit over forks) [D1287].
    let exact = |p: &&&Value| R::exact(p, repo, head);
    let to_base = |p: &&&Value| text(p, R::BASE) == Some(&pr.base);
    let open = (mine_open.iter().filter(exact).find(to_base))
        .or_else(|| mine_open.iter().find(to_base))
        .or_else(|| mine_open.iter().find(exact))
        .or_else(|| mine_open.first())
        .copied();
    let open_number = open.and_then(|p| p.pointer(R::NUMBER)?.as_u64());
    if !chat {
        super::note_open(&pr.id, &pr.branch, open_number);
    }
    for p in merged_prs.iter().filter(|p| mine(p, "merged")) {
        if let (Some(h), Some(c), Some(b)) =
            (text(p, R::HEAD), text(p, R::MERGE_COMMIT), text(p, R::BASE))
        {
            pr.record_merge_oid(h, c, b);
        }
    }

    let at = |(other, _): &Key| match other {
        Some(other) => repo.at(other),
        None => repo.clone(),
    };
    let to_fetch: Vec<&Key> = (numbers.iter().rev())
        .filter(|k| !(k.0.is_none() && open_number == Some(k.1)) && merged_was(k).is_none())
        .collect();
    let fetched = read_all(&to_fetch, |k| (*k, host.one(&at(k), k.1)));

    let mut raw_items: Vec<(Repo, Value)> = Vec::new();
    raw_items.extend(open.map(|p| (repo.clone(), p.clone())));
    let mut rows: Vec<Value> = Vec::new();
    for k in numbers.iter().rev() {
        if let Some(was) = merged_was(k) {
            rows.push(was.clone());
            continue;
        }
        match fetched.iter().find(|(fk, _)| *fk == k) {
            Some((_, Ok(val))) => raw_items.push((at(k), val.clone())),
            Some((_, Err(why))) => {
                if let Some(was) = was(k) {
                    rows.push(was.clone());
                    missed.get_or_insert_with(|| why.clone());
                }
            }
            None => {}
        }
    }

    let home = if chat { repo.at("") } else { repo.clone() };
    let checked = read_all(&raw_items, |(target, p)| {
        // When this poll began reading the checks it got, for `keep_at`.
        let (checks, err, at) = if R::state(p) == "open" {
            let at = brigadier_frames::log::now_ms();
            let read = host.checks(target, p);
            let at = read.complete.then_some(at);
            (read.complete.then_some(read.items), read.error, at)
        } else {
            (None, None, None)
        };
        (mark(R::row(p, checks.as_deref()), &home), err, at)
    });
    for (row, err, checks_at) in checked {
        if let Some(at) = checks_at {
            pr.note_checks_read(&row, at);
        }
        rows.push(row);
        if let Some(why) = err {
            missed.get_or_insert(why);
        }
    }
    for p in &mut rows {
        let was = row_key_for_repo(p, repo, chat).and_then(|k| was(&k));
        if let Some(was) = was {
            carry_checks(p, was);
        }
        if p["state"] == "open" || was.is_some_and(|o| o["live"] == true || o["state"] == "open") {
            p["live"] = true.into();
        }
    }
    sort(&mut rows);
    Ok((rows, missed))
}

/// File `path` of PR `number` whole on both sides; an old side the host can't give is the new one
/// with the patch taken back out.
pub(super) fn sides<R: Reader>(
    pr: &Pr,
    repo: &Repo,
    other: Option<&str>,
    number: u64,
    path: &str,
) -> io::Result<Value> {
    let page = kept_view(&pr.dir, other, number);
    let kept = kept_files(&pr.dir, other, number);
    let file = kept["files"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|f| f["path"] == path);
    let head = kept["head"]
        .as_str()
        .or_else(|| page["head"].as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| io::Error::other(format!("#{number} has no head commit.")))?;
    let base = page["baseSha"]
        .as_str()
        .or_else(|| page["base"].as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("");
    let host = R::open(pr, pr.pick(repo), repo).map_err(io::Error::other)?;
    let old_path = file.and_then(|f| f["from"].as_str()).unwrap_or(path);
    let is_deleted = file.is_some_and(|f| f["status"] == "deleted");
    let is_added = file.is_some_and(|f| f["status"] == "added");
    let (before, after) = thread::scope(|s| {
        let before = s.spawn(|| match is_added || base.is_empty() {
            true => Ok(Ok(String::new())),
            false => host.file(repo, old_path, base),
        });
        let after = s.spawn(|| match is_deleted {
            true => Ok(Ok(String::new())),
            false => host.file(repo, path, head),
        });
        (
            before
                .join()
                .unwrap_or_else(|_| Err("Base file read stopped.".into())),
            after
                .join()
                .unwrap_or_else(|_| Err("Head file read stopped.".into())),
        )
    });
    let after = after.flatten().map_err(io::Error::other)?;
    let before = match before {
        Ok(Ok(b)) => b,
        _ => file
            .and_then(|f| f["patch"].as_str())
            .and_then(|p| unapply(&after, p))
            .unwrap_or_default(),
    };
    Ok(json!({"before": before, "after": after}))
}
