//! GitLab (`glab`) MR pipeline check reads, SHA freshness, and retry deduplication [D1030].

use super::super::row::{ChecksRead, same_commit};
use super::super::{GH_SECS, Repo, split_pr_url};
use super::glab_json;
use crate::adapters::{encode, iso_ms};
use serde_json::{Value, json};
use std::collections::BTreeSet;

fn mr_checks_pending(mr: &Value) -> bool {
    mr["head_pipeline"].is_object()
        || mr["detailed_merge_status"].as_str().is_some_and(|s| {
            matches!(
                s.to_ascii_lowercase().as_str(),
                "ci_must_pass" | "ci_still_running" | "checking" | "unchecked" | "preparing"
            )
        })
}

fn pipeline_matches_mr(
    repo: &Repo,
    enc: &str,
    iid: u64,
    mr: &Value,
    pipe: &Value,
    pid: u64,
) -> Result<bool, String> {
    let head_sha = mr["sha"]
        .as_str()
        .or_else(|| mr["diff_refs"]["head_sha"].as_str())
        .filter(|s| !s.is_empty());
    let pipe_sha = pipe["sha"].as_str().filter(|s| !s.is_empty());
    let merged_ref = format!("refs/merge-requests/{iid}/merge");
    let is_merged_result = pipe["ref"].as_str() == Some(merged_ref.as_str());
    if let Some(hp) = mr.get("head_pipeline") {
        if hp.is_null() {
            return Ok(false);
        }
        if let Some(hp_id) = hp["id"].as_u64()
            && pid < hp_id
        {
            return Ok(false);
        }
    }
    let Some(head) = head_sha else {
        return Ok(false);
    };
    if !is_merged_result {
        return Ok(pipe_sha.is_some_and(|ps| same_commit(head, ps)));
    }
    if mr["detailed_merge_status"].as_str().is_some_and(|s| {
        matches!(
            s.to_ascii_lowercase().as_str(),
            "checking" | "unchecked" | "preparing"
        )
    }) {
        return Ok(false);
    }
    // List MRs omit head_pipeline; confirm a merged-result pipeline belongs to the current head.
    if mr.get("head_pipeline").is_none() {
        let mr_ep = format!("projects/{enc}/merge_requests/{iid}");
        let detail = glab_json(&repo.host, "GET", &mr_ep, None, GH_SECS)?;
        let detail_head = detail["sha"]
            .as_str()
            .or_else(|| detail["diff_refs"]["head_sha"].as_str())
            .filter(|s| !s.is_empty());
        if detail_head.is_some_and(|dh| !same_commit(head, dh)) {
            return Ok(false);
        }
        if detail["head_pipeline"]["id"].as_u64() != Some(pid) {
            return Ok(false);
        }
    }
    Ok(true)
}

fn job_check(j: &Value) -> Value {
    let (bucket, state) = match j["status"].as_str().unwrap_or("") {
        "success" => ("pass", "passed"),
        "failed" => ("fail", "failed"),
        "canceled" => ("cancel", "failed"),
        "skipped" | "manual" => ("skipping", "skipped"),
        _ => ("pending", "running"),
    };
    let url = j["web_url"].as_str().filter(|s| !s.is_empty());
    let id = url.map(String::from).unwrap_or_else(|| j["id"].to_string());
    let dur = j["duration"].as_f64().map(|s| (s * 1000.0) as u64);
    let at = j["finished_at"]
        .as_str()
        .or_else(|| j["started_at"].as_str())
        .or_else(|| j["created_at"].as_str())
        .and_then(iso_ms);
    json!({
        "id": id,
        "name": j["name"],
        "bucket": bucket,
        "state": state,
        "durationMs": dur,
        "logTail": null,
        "url": url,
        "atMs": at,
    })
}

