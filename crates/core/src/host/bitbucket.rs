//! Bitbucket Cloud PR discovery, checks, search, stack, users, and default branch [D1030].

mod checks;

use super::bitbucket_auth::{BbAuth, api_json, api_raw, credential, no_bb};
use super::reader::Reader;
use super::row::{ChecksRead, Facts, failed_items, health, tally};
use super::{GH_SECS, Pr, Repo};
use brigadier_frames::system::{encode, iso_ms};
use serde_json::{Value, json};

pub(super) fn bb_login(user: &Value) -> Option<String> {
    user["username"]
        .as_str()
        .filter(|s| !s.is_empty())
        .or_else(|| user["nickname"].as_str().filter(|s| !s.is_empty()))
        .or_else(|| user["display_name"].as_str().filter(|s| !s.is_empty()))
        .map(String::from)
}

pub(super) fn bb_state(bb: &Value) -> &'static str {
    match bb["state"].as_str().unwrap_or("") {
        "MERGED" => "merged",
        "DECLINED" | "SUPERSEDED" => "closed",
        _ => "open",
    }
}

pub(super) fn bb_view_state(bb: &Value) -> &'static str {
    match bb_state(bb) {
        "open" if bb["draft"] == true => "draft",
        s => s,
    }
}

pub(super) fn bb_review_decision(bb: &Value) -> Option<&'static str> {
    let parts = bb["participants"].as_array()?;
    let mut approved = false;
    for p in parts {
        if p["state"].as_str() == Some("changes_requested") {
            return Some("changes_requested");
        }
        if p["approved"] == true {
            approved = true;
        }
    }
    if approved {
        Some("approved")
    } else if parts.iter().any(|p| p["role"] == "REVIEWER") {
        Some("review_required")
    } else {
        None
    }
}

pub(super) fn fetch_checks_for_pr(auth: &BbAuth, repo: &Repo, bb: &Value) -> ChecksRead {
    checks::fetch_checks_for_pr(auth, repo, bb)
}

/// Builds a `prs.json` row from a Bitbucket PR object + optional head commit checks.
pub(super) fn row_from_bb(bb: &Value, checks: Option<&[Value]>) -> Value {
    let state = bb_state(bb);
    let draft = bb["draft"] == true;
    let count = |b: &str| checks.map(|cs| cs.iter().filter(|c| c["bucket"] == b).count());
    let (failed, running, passed) = (count("fail"), count("pending"), count("pass"));
    let review = bb_review_decision(bb);
    // Bitbucket's own reply says nothing of conflicts or of a branch being behind.
    let health = health(&Facts {
        failed,
        running,
        cancelled: None,
        conflicts: false,
        changes: review == Some("changes_requested"),
        behind: false,
    });
    let head = bb["source"]["commit"]["hash"].as_str().unwrap_or("");
    let branch = bb["source"]["branch"]["name"].as_str().unwrap_or("");
    let base = bb["destination"]["branch"]["name"].as_str().unwrap_or("");
    let merge_commit = bb["merge_commit"]["hash"].as_str();
    let updated_ms = bb["updated_on"].as_str().and_then(iso_ms);
    let created_ms = bb["created_on"].as_str().and_then(iso_ms);
    let merged_at = (state == "merged").then(|| bb["updated_on"].clone());
    json!({
        "number": bb["id"],
        "title": bb["title"],
        "url": bb["links"]["html"]["href"],
        "state": state,
        "health": health,
        "head": head,
        "branch": branch,
        "mergeCommit": merge_commit,
        "base": base,
        "failed": failed,
        "running": running,
        "mergedAt": merged_at,
        "draft": draft,
        "updatedAtMs": updated_ms,
        "failedChecks": checks.map(|cs| cs.iter().filter(|c| c["bucket"] == "fail").map(|c| c["name"].clone()).collect::<Vec<_>>()),
        "passed": passed,
        "cancelled": checks.map(|_| 0usize),
        "skipped": checks.map(|_| 0usize),
        "author": bb_login(&bb["author"]),
        "createdAtMs": created_ms,
        "comments": bb["comment_count"],
        "review": review,
        "checks": checks.map(|cs| {
            let ok = cs.iter().filter(|c| c["bucket"] == "pass").count();
            let fail = cs.iter().filter(|c| c["bucket"] == "fail").count();
            tally(cs.len(), cs.len().saturating_sub(ok), fail)
        }),
        "approved": match review {
            Some("approved") => Some(true),
            Some("changes_requested" | "review_required") => Some(false),
            _ => None,
        },
        "mergeable": (state == "open").then_some(true),
        "mergeState": null,
        "mergedAtMs": merged_at.as_ref().and_then(Value::as_str).and_then(iso_ms),
        "unresolved": null,
        "failedCheckItems": checks.map(failed_items),
        "reviewRequested": state == "open" && review == Some("review_required"),
    })
}

