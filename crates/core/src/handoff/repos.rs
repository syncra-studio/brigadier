//! The other repos a session and its workers worked in, each with what's left in it (issue 7):
//! found from the paths their steps named outside the session's own folder.

use super::Past;
use super::text::{git, git_result};
use crate::Spec;
use serde_json::{Value, json};
use std::path::Path;

/// Sync state of a git repo against its upstream/remotes: `(label, has_local_only_work, json_fields)`.
/// - With upstream: ahead / behind / up to date (`has_local_only_work = ahead > 0 || behind > 0`).
/// - Without upstream, with remotes: `"no upstream, N commits on no remote"` (`has_local_only_work = n > 0`).
/// - With no remotes at all: `"no remote"` (`has_local_only_work = head has >= 1 commit`).
pub(super) fn git_sync(dir: &str) -> (String, bool, Value) {
    if let Ok(lr) = git_result(dir, &["rev-list", "--left-right", "--count", "@{u}...HEAD"])
        && let Some((b, a)) = lr.split_once('\t')
    {
        let behind = b.trim().parse::<u64>().unwrap_or(0);
        let ahead = a.trim().parse::<u64>().unwrap_or(0);
        let label = match (ahead, behind) {
            (0, 0) => "up to date".into(),
            (a, 0) => format!("{a} ahead"),
            (0, b) => format!("{b} behind"),
            (a, b) => format!("{a} ahead, {b} behind"),
        };
        return (
            label,
            ahead > 0 || behind > 0,
            json!({"upstream": true, "ahead": ahead, "behind": behind}),
        );
    }
    let has_remote = git_result(dir, &["remote"]).is_ok_and(|r| !r.trim().is_empty());
    if !has_remote {
        let local = git_result(dir, &["rev-list", "--count", "HEAD"])
            .ok()
            .and_then(|n| n.trim().parse::<u64>().ok())
            .unwrap_or(0);
        return (
            "no remote".into(),
            local > 0,
            json!({"upstream": false, "remote": false}),
        );
    }
    let unpushed = git_result(dir, &["rev-list", "--count", "HEAD", "--not", "--remotes"])
        .ok()
        .and_then(|n| n.trim().parse::<u64>().ok())
        .unwrap_or(0);
    let noun = if unpushed == 1 { "commit" } else { "commits" };
    (
        format!("no upstream, {unpushed} {noun} on no remote"),
        unpushed > 0,
        json!({"upstream": false, "remote": true, "commits_on_no_remote": unpushed}),
    )
}

/// The most other repos listed, and folders looked at for them (proposed): each costs git calls.
const REPOS: usize = 6;
const FOLDERS: usize = 64;
/// The newest workers whose logs are read, and the most bytes of them (proposed).
const WORKERS: usize = 8;
const LOGS: u64 = 16 << 20;

/// The paths a step names: the files it changed, and each absolute or home path in its whole
/// command (its shown input is shortened), as a `cd` or `git -C` gives one.
pub(super) fn named(item: &Value) -> Vec<String> {
    if item["kind"] != "tool" {
        return vec![];
    }
    let home = std::env::var("HOME").unwrap_or_default();
    let changed =
        (item["changes"].as_array().into_iter().flatten()).filter_map(|c| c["path"].as_str());
    let line = item["command"]
        .as_str()
        .or(item["input"].as_str())
        .unwrap_or("");
    let words = line.split_whitespace();
    let words = words.map(|w| w.trim_matches(|c: char| "'\"`;&|()<>,".contains(c)));
    let words = words.filter_map(|w| match w.strip_prefix("~/") {
        Some(rest) if !home.is_empty() => Some(format!("{home}/{rest}")),
        _ => w.starts_with('/').then(|| w.to_string()),
    });
    changed.map(String::from).chain(words).collect()
}

/// Other repos the session worked in (issue 7): the roots of the files its steps named outside
/// its folder, and the folders its workers run in outside their own worktree, each with its
/// branch and what isn't committed or pushed. Checkouts of the session's own repo are not others.
pub(super) fn others(spec: &Spec, p: &Past, was: Option<&str>) -> String {
    let common = |dir: &str| {
        git(
            dir,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )
    };
    let mine = common(&spec.cwd);
    let inside = |f: &str, base: &str| Path::new(f).starts_with(base);
    let mut folders: Vec<String> = vec![];
    let mut add = |dir: &Path| {
        // The nearest folder still on disk.
        let dir = dir
            .ancestors()
            .find(|d| d.is_dir())
            .map(|d| d.display().to_string());
        if let Some(d) = dir.filter(|d| !folders.contains(d) && folders.len() < FOLDERS) {
            folders.push(d);
        }
    };
    // Sessions' own worktrees are their workers', each on its own line already.
    let sessions = spec
        .dir
        .parent()
        .map_or(String::new(), |d| d.display().to_string());
    let elsewhere = |f: &str, cwd: &str| {
        f.starts_with('/') && !inside(f, cwd) && (sessions.is_empty() || !inside(f, &sessions))
    };
    let mut files: Vec<String> = (p.named.iter().rev())
        .filter(|f| elsewhere(f, &spec.cwd) && was.is_none_or(|w| !inside(f, w)))
        .cloned()
        .collect();
    // The newest workers' folders and the files their steps named outside them: reading each
    // one's record costs, so only the newest few (proposed).
    let mut records = super::open::records(&spec.dir);
    records.reverse();
    let mut left = LOGS;
    for r in records.iter().take(WORKERS) {
        let dir = spec.dir.with_file_name(r["wid"].as_str().unwrap_or(""));
        // The scan is bounded by its logs' size, so a renewal never waits on long histories.
        let size = std::fs::metadata(dir.join("log")).map_or(0, |m| m.len());
        left = match left.checked_sub(size) {
            Some(l) => l,
            None => continue,
        };
        let link = std::fs::read(dir.join("session.json")).ok();
        let link: Value = link
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let cwd = link["cwd"].as_str().unwrap_or("");
        if !cwd.is_empty() && elsewhere(cwd, &dir.display().to_string()) {
            add(Path::new(cwd));
        }
        let _ = crate::archive::each(&dir, |item, _| {
            files.extend(named(item).into_iter().filter(|f| elsewhere(f, cwd)));
        });
    }
    for f in &files {
        add(Path::new(f));
    }
    let mut roots: Vec<String> = vec![];
    for dir in &folders {
        let root = git(dir, &["rev-parse", "--show-toplevel"]);
        if !root.is_empty() && !roots.contains(&root) && (mine.is_empty() || common(&root) != mine)
        {
            roots.push(root);
        }
    }
    // Only one with work left (dirty, ahead/behind, or local commits not on any remote).
    let lines = roots.iter().filter_map(|root| {
        let dirty = git(root, &["status", "--porcelain"]).lines().count();
        let (sync, local_work, _) = git_sync(root);
        let branch = git(root, &["rev-parse", "--abbrev-ref", "HEAD"]);
        (dirty > 0 || local_work)
            .then(|| format!("- {root}: branch {branch}, {dirty} uncommitted, {sync}\n"))
    });
    let lines: String = lines.take(REPOS).collect();
    match lines.is_empty() {
        true => lines,
        false => format!(
            "Other repos you or your workers worked in, with work not committed or pushed:\n{lines}"
        ),
    }
}
