//! GitLab (`glab`) MR changed files diffs and full file sides [D1030].

use super::gitlab::{glab_api, glab_paginated};
use super::review::unapply;
use super::view::{keep, kept_files, kept_path, kept_view, now_ms};
use super::{GH_SECS, Pr, Repo, err};
use crate::adapters::encode;
use serde_json::{Value, json};
use std::io;
use std::thread;

const FILES_SECS: u64 = 60;

pub(super) fn files(pr: &Pr, repo: &Repo, other: Option<&str>, number: u64) -> io::Result<Value> {
    let page = kept_view(&pr.dir, other, number);
    if page.is_null() {
        return err(format!("#{number} isn't one of this session's MRs."));
    }
    let ep = format!(
        "projects/{}/merge_requests/{number}/diffs?per_page=100",
        encode(&repo.path)
    );
    let diffs = glab_paginated(&repo.host, &ep, FILES_SECS).map_err(io::Error::other)?;
    let files: Vec<Value> = diffs
        .iter()
        .map(|d| {
            let new_p = d["new_path"].as_str().unwrap_or("");
            let old_p = d["old_path"].as_str().unwrap_or(new_p);
            let status = if d["new_file"] == true {
                "added"
            } else if d["deleted_file"] == true {
                "deleted"
            } else if d["renamed_file"] == true {
                "renamed"
            } else {
                "modified"
            };
            let from = (status == "renamed").then_some(old_p);
            let raw = d["diff"].as_str().unwrap_or("");
            let (mut ins, mut del) = (0u64, 0u64);
            for line in raw.lines() {
                if line.starts_with('+') && !line.starts_with("+++") {
                    ins += 1;
                } else if line.starts_with('-') && !line.starts_with("---") {
                    del += 1;
                }
            }
            let (old_hdr, new_hdr) = match status {
                "added" => ("/dev/null".to_string(), format!("b/{new_p}")),
                "deleted" => (format!("a/{old_p}"), "/dev/null".to_string()),
                _ => (format!("a/{old_p}"), format!("b/{new_p}")),
            };
            let patch = (!raw.is_empty()).then(|| {
                if raw.starts_with("--- ") {
                    raw.to_string()
                } else {
                    format!("--- {old_hdr}\n+++ {new_hdr}\n{raw}\n")
                }
            });
            json!({
                "path": new_p,
                "from": from,
                "status": status,
                "insertions": ins,
                "deletions": del,
                "binary": patch.is_none() && ins + del == 0,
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

pub(super) fn sides(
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
    let enc = encode(&repo.path);
    let old_path = file.and_then(|f| f["from"].as_str()).unwrap_or(path);
    let is_deleted = file.is_some_and(|f| f["status"] == "deleted");
    let is_added = file.is_some_and(|f| f["status"] == "added");
    let (before_res, after_res) = thread::scope(|s| {
        let b = s.spawn(|| -> Result<Option<String>, String> {
            if is_added || base.is_empty() {
                return Ok(Some(String::new()));
            }
            let ep = format!(
                "projects/{enc}/repository/files/{}/raw?ref={}",
                encode(old_path),
                encode(base)
            );
            match glab_api(&repo.host, "GET", &ep, None, GH_SECS) {
                Ok(text) => Ok(Some(text)),
                Err(why) if why.contains("404") || why.contains("Not Found") => Ok(None),
                Err(why) => Err(why),
            }
        });
        let a = s.spawn(|| -> Result<String, String> {
            if is_deleted {
                return Ok(String::new());
            }
            let ep = format!(
                "projects/{enc}/repository/files/{}/raw?ref={}",
                encode(path),
                encode(head)
            );
            glab_api(&repo.host, "GET", &ep, None, GH_SECS)
        });
        (
            b.join()
                .unwrap_or_else(|_| Err("Base file read stopped.".into())),
            a.join()
                .unwrap_or_else(|_| Err("Head file read stopped.".into())),
        )
    });
    let after = after_res.map_err(io::Error::other)?;
    let before = match before_res {
        Ok(Some(b)) => b,
        _ => file
            .and_then(|f| f["patch"].as_str())
            .and_then(|p| unapply(&after, p))
            .unwrap_or_default(),
    };
    Ok(json!({"before": before, "after": after}))
}