fn encode_repo_path(path: &str) -> String {
    path.split('/').map(encode).collect::<Vec<_>>().join("/")
}

/// Bitbucket as the shared PR read asks it, with the credential it reads as.
pub(super) struct Bitbucket(BbAuth);

impl Reader for Bitbucket {
    const HOST: &str = "Bitbucket";
    const NOUN: &str = "PR";
    const NUMBER: &str = "/id";
    const HEAD: &str = "/source/commit/hash";
    const BASE: &str = "/destination/branch/name";
    const MERGE_COMMIT: &str = "/merge_commit/hash";

    fn open(pr: &Pr, account: Option<&str>, repo: &Repo) -> Result<Self, String> {
        credential(&pr.data, &repo.host, account)
            .map(Self)
            .ok_or_else(no_bb)
    }

    fn list(&self, repo: &Repo, branch: &str, merged: bool) -> Result<Value, String> {
        let escaped = branch.replace('\\', "\\\\").replace('"', "\\\"");
        let q = encode(&format!("source.branch.name=\"{escaped}\""));
        // Only an open one's row says who reviews it.
        let (state, more) = match merged {
            true => ("MERGED", ""),
            false => ("OPEN", "&fields=%2Bvalues.participants"),
        };
        let path = format!(
            "repositories/{}/pullrequests?q={q}&state={state}&sort=-updated_on&pagelen=10{more}",
            repo.path
        );
        let page = api_json(&self.0, &repo.host, "GET", &path, None, GH_SECS)?;
        Ok(page["values"].clone())
    }

    fn one(&self, repo: &Repo, number: u64) -> Result<Value, String> {
        let path = format!("repositories/{}/pullrequests/{number}", repo.path);
        api_json(&self.0, &repo.host, "GET", &path, None, GH_SECS)
    }

    fn checks(&self, repo: &Repo, bb: &Value) -> ChecksRead {
        checks::fetch_checks_for_pr(&self.0, repo, bb)
    }

    fn file(
        &self,
        repo: &Repo,
        path: &str,
        commit: &str,
    ) -> Result<Result<String, String>, String> {
        let ep = format!(
            "repositories/{}/src/{commit}/{}",
            repo.path,
            encode_repo_path(path)
        );
        let (status, text) = api_raw(&self.0, &repo.host, &ep, GH_SECS)?;
        let why = || format!("Bitbucket ({status}): couldn't read {path} at {commit}");
        match status {
            200..300 => Ok(Ok(text)),
            404 => Ok(Err(why())),
            _ => Err(why()),
        }
    }

    fn state(bb: &Value) -> &'static str {
        bb_state(bb)
    }

    fn belongs(bb: &Value, repo: &Repo, branch: &str, head: Option<&str>) -> bool {
        checks::bb_belongs(bb, repo, branch, head)
    }

    fn exact(bb: &Value, repo: &Repo, head: Option<&str>) -> bool {
        checks::bb_exact(bb, repo, head)
    }

    fn row(bb: &Value, checks: Option<&[Value]>) -> Value {
        row_from_bb(bb, checks)
    }
}
