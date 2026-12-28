//! GitLab (`glab`) MR discovery, API transport, and pipeline checks [D1030].

mod checks;

use super::reader::{Reader, reply};
use super::row::{ChecksRead, Facts, failed_items, health, tally};
use super::{GH_SECS, Pr, Repo, cache, tool};
use brigadier_frames::system::{self, encode, iso_ms};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

const VIEWER_TTL: Duration = Duration::from_secs(10 * 60);

static VIEWERS: LazyLock<Mutex<HashMap<String, (String, Instant)>>> = LazyLock::new(Mutex::default);

pub(super) fn no_glab() -> String {
    "glab isn't installed, or signed in to an account that can read this repository.".into()
}

/// `text` as one part of a GitLab address: its slashes too, so a project in groups or a file in
/// folders stays one part.
pub(super) fn part(text: &str) -> String {
    encode(text).replace('/', "%2F")
}

/// One `glab api` call to its end, `args` naming its method and path.
fn glab(host: &str, args: &[&str], body: Option<&str>, secs: u64) -> Result<Vec<u8>, String> {
    let bin = cache::find_cli("glab").ok_or_else(no_glab)?;
    let mut cmd = tool(&bin);
    cmd.args(["api", "--hostname", host]).args(args);
    let out = system::run_fed(&mut cmd, secs, &AtomicBool::new(false), body).inspect_err(|_| {
        cache::invalidate_cli_if_missing("glab", &bin);
    })?;
    reply(host, out)
}

pub(super) fn glab_api(
    host: &str,
    method: &str,
    path: &str,
    body: Option<&str>,
    secs: u64,
) -> Result<String, String> {
    let mut args = vec!["-X", method];
    if body.is_some() {
        args.extend(["-H", "Content-Type: application/json", "--input", "-"]);
    }
    args.push(path);
    let out = glab(host, &args, body, secs)?;
    Ok(String::from_utf8_lossy(&out).into_owned())
}

pub(super) fn glab_json(
    host: &str,
    method: &str,
    path: &str,
    body: Option<&str>,
    secs: u64,
) -> Result<Value, String> {
    let text = glab_api(host, method, path, body, secs)?;
    if text.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str(&text).map_err(|e| format!("Invalid JSON from GitLab: {e}"))
}

pub(super) fn glab_paginated(host: &str, path: &str, secs: u64) -> Result<Vec<Value>, String> {
    let out = glab(host, &["--paginate", path], None, secs)?;
    let mut items = Vec::new();
    let stream = serde_json::Deserializer::from_slice(&out).into_iter::<Value>();
    for page in stream {
        match page {
            Ok(Value::Array(arr)) => items.extend(arr),
            Ok(other) => items.push(other),
            Err(e) => return Err(format!("Invalid JSON from GitLab: {e}")),
        }
    }
    Ok(items)
}

pub(super) fn viewer(host: &str) -> Option<String> {
    verified_viewer(host).ok()
}

/// A switch in glab invalidates the previous viewer even before the cache expires.
pub(super) fn verified_viewer(host: &str) -> Result<String, String> {
    let key = host.to_ascii_lowercase();
    let configured = super::accounts::logins(&super::accounts::GLAB, &key);
    if let Some((login, at)) = VIEWERS.lock().unwrap_or_else(|e| e.into_inner()).get(&key)
        && at.elapsed() < VIEWER_TTL
        && configured
            .first()
            .is_some_and(|active| active.eq_ignore_ascii_case(login))
    {
        return Ok(login.clone());
    }
    let user = glab_json(host, "GET", "user", None, GH_SECS)?;
    let login = user["username"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Couldn't verify the signed-in GitLab user on {host}."))?
        .to_string();
    VIEWERS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, (login.clone(), Instant::now()));
    Ok(login)
}

pub(super) fn gl_draft(mr: &Value) -> bool {
    mr["draft"] == true
        || mr["work_in_progress"] == true
        || mr["title"]
            .as_str()
            .is_some_and(|t| t.starts_with("Draft:") || t.starts_with("WIP:"))
}

pub(super) fn gl_state(mr: &Value) -> &'static str {
    match mr["state"].as_str().unwrap_or("") {
        "merged" => "merged",
        "closed" => "closed",
        _ => "open",
    }
}

pub(super) fn gl_view_state(mr: &Value) -> &'static str {
    match gl_state(mr) {
        "open" if gl_draft(mr) => "draft",
        s => s,
    }
}

pub(super) fn fetch_checks_for_mr(repo: &Repo, mr: &Value) -> ChecksRead {
    checks::fetch_checks_for_mr(repo, mr)
}

pub(super) fn fetch_checks_for_iid(repo: &Repo, iid: u64) -> ChecksRead {
    checks::fetch_checks_for_iid(repo, iid)
}

/// An open MR's merge state in the words every host's rows share.
pub(super) fn gl_merge_state(mr: &Value) -> Option<&'static str> {
    if gl_state(mr) != "open" {
        return None;
    }
    let said = mr["detailed_merge_status"].as_str();
    Some(match said.map(str::to_ascii_lowercase).as_deref() {
        _ if mr["has_conflicts"] == true => "dirty",
        Some("conflict") => "dirty",
        Some("need_rebase") => "behind",
        Some("checking" | "unchecked" | "preparing") => "unknown",
        Some("mergeable") | None => "clean",
        Some(_) => "blocked",
    })
}

