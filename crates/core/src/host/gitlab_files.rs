//! GitLab (`glab`) MR changed files diffs [D1030].

use super::gitlab::glab_paginated;
use super::view::{keep, kept_path, kept_view, now_ms};
use super::{Pr, Repo, err};
use crate::adapters::encode;
use serde_json::{Value, json};
use std::io;

const FILES_SECS: u64 = 60;

pub(super) fn files(pr: &Pr, repo: &Repo, other: Option<&str>, number: u64) -> io::Result<Value> {
    let page = kept_view(&pr.dir, other, number);
    if page.is_null() {
        return err(format!("#{number} isn't one of this chat's MRs."));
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
