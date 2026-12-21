//! Bitbucket Cloud PR build status reads, deduplication, and fork/branch matching [D1030].

use super::super::bitbucket_auth::{BbAuth, api_json};
use super::super::row::{ChecksRead, same_commit};
use super::super::{GH_SECS, Repo, split_pr_url};
use crate::adapters::iso_ms;
use serde_json::{Value, json};
use std::collections::BTreeSet;

#[allow(dead_code)]
pub(super) fn fetch_checks(auth: &BbAuth, repo: &Repo, sha: &str) -> Vec<Value> {
    fetch_checks_at(auth, &repo.host, &repo.path, sha).items
}

pub(super) fn fetch_checks_for_pr(auth: &BbAuth, repo: &Repo, bb: &Value) -> ChecksRead {
    let sha = bb["source"]["commit"]["hash"].as_str().unwrap_or("");
    if sha.is_empty() {
        return ChecksRead::incomplete(
            Vec::new(),
            "Head commit isn't available yet; checks weren't read.",
        );
    }
    let source_repo = bb["source"]["repository"]["full_name"]
        .as_str()
        .filter(|s| !s.is_empty());
    if let Some(src) = source_repo
        && !src.eq_ignore_ascii_case(&repo.path)
    {
        let res = fetch_checks_at(auth, &repo.host, src, sha);
        if res.error.is_none() || !res.items.is_empty() {
            return res;
        }
        return fetch_checks_at(auth, &repo.host, &repo.path, sha);
    }
    fetch_checks_at(auth, &repo.host, &repo.path, sha)
}

fn fetch_checks_at(auth: &BbAuth, host: &str, repo_path: &str, sha: &str) -> ChecksRead {
    if sha.is_empty() {
        return ChecksRead::incomplete(
            Vec::new(),
            "Head commit isn't available yet; checks weren't read.",
        );
    }
    let path = format!("repositories/{repo_path}/commit/{sha}/statuses?pagelen=50");
    let first = match api_json(auth, host, "GET", &path, None, GH_SECS) {
        Ok(v) => v,
        Err(why) => return ChecksRead::failed(why),
    };
    let Some(first_values) = first["values"].as_array() else {
        return ChecksRead::failed("Invalid commit statuses from Bitbucket.".into());
    };
    let mut raw: Vec<Value> = first_values.clone();
    let mut truncated = false;
    if first["next"].as_str().is_some() {
        let page2_path = format!("{path}&page=2");
        match api_json(auth, host, "GET", &page2_path, None, GH_SECS) {
            Ok(second) => {
                let Some(more) = second["values"].as_array() else {
                    return ChecksRead::failed_with(
                        checks_from_status_slice(&raw),
                        "Invalid commit statuses from Bitbucket.".into(),
                    );
                };
                raw.extend(more.iter().cloned());
                truncated = second["next"].as_str().is_some();
            }
            Err(why) => {
                return ChecksRead::failed_with(checks_from_status_slice(&raw), why);
            }
        }
    }
    let items = checks_from_status_slice(&raw);
    if truncated {
        return ChecksRead::incomplete(
            items,
            "Only the first 100 checks were read; remaining checks weren't loaded.",
        );
    }
    ChecksRead::ok(items)
}

#[allow(dead_code)]
pub(super) fn checks_from_statuses(val: &Value) -> Vec<Value> {
    let Some(values) = val["values"].as_array() else {
        return Vec::new();
    };
    checks_from_status_slice(values)
}

fn status_sort_key(s: &Value) -> (bool, Option<&str>) {
    let state = s["state"].as_str().unwrap_or("");
    let ts = s["updated_on"]
        .as_str()
        .or_else(|| s["created_on"].as_str());
    (ts.is_none() && state == "INPROGRESS", ts)
}

fn checks_from_status_slice(values: &[Value]) -> Vec<Value> {
    let mut raw: Vec<&Value> = values.iter().collect();
    raw.sort_by(|a, b| status_sort_key(b).cmp(&status_sort_key(a)));
    let mut seen = BTreeSet::new();
    raw.into_iter()
        .filter(|s| {
            let dedup = s["key"]
                .as_str()
                .filter(|x| !x.is_empty())
                .or_else(|| s["name"].as_str().filter(|x| !x.is_empty()));
            match dedup {
                Some(k) => seen.insert(k.to_string()),
                None => true,
            }
        })
        .map(|s| {
            let (bucket, state) = match s["state"].as_str().unwrap_or("") {
                "SUCCESSFUL" => ("pass", "passed"),
                "FAILED" | "STOPPED" => ("fail", "failed"),
                "INPROGRESS" => ("pending", "running"),
                _ => ("pending", "running"),
            };
            let name = s["name"]
                .as_str()
                .filter(|x| !x.is_empty())
                .or_else(|| s["key"].as_str())
                .unwrap_or("Build");
            let url = s["url"].as_str().filter(|x| !x.is_empty());
            let id = url
                .map(String::from)
                .unwrap_or_else(|| s["key"].as_str().unwrap_or(name).to_string());
            let at = s["updated_on"]
                .as_str()
                .or_else(|| s["created_on"].as_str())
                .and_then(iso_ms);
            json!({
                "id": id,
                "name": name,
                "bucket": bucket,
                "state": state,
                "durationMs": null,
                "logTail": null,
                "url": url,
                "atMs": at,
            })
        })
        .collect()
}

fn bb_same_repo(bb: &Value, repo: &Repo) -> Option<bool> {
    if let Some(src) = bb["source"]["repository"]["full_name"]
        .as_str()
        .filter(|s| !s.is_empty())
    {
        return Some(src.eq_ignore_ascii_case(&repo.path));
    }
    if bb["source"].get("repository").is_some_and(Value::is_null) {
        return Some(false);
    }
    None
}

fn bb_same_head(bb: &Value, head_oid: Option<&str>) -> bool {
    let Some(oid) = head_oid else { return false };
    bb["source"]["commit"]["hash"]
        .as_str()
        .is_some_and(|h| same_commit(oid, h))
}

pub(super) fn bb_exact(bb: &Value, repo: &Repo, head_oid: Option<&str>) -> bool {
    bb_same_repo(bb, repo) == Some(true) || bb_same_head(bb, head_oid)
}

pub(super) fn bb_belongs(bb: &Value, repo: &Repo, branch: &str, head_oid: Option<&str>) -> bool {
    if bb["source"]["branch"]["name"].as_str() != Some(branch) {
        return false;
    }
    if let Some(dst) = bb["destination"]["repository"]["full_name"]
        .as_str()
        .filter(|s| !s.is_empty())
        && !dst.eq_ignore_ascii_case(&repo.path)
    {
        return false;
    }
    if let Some((host, path, _)) = bb["links"]["html"]["href"].as_str().and_then(split_pr_url)
        && (!host.eq_ignore_ascii_case(&repo.host) || !path.eq_ignore_ascii_case(&repo.path))
    {
        return false;
    }
    match bb_same_repo(bb, repo) {
        Some(true) => true,
        Some(false) => bb_same_head(bb, head_oid),
        None => {
            bb_same_head(bb, head_oid)
                || (head_oid.is_none() && !matches!(branch, "" | "main" | "master"))
        }
    }
}