pub(super) fn row_from_gl(mr: &Value, checks: Option<&[Value]>) -> Value {
    let state = gl_state(mr);
    let draft = gl_draft(mr);
    let count = |b: &str| checks.map(|cs| cs.iter().filter(|c| c["bucket"] == b).count());
    let (failed, running, passed, cancelled, skipped) = (
        count("fail"),
        count("pending"),
        count("pass"),
        count("cancel"),
        count("skipping"),
    );
    let merge_state = gl_merge_state(mr);
    let conflicts = merge_state == Some("dirty");
    let health = health(&Facts {
        failed,
        running,
        cancelled,
        conflicts,
        changes: false,
        behind: merge_state == Some("behind"),
    });
    let head = mr["sha"]
        .as_str()
        .or_else(|| mr["diff_refs"]["head_sha"].as_str())
        .unwrap_or("");
    json!({
        "number": mr["iid"],
        "title": mr["title"],
        "url": mr["web_url"],
        "state": state,
        "health": health,
        "head": head,
        "branch": mr["source_branch"],
        "mergeCommit": mr["merge_commit_sha"],
        "base": mr["target_branch"],
        "failed": failed,
        "running": running,
        "mergedAt": mr["merged_at"],
        "draft": draft,
        "updatedAtMs": mr["updated_at"].as_str().and_then(iso_ms),
        "failedChecks": checks.map(|cs| cs.iter().filter(|c| c["bucket"] == "fail").map(|c| c["name"].clone()).collect::<Vec<_>>()),
        "passed": passed,
        "cancelled": cancelled,
        "skipped": skipped,
        "author": mr["author"]["username"],
        "createdAtMs": mr["created_at"].as_str().and_then(iso_ms),
        "comments": mr["user_notes_count"],
        "review": null,
        "checks": checks.map(|cs| {
            let ok = cs.iter().filter(|c| matches!(c["bucket"].as_str(), Some("pass" | "skipping"))).count();
            let fail = cs.iter().filter(|c| matches!(c["bucket"].as_str(), Some("fail" | "cancel"))).count();
            tally(cs.len(), cs.len().saturating_sub(ok), fail)
        }),
        "approved": null,
        "mergeable": match merge_state {
            Some("dirty") => Some(false),
            Some("unknown") | None => None,
            Some(_) => Some(true),
        },
        "mergeState": merge_state,
        "mergedAtMs": mr["merged_at"].as_str().and_then(iso_ms),
        // The list read doesn't count an MR's open threads.
        "unresolved": null,
        "failedCheckItems": checks.map(failed_items),
        "reviewRequested": state == "open" && mr["reviewers"].as_array().is_some_and(|r| !r.is_empty()),
    })
}

/// GitLab as the shared PR read asks it.
pub(super) struct GitLab;

impl Reader for GitLab {
    const HOST: &str = "GitLab";
    const NOUN: &str = "MR";
    const NUMBER: &str = "/iid";
    const HEAD: &str = "/sha";
    const BASE: &str = "/target_branch";
    const MERGE_COMMIT: &str = "/merge_commit_sha";

    fn open(_: &Pr, _: Option<&str>, _: &Repo) -> Result<Self, String> {
        Ok(Self)
    }

    fn list(&self, repo: &Repo, branch: &str, merged: bool) -> Result<Value, String> {
        let ep = format!(
            "projects/{}/merge_requests?state={}&source_branch={}&per_page=10&order_by=updated_at&sort=desc",
            part(&repo.path),
            if merged { "merged" } else { "opened" },
            encode(branch)
        );
        glab_json(&repo.host, "GET", &ep, None, GH_SECS)
    }

    fn one(&self, repo: &Repo, number: u64) -> Result<Value, String> {
        let ep = format!("projects/{}/merge_requests/{number}", part(&repo.path));
        glab_json(&repo.host, "GET", &ep, None, GH_SECS)
    }

    fn checks(&self, repo: &Repo, mr: &Value) -> ChecksRead {
        checks::fetch_checks_for_mr(repo, mr)
    }

    fn file(
        &self,
        repo: &Repo,
        path: &str,
        commit: &str,
    ) -> Result<Result<String, String>, String> {
        let ep = format!(
            "projects/{}/repository/files/{}/raw?ref={}",
            part(&repo.path),
            part(path),
            encode(commit)
        );
        match glab_api(&repo.host, "GET", &ep, None, GH_SECS) {
            Err(why) if why.contains("404") || why.contains("Not Found") => Ok(Err(why)),
            read => read.map(Ok),
        }
    }

    fn state(mr: &Value) -> &'static str {
        gl_state(mr)
    }

    fn belongs(mr: &Value, repo: &Repo, branch: &str, head: Option<&str>) -> bool {
        checks::gl_belongs(mr, repo, branch, head)
    }

    fn exact(mr: &Value, _: &Repo, head: Option<&str>) -> bool {
        checks::gl_exact(mr, head)
    }

    fn row(mr: &Value, checks: Option<&[Value]>) -> Value {
        row_from_gl(mr, checks)
    }
}
