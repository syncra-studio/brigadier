//! OpenCode's own record of a session: whether it's still there, and what it holds.

use super::{OpenCode, sha1};
use crate::{Run, Spec};
use brigadier_frames::system::{home_path, s};
use rusqlite::{Connection, Error, OpenFlags};
use serde_json::Value;
use std::path::PathBuf;
use std::time::Duration;

/// OpenCode snapshot dirs for this session's worktree and any folder-chat claimed worktrees.
pub(super) fn snapshot_dirs(spec: &Spec) -> Vec<PathBuf> {
    let made = (spec.dir.join("worktree.json").exists()).then(|| {
        let dir = brigadier_frames::canonical(&spec.dir).unwrap_or(spec.dir.clone());
        let legacy = dir.join("worktree");
        if legacy.exists() {
            legacy
        } else {
            crate::worktrees::default_in(&dir)
        }
    });
    let snap_root = std::env::var_os("XDG_DATA_HOME")
        .filter(|v| !v.is_empty())
        .map(|d| PathBuf::from(d).join("opencode/snapshot"))
        .unwrap_or_else(|| home_path(".local/share/opencode/snapshot"));
    let wts = crate::worktrees::folder(&spec.dir)
        .or(made)
        .into_iter()
        .chain(
            crate::folder::claims(&spec.dir)
                .into_iter()
                .filter_map(|(_, r)| crate::worktrees::folder(&r)),
        );
    let mut out = vec![];
    for worktree in wts {
        let name = sha1(worktree.to_string_lossy().as_bytes());
        out.extend(
            std::fs::read_dir(&snap_root)
                .into_iter()
                .flatten()
                .flatten()
                .map(|p| p.path().join(&name)),
        );
    }
    out
}

/// Asked for an id it doesn't have, its server makes an empty session of it, so its store is read
/// first; a store it can't read proves nothing.
pub(super) fn lost(resume: &str) -> bool {
    let found = holds("SELECT 1 FROM session_v2 WHERE id = ?1", &[resume]);
    matches!(found, Err(Error::QueryReturnedNoRows))
}

/// Whether its session or a subagent's holds input `cid`, by the helper's tag: taken in, as one
/// still waiting is only in its inbox.
pub(super) fn took(resume: &str, cid: &str) -> bool {
    let tagged = "SELECT 1 FROM session_message WHERE type IN ('user', 'synthetic')
        AND session_id IN (SELECT id FROM session_v2 WHERE id = ?1 OR parent_id = ?1)
        AND json_extract(data, '$.metadata.brigadier') = ?2";
    holds(tagged, &[resume, cid]).is_ok()
}

fn holds(query: &str, with: &[&str]) -> rusqlite::Result<()> {
    let db = home_path(".local/share/opencode/opencode.db");
    let db = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(Duration::from_secs(2))?;
    db.query_row(query, rusqlite::params_from_iter(with), |_| Ok(()))
}

/// Assistant texts and tool calls in its export.
pub(super) fn counts(o: &OpenCode, spec: &Run, resume: &str) -> Option<(u64, u64)> {
    let out = o.run(spec, &["session", "export", resume]).ok()?;
    let v: Value = serde_json::from_str(&out[out.find('{')?..]).ok()?;
    let (mut texts, mut tools) = (0, 0);
    for m in v["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| s(m, &["type"]) == "assistant")
    {
        for p in m["content"].as_array().into_iter().flatten() {
            match s(p, &["type"]) {
                "text" => texts += 1,
                "tool" => tools += 1,
                _ => {}
            }
        }
    }
    Some((texts, tools))
}

/// Its commands' output files, as the session recorded them, only ever in its shell folder;
/// and the snapshot repo of the session's own worktree. One of a folder others use stays.
pub(super) fn external(spec: &Run) -> Vec<PathBuf> {
    let mut files = vec![];
    let _ = crate::read(&spec.dir, |item| {
        if item["kind"] == "external" {
            files.push(PathBuf::from(s(item, &["path"])));
        }
    });
    files.retain(|p| {
        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let shell = p
            .parent()
            .and_then(std::path::Path::parent)
            .and_then(std::path::Path::file_name);
        let plain = (p.components()).all(|c| {
            matches!(
                c,
                std::path::Component::Prefix(_)
                    | std::path::Component::RootDir
                    | std::path::Component::Normal(_)
            )
        });
        p.is_absolute()
            && plain
            && name.starts_with("sh_")
            && name.ends_with(".out")
            && shell == Some("shell".as_ref())
    });
    files.extend(snapshot_dirs(spec));
    files
}
