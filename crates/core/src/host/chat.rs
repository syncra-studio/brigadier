//! A folder chat's PRs [D494, D544]: those its own commands looked at in detail, kept in its own
//! `prs.json`, and each repository it claimed's, kept beside the claim; its workers' never.

use super::github::{HOST, hosted, picked};
use super::prs::{kept, mark};
use super::touched::{ran_in, touched_in};
use super::{Kind, Pr, Repo, slug};
use crate::{folder, git, load};
use serde_json::{Value, json};
use std::cmp::Reverse;
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::atomic::AtomicBool;

/// Canonical lower-case PR identity: `host/owner/name#n` from its URL, else `<repo>#n` or `#n`.
pub(super) fn pr_key(row: &Value) -> Option<String> {
    if let Some(url) = row["url"].as_str()
        && let Some(r) = super::ref_of(url)
    {
        return Some(r.to_ascii_lowercase());
    }
    let n = row["number"].as_u64()?;
    match row["repo"].as_str().filter(|r| !r.is_empty()) {
        Some(repo) => Some(format!("{}#{n}", repo.to_ascii_lowercase())),
        None => Some(format!("#{n}")),
    }
}

fn row_id(row: &Value) -> String {
    pr_key(row).unwrap_or_else(|| {
        row["url"]
            .as_str()
            .filter(|u| !u.is_empty())
            .map(str::to_ascii_lowercase)
            .unwrap_or_else(|| row.to_string())
    })
}

fn row_freshness(row: &Value, list_ok_at: Option<i64>) -> (Option<i64>, Option<i64>) {
    (
        row["updatedAtMs"].as_i64(),
        row["viewedAtMs"].as_i64().max(list_ok_at),
    )
}

/// Deduplicates rows by full canonical PR identity (keeping the freshest read) and sorts open
/// first, then newest updated, then by canonical identity.
fn dedup_sort(items: impl IntoIterator<Item = (Value, Option<i64>)>) -> Vec<Value> {
    let mut best: BTreeMap<String, ((Option<i64>, Option<i64>), Value)> = BTreeMap::new();
    for (row, ok_at) in items {
        let id = row_id(&row);
        let fresh = row_freshness(&row, ok_at);
        match best.get_mut(&id) {
            Some((was, kept_row)) if fresh > *was => {
                *was = fresh;
                *kept_row = row;
            }
            Some(_) => {}
            None => {
                best.insert(id, (fresh, row));
            }
        }
    }
    let mut rows: Vec<(String, Value)> = best.into_iter().map(|(id, (_, row))| (id, row)).collect();
    rows.sort_by(|(aid, a), (bid, b)| {
        (
            a["state"] != "open",
            Reverse(a["updatedAtMs"].as_i64()),
            aid,
        )
            .cmp(&(
                b["state"] != "open",
                Reverse(b["updatedAtMs"].as_i64()),
                bid,
            ))
    });
    rows.into_iter().map(|(_, row)| row).collect()
}

fn host_matches(row: &Value, host: &str) -> bool {
    row["url"]
        .as_str()
        .and_then(super::split_pr_url)
        .is_some_and(|(h, _, _)| h.eq_ignore_ascii_case(host))
}

