//! Which saved agent check a folder reads [C27]. Each agent's checks are kept per folder in
//! `agents/<name>.json` (`{folder: check}`). A folder's own check, whenever saved, even one that
//! listed nothing or failed: it's what that folder allows. Else the check of the project folder a
//! session's worktree was made from, its same settings. Else home's, marked provisional. Files
//! only: nothing here runs an agent.

use crate::{projects, worktrees};
use brigadier_frames::system;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

/// A folder's key: its real path where it exists (`/tmp` is `/private/tmp`), else as given less
/// a trailing slash.
pub fn key(cwd: &Path) -> String {
    match brigadier_frames::canonical(cwd) {
        Ok(real) => real.to_string_lossy().into_owned(),
        Err(_) => {
            let s = cwd.to_string_lossy();
            let trimmed = s.trim_end_matches('/');
            if trimmed.is_empty() {
                s.into_owned()
            } else {
                trimmed.to_string()
            }
        }
    }
}

/// The file name an agent's checks are kept under: one account's own, where one is chosen ("" the
/// computer's login).
pub fn name(agent: &str, account: Option<&str>) -> String {
    account.map_or_else(|| agent.to_string(), |id| format!("{agent}.account-{id}"))
}

/// `kept` for `agent` on `account`. The computer's login ("") also reads the check made with no
/// account picked when that one ran on it: that check runs on the Use pick, else that login.
pub fn kept_on(data: &Path, agent: &str, account: Option<&str>, cwd: &Path) -> Option<Value> {
    kept(data, &name(agent, account), cwd).or_else(|| {
        (account == Some(""))
            .then(|| kept(data, agent, cwd))?
            .filter(|c| c["account"] == "")
    })
}

/// The check saved for exactly this folder: under its key, else under the path as given (checks
/// kept before keys were canonical).
pub fn saved(data: &Path, agent: &str, cwd: &Path) -> Option<Value> {
    let path = data.join("agents").join(format!("{agent}.json"));
    let all: serde_json::Map<String, Value> = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    // Keys an older build's canonicalize left `\\?\` on (port.md).
    let all: serde_json::Map<_, _> = (all.into_iter())
        .map(|(k, v)| (brigadier_frames::plain(&k), v))
        .collect();
    let at = |k: &str| all.get(k).filter(|v| v.is_object()).cloned();
    at(&key(cwd)).or_else(|| at(cwd.to_str()?))
}

/// The check `cwd` reads for `agent`: its own, else its worktree's project folder's (`from:
/// "project"`), else home's (`from: "home"`).
pub fn kept(data: &Path, agent: &str, cwd: &Path) -> Option<Value> {
    if let Some(own) = saved(data, agent, cwd) {
        return Some(own);
    }
    let home = system::home_path("");
    let from = |c: Option<Value>, from: &str| {
        c.map(|mut c| {
            c["from"] = from.into();
            c
        })
    };
    let source = source(data, cwd).filter(|s| key(s) != key(cwd));
    (source.and_then(|s| from(saved(data, agent, &s), "project")))
        .or_else(|| (key(&home) != key(cwd)).then(|| from(saved(data, agent, &home), "home"))?)
}

/// The project folder a session's worktree (`<data>/sessions/<id>/[work.noindex/]worktree`) was made from.
fn source(data: &Path, cwd: &Path) -> Option<PathBuf> {
    if cwd.file_name()? != "worktree" {
        return None;
    }
    let up = cwd.parent()?;
    let session = match up.file_name().and_then(|n| n.to_str()) {
        Some(worktrees::WORK_ROOT) => up.parent()?,
        _ => up,
    };
    let id = session.file_name()?.to_str()?;
    let dir = crate::session_dir(data, id);
    let cwd_key = key(cwd);
    if key(&worktrees::path(data, id)) != cwd_key
        && key(&dir.join("worktree")) != cwd_key
        && key(&worktrees::default_in(&dir)) != cwd_key
    {
        return None;
    }
    let project = crate::load(data, id).ok()?.project?;
    Some(PathBuf::from(projects::get(data, &project).ok()?.folder))
}