fn pipeline_check(pipe: &Value, bucket: &'static str, state: &'static str) -> Value {
    let url = pipe["web_url"].as_str().filter(|s| !s.is_empty());
    let id = url
        .map(String::from)
        .unwrap_or_else(|| format!("pipeline-{}", pipe["id"]));
    let at = pipe["updated_at"]
        .as_str()
        .or_else(|| pipe["created_at"].as_str())
        .and_then(iso_ms);
    json!({
        "id": id,
        "name": "Pipeline",
        "bucket": bucket,
        "state": state,
        "durationMs": null,
        "logTail": null,
        "url": url,
        "atMs": at,
    })
}

/// Fetches MR pipeline checks, preserving fetched items while carrying completeness and any
/// transport error or partial/stale problem note.
fn fetch_checks_read(repo: &Repo, iid: u64, mr: Option<&Value>) -> ChecksRead {
    let enc = encode(&repo.path);
    let pipe_ep = format!("projects/{enc}/merge_requests/{iid}/pipelines?per_page=5");
    let pipes = match glab_json(&repo.host, "GET", &pipe_ep, None, GH_SECS) {
        Ok(v) => v,
        Err(why) => return ChecksRead::failed(why),
    };
    let Some(arr) = pipes.as_array() else {
        return ChecksRead::failed("Invalid pipeline list from GitLab.".into());
    };
    if arr.is_empty() {
        if mr.is_some_and(mr_checks_pending) {
            return ChecksRead::incomplete(
                Vec::new(),
                "Checks for the latest commit aren't ready yet.",
            );
        }
        return ChecksRead::ok(Vec::new());
    }
    let Some(pipe) = arr.iter().max_by_key(|p| p["id"].as_u64().unwrap_or(0)) else {
        return ChecksRead::incomplete(
            Vec::new(),
            "Checks for the latest commit aren't ready yet.",
        );
    };
    let Some(pid) = pipe["id"].as_u64() else {
        return ChecksRead::failed("Invalid pipeline object from GitLab.".into());
    };
    if let Some(mr) = mr {
        match pipeline_matches_mr(repo, &enc, iid, mr, pipe, pid) {
            Ok(true) => {}
            Ok(false) => {
                return ChecksRead::incomplete(
                    Vec::new(),
                    "Checks for the latest commit aren't ready yet.",
                );
            }
            Err(why) => return ChecksRead::failed(why),
        }
    }
    let pipe_proj = pipe["project_id"]
        .as_u64()
        .map(|id| id.to_string())
        .unwrap_or_else(|| enc.clone());
    let jobs_ep =
        format!("projects/{pipe_proj}/pipelines/{pid}/jobs?include_retried=false&per_page=100");
    let jobs = match glab_json(&repo.host, "GET", &jobs_ep, None, GH_SECS) {
        Ok(v) => v,
        Err(why) => return ChecksRead::failed(why),
    };
    let Some(job_arr) = jobs.as_array() else {
        return ChecksRead::failed("Invalid pipeline jobs from GitLab.".into());
    };
    let mut raw: Vec<&Value> = job_arr.iter().collect();
    raw.sort_by(|a, b| {
        (
            b["id"].as_u64(),
            b["created_at"].as_str(),
            b["started_at"].as_str(),
        )
            .cmp(&(
                a["id"].as_u64(),
                a["created_at"].as_str(),
                a["started_at"].as_str(),
            ))
    });
    let mut seen = BTreeSet::new();
    let mut items: Vec<Value> = raw
        .into_iter()
        .filter(|j| match j["name"].as_str().filter(|s| !s.is_empty()) {
            Some(name) => seen.insert(name.to_string()),
            None => true,
        })
        .map(job_check)
        .collect();
    // Reconcile pipeline status: running jobs outrank an earlier terminal snapshot (retries), and
    // any remaining disagreement is revalidated before synthesizing a pipeline-level failure.
    let has_fail = items.iter().any(|c| c["bucket"] == "fail");
    let has_cancel = items.iter().any(|c| c["bucket"] == "cancel");
    let has_pending = items.iter().any(|c| c["bucket"] == "pending");
    let mut pipe = pipe.clone();
    let mut status = pipe["status"].as_str().unwrap_or("").to_string();
    let stale_terminal = match status.as_str() {
        "failed" => !has_fail,
        "canceled" => !has_fail && !has_cancel,
        _ => false,
    };
    if stale_terminal && !has_pending {
        let single_ep = format!("projects/{pipe_proj}/pipelines/{pid}");
        match glab_json(&repo.host, "GET", &single_ep, None, GH_SECS) {
            Ok(fresh) if fresh.is_object() => {
                status = fresh["status"].as_str().unwrap_or("").to_string();
                pipe = fresh;
            }
            Ok(_) => {
                return ChecksRead::incomplete(items, "Invalid pipeline status from GitLab.");
            }
            Err(why) => return ChecksRead::failed_with(items, why),
        }
    }
    match status.as_str() {
        "failed" if !has_fail && !has_pending => {
            items.push(pipeline_check(&pipe, "fail", "failed"));
        }
        "canceled" if !has_fail && !has_cancel && !has_pending => {
            items.push(pipeline_check(&pipe, "cancel", "failed"));
        }
        "running"
        | "pending"
        | "created"
        | "waiting_for_resource"
        | "preparing"
        | "scheduled"
        | "canceling"
            if !has_pending =>
        {
            items.push(pipeline_check(&pipe, "pending", "running"));
        }
        "success" | "skipped" | "manual" => {}
        _ if items.is_empty() => {
            return ChecksRead::incomplete(items, "Pipeline checks aren't ready yet.");
        }
        _ => {}
    }
    ChecksRead::ok(items)
}