/// The watch's read of the PRs a folder chat's own commands looked at, in any repository on its
/// folder's servers, named by the command: what `prs.json` now holds, or None for any other
/// session, with no supported repository, or before any such command.
pub fn chat(data: &Path, id: &str) -> Option<Value> {
    let spec = load(data, id).ok()?;
    let project = folder::of(&spec)?;
    let old = kept(&spec.dir);
    let attached = super::create::attached(&spec.dir);
    if old.is_null() && attached.is_empty() && !spec.dir.join("thread").join("rows").is_file() {
        return None;
    }
    let home = Path::new(&project.folder);
    let repos: Vec<Repo> = (folder::repos(home).into_iter())
        .filter_map(|r| Some(hosted(git::at(data, &home.join(r)).ok()?)?.1))
        .filter(|r| r.supports_prs() && slug(&r.path))
        .collect();
    if repos.is_empty() {
        return None;
    }
    let mut servers: Vec<Repo> = Vec::new();
    for r in &repos {
        if !servers.iter().any(|s| s.host.eq_ignore_ascii_case(&r.host)) {
            servers.push(r.clone());
        }
    }
    if let Some(i) = servers.iter().position(|r| r.host == HOST) {
        let gh = servers.remove(i);
        servers.insert(0, gh);
    }
    let primary_host = servers[0].host.clone();
    let old_rows: Vec<&Value> = old["prs"].as_array().into_iter().flatten().collect();
    // A bare number's (or unqualified command's): the repository its command says it ran in, the
    // folder's or the chat's copy.
    let checkout = |input: &str| {
        let at = brigadier_frames::canonical(ran_in(input)?).ok()?;
        let ours = [home, Path::new(&spec.cwd)];
        (ours
            .iter()
            .any(|h| brigadier_frames::canonical(h).is_ok_and(|h| at.starts_with(h))))
        .then_some(())?;
        git::at(data, &at).ok()?;
        let ask = |args: &[&str]| {
            let out = git::read(&at, args, &AtomicBool::new(false)).ok()?;
            Some(String::from_utf8_lossy(&out).trim().to_string())
        };
        // With several remotes gh asks which one it is: that's never in the row.
        let remotes = ask(&["remote"])?;
        let remote = Some(remotes).filter(|r| !r.is_empty() && !r.contains('\n'))?;
        let set = ask(&["config", "--get", &format!("remote.{remote}.gh-resolved")]);
        // gh reads where the remote fetches, which may not be where it pushes.
        let url = ask(&["config", "--get", &format!("remote.{remote}.url")])?;
        let repo = super::repo(&url).filter(|r| r.supports_prs() && slug(&r.path))?;
        set.is_none_or(|set| set == "base").then_some(repo)
    };
    let mut found_by_host = touched_in(&spec.dir, &servers, &checkout);
    let mut active = Vec::new();
    for server in &servers {
        let found = found_by_host
            .remove(&server.host.to_ascii_lowercase())
            .unwrap_or_default();
        let has_old = old_rows.iter().any(|p| host_matches(p, &server.host));
        let has_attached = attached.iter().any(|(r, _)| match r.as_deref() {
            Some(path) if super::hosted_slug(path) => path
                .split_once('/')
                .is_some_and(|(h, _)| h.eq_ignore_ascii_case(&server.host)),
            Some(_) => server.host.eq_ignore_ascii_case(&primary_host),
            None => false,
        });
        if !found.is_empty() || has_old || has_attached {
            active.push((server.clone(), found));
        }
    }
    if active.is_empty() {
        if old.is_null() {
            return None;
        }
        active.push((servers[0].clone(), Vec::new()));
    }
    let base = Pr {
        id: id.into(),
        dir: spec.dir.clone(),
        ..super::write::page(data)
    };
    let one = base.one();
    let _held = one.lock().unwrap_or_else(|e| e.into_inner());
    let old = kept(&spec.dir);
    let old_rows: Vec<&Value> = old["prs"].as_array().into_iter().flatten().collect();
    let old_ok = old["okAt"].as_i64();
    let read_at = Some(brigadier_frames::log::now_ms() as i64);
    let mut rows: Vec<(Value, Option<i64>)> = Vec::new();
    let mut any_ok = false;
    let mut first_repo: Option<Repo> = None;
    let mut failed: Option<(Repo, String)> = None;
    let mut skipped: Vec<Repo> = Vec::new();
    for (server, found) in active {
        // Read as an account that sees one of the folder's it looked at, else the server's first.
        let repo = (repos.iter())
            .find(|r| {
                r.host.eq_ignore_ascii_case(&server.host)
                    && found
                        .iter()
                        .filter_map(|(f, _)| f.as_deref())
                        .any(|f| f.eq_ignore_ascii_case(&r.path))
            })
            .cloned()
            .unwrap_or(server);
        let account = (repo.kind == Kind::GitHub)
            .then(|| picked(data, &project.id, Some(&repo)))
            .flatten();
        if super::cache::waits(&repo, account.as_deref()) {
            rows.extend(
                old_rows
                    .iter()
                    .filter(|p| host_matches(p, &repo.host))
                    .map(|p| ((*p).clone(), old_ok)),
            );
            skipped.push(repo);
            continue;
        }
        first_repo.get_or_insert_with(|| repo.clone());
        let pr = Pr {
            id: id.into(),
            dir: spec.dir.clone(),
            account,
            repo: Some(repo.clone()),
            ..super::write::page(data)
        };
        match pr.read_for(&repo, found) {
            Ok((got, partial)) => {
                any_ok = true;
                rows.extend(got.into_iter().map(|r| (r, read_at)));
                if let Some(e) = partial
                    && failed.is_none()
                {
                    failed = Some((repo, e));
                }
            }
            Err(e) => {
                rows.extend(
                    old_rows
                        .iter()
                        .filter(|p| host_matches(p, &repo.host))
                        .map(|p| ((*p).clone(), old_ok)),
                );
                if failed.is_none() {
                    failed = Some((repo, e));
                }
            }
        }
    }
    if !any_ok {
        let (fail_repo, e) = failed?;
        let pr = Pr {
            repo: Some(fail_repo),
            ..base
        };
        return Some(pr.keep(Err(e)));
    }
    let rows = dedup_sort(rows);
    if failed.is_none() && !skipped.is_empty() {
        // A skipped active host means this multi-host read is incomplete: publish fresh rows from
        // the other hosts, but preserve the skipped host's prior error and the last complete okAt.
        let issue_host = old["authIssue"]["host"].as_str();
        let skip_repo = issue_host
            .and_then(|h| skipped.iter().find(|r| r.host.eq_ignore_ascii_case(h)))
            .or_else(|| skipped.first())
            .cloned();
        let prior_error = old["error"]
            .as_str()
            .filter(|_| {
                issue_host.is_none_or(|h| skipped.iter().any(|r| r.host.eq_ignore_ascii_case(h)))
            })
            .map(String::from);
        if let Some(err) = prior_error {
            let pr = Pr {
                repo: skip_repo,
                ..base
            };
            return Some(pr.keep(Ok((rows, Some(err)))));
        }
        let next = json!({
            "okAt": old["okAt"],
            "error": null,
            "authIssue": null,
            "branch": "",
            "head": null,
            "prs": rows,
        });
        if old.is_null()
            || next["prs"] != old["prs"]
            || next["error"] != old["error"]
            || next["authIssue"] != old["authIssue"]
        {
            base.save(&next);
        }
        return Some(next);
    }
    let (keep_repo, partial) = match failed {
        Some((repo, e)) => (Some(repo), Some(e)),
        None => (first_repo, None),
    };
    let pr = Pr {
        repo: keep_repo,
        ..base
    };
    Some(pr.keep(Ok((rows, partial))))
}

