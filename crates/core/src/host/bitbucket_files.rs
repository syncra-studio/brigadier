//! Bitbucket Cloud PR changed files diffstat/diff [D1030].

use super::bitbucket_auth::{api_json, api_raw, credential, no_bb};
use super::view::{keep, kept_path, kept_view, now_ms};
use super::{Pr, Repo, err};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io;
use std::thread;

const FILES_SECS: u64 = 60;

/// Splits a raw unified git diff into a map of `path -> patch`.
fn split_unified_diff(raw: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let mut cur_path: Option<String> = None;
    let mut cur_buf = String::new();
    let flush = |path: Option<String>, buf: &mut String, map: &mut HashMap<String, String>| {
        if let Some(p) = path
            && !buf.is_empty()
        {
            map.insert(p, std::mem::take(buf));
        } else {
            buf.clear();
        }
    };
    for line in raw.split_inclusive('\n') {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            flush(cur_path.take(), &mut cur_buf, &mut map);
            let b_path = rest
                .trim_end()
                .rsplit_once(" b/")
                .map(|(_, b)| b.to_string())
                .or_else(|| {
                    rest.split_whitespace()
                        .nth(1)
                        .map(|b| b.trim_start_matches("b/").to_string())
                });
            cur_path = b_path;
            continue;
        }
        if cur_path.is_some()
            && (line.starts_with("--- ")
                || line.starts_with("+++ ")
                || line.starts_with("@@ ")
                || !cur_buf.is_empty())
        {
            cur_buf.push_str(line);
        }
    }
    flush(cur_path.take(), &mut cur_buf, &mut map);
    map
}

pub(super) fn files(pr: &Pr, repo: &Repo, other: Option<&str>, number: u64) -> io::Result<Value> {
    let page = kept_view(&pr.dir, other, number);
    if page.is_null() {
        return err(format!("#{number} isn't one of this chat's PRs."));
    }
    let auth =
        credential(&pr.data, &repo.host, pr.pick(repo)).ok_or_else(|| io::Error::other(no_bb()))?;
    let stat_ep = format!(
        "repositories/{}/pullrequests/{number}/diffstat?pagelen=100",
        repo.path
    );
    let diff_ep = format!("repositories/{}/pullrequests/{number}/diff", repo.path);
    let (stat_res, diff_res) = thread::scope(|s| {
        let a = s.spawn(|| api_json(&auth, &repo.host, "GET", &stat_ep, None, FILES_SECS));
        let b = s.spawn(|| api_raw(&auth, &repo.host, &diff_ep, FILES_SECS));
        (
            a.join()
                .unwrap_or_else(|_| Err("Diffstat read stopped.".into())),
            b.join()
                .unwrap_or_else(|_| Err("Diff read stopped.".into())),
        )
    });
    let stats = stat_res.map_err(io::Error::other)?;
    let patches = diff_res
        .ok()
        .filter(|(st, _)| (200..300).contains(st))
        .map(|(_, raw)| split_unified_diff(&raw))
        .unwrap_or_default();

    let files: Vec<Value> = stats["values"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|entry| {
            let new_p = entry["new"]["path"].as_str();
            let old_p = entry["old"]["path"].as_str();
            let path = new_p.or(old_p).unwrap_or("");
            let status = match entry["status"].as_str() {
                Some("added") => "added",
                Some("removed") => "deleted",
                Some("renamed") => "renamed",
                _ => "modified",
            };
            let from = if status == "renamed" { old_p } else { None };
            let insertions = entry["lines_added"].as_u64().unwrap_or(0);
            let deletions = entry["lines_removed"].as_u64().unwrap_or(0);
            let patch = patches
                .get(path)
                .or_else(|| old_p.and_then(|o| patches.get(o)))
                .cloned();
            json!({
                "path": path,
                "from": from,
                "status": status,
                "insertions": insertions,
                "deletions": deletions,
                "binary": patch.is_none() && insertions + deletions == 0,
                "staged": false,
                "large": false,
                "patch": patch,
                "viewed": "unviewed",
            })
        })
        .collect();
    let sum = |k: &str| files.iter().filter_map(|f| f[k].as_u64()).sum::<u64>();
    let out = json!({
        "scope": "branch",
        "base": page["base"],
        "head": page["head"],
        "insertions": sum("insertions"),
        "deletions": sum("deletions"),
        "total": files.len() as u64,
        "checkedAtMs": now_ms(),
        "files": files,
    });
    keep(&kept_path(&pr.dir, other, number, "files.json"), &out);
    Ok(out)
}