pub(super) fn fetch_checks_for_mr(repo: &Repo, mr: &Value) -> ChecksRead {
    let Some(iid) = mr["iid"].as_u64() else {
        return ChecksRead::incomplete(
            Vec::new(),
            "Merge request ID is missing; checks weren't read.",
        );
    };
    fetch_checks_read(repo, iid, Some(mr))
}

pub(super) fn fetch_checks_for_iid(repo: &Repo, iid: u64) -> ChecksRead {
    fetch_checks_read(repo, iid, None)
}

#[allow(dead_code)]
pub(super) fn fetch_checks(repo: &Repo, iid: u64) -> Vec<Value> {
    fetch_checks_read(repo, iid, None).items
}

fn gl_same_repo(mr: &Value) -> Option<bool> {
    let target = mr["target_project_id"].as_u64()?;
    if mr.get("source_project_id").is_some_and(Value::is_null) {
        return Some(false);
    }
    Some(mr["source_project_id"].as_u64()? == target)
}

fn gl_same_head(mr: &Value, head_oid: Option<&str>) -> bool {
    let Some(oid) = head_oid else { return false };
    mr["sha"]
        .as_str()
        .or_else(|| mr["diff_refs"]["head_sha"].as_str())
        .is_some_and(|sha| same_commit(oid, sha))
}

pub(super) fn gl_exact(mr: &Value, head_oid: Option<&str>) -> bool {
    gl_same_repo(mr) == Some(true) || gl_same_head(mr, head_oid)
}

pub(super) fn gl_belongs(mr: &Value, repo: &Repo, branch: &str, head_oid: Option<&str>) -> bool {
    if mr["source_branch"].as_str() != Some(branch) {
        return false;
    }
    if let Some((host, path, _)) = mr["web_url"].as_str().and_then(split_pr_url)
        && (!host.eq_ignore_ascii_case(&repo.host) || !path.eq_ignore_ascii_case(&repo.path))
    {
        return false;
    }
    match gl_same_repo(mr) {
        Some(true) => true,
        Some(false) => gl_same_head(mr, head_oid),
        None => {
            gl_same_head(mr, head_oid)
                || (head_oid.is_none() && !matches!(branch, "" | "main" | "master"))
        }
    }
}