/// Every PR a session's card lists: its kept ones (`prs.json`) and, in a folder chat, those of each
/// repository it claimed too, each once by canonical identity, as last read; why, of those that couldn't be.
pub fn listed(dir: &Path) -> Value {
    let own = kept(dir);
    let claims: Vec<Value> = (folder::claims(dir).iter())
        .map(|(_, rec)| kept(rec))
        .filter(|k| !k.is_null())
        .collect();
    if claims.is_empty() {
        let Some(prs) = own["prs"].as_array() else {
            return own;
        };
        let multi_host = own["branch"] == "" && spans_hosts(prs);
        let scope = folder_scope();
        let ok_at = own["okAt"].as_i64();
        let rows = dedup_sort(prs.iter().cloned().map(|row| {
            let row = if multi_host { mark(row, &scope) } else { row };
            (row, ok_at)
        }));
        let mut out = own;
        out["prs"] = rows.into();
        return out;
    }
    let mut lists: Vec<Value> = std::iter::once(own)
        .filter(|k| !k.is_null())
        .chain(claims)
        .collect();
    lists.sort_by_key(|k| Reverse(k["okAt"].as_i64()));
    let failed = lists
        .iter()
        .find(|k| !k["authIssue"].is_null())
        .or_else(|| lists.iter().find(|k| !k["error"].is_null()));
    let scope = &folder_scope();
    let rows = dedup_sort(lists.iter().flat_map(|k| {
        let ok_at = k["okAt"].as_i64();
        k["prs"]
            .as_array()
            .into_iter()
            .flatten()
            .map(move |row| (mark(row.clone(), scope), ok_at))
    }));
    json!({
        "okAt": failed.map_or_else(|| lists[0]["okAt"].clone(), |k| k["okAt"].clone()),
        "error": failed.map_or(Value::Null, |k| k["error"].clone()),
        "authIssue": failed.map_or(Value::Null, |k| k["authIssue"].clone()),
        "head": null,
        "prs": rows,
    })
}

/// Reference scope for folder-chat rows: `github.com` rows keep `owner/name`, other hosts include `host/owner/name`.
fn folder_scope() -> Repo {
    Repo {
        kind: Kind::GitHub,
        host: HOST.into(),
        path: String::new(),
    }
}

fn spans_hosts(rows: &[Value]) -> bool {
    let mut first: Option<&str> = None;
    for row in rows {
        let Some((host, _, _)) = row["url"].as_str().and_then(super::split_pr_url) else {
            continue;
        };
        match first {
            None => first = Some(host),
            Some(h) if !h.eq_ignore_ascii_case(host) => return true,
            _ => {}
        }
    }
    false
}

/// Why the host didn't give what it has: none when all it said is that there's no such PR or repository.
pub(super) fn refused(why: &str) -> Option<String> {
    (why.lines()
        .find(|l| !l.starts_with("Could not resolve to a ")))
    .map(String::from)
}

impl Pr {
    /// Writes `prs.json` atomically.
    pub(super) fn save(&self, prs: &Value) {
        let path = self.dir.join("prs.json");
        if let Err(e) = fs::create_dir_all(&self.dir)
            .and_then(|()| crate::write_atomic(&path, prs.to_string().as_bytes()))
        {
            eprintln!("brigadier: keeping {}: {e}", path.display());
        }
    }
}
