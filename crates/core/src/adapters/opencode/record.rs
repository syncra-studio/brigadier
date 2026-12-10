//! OpenCode's own record of a session: whether it's still there, and what it holds.

use super::{OpenCode, sha1};
use crate::Spec;
use crate::adapters::{home_path, s};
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
    let db = home_path(".local/share/opencode/opencode.db");
    let found = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY).and_then(|db| {
        db.busy_timeout(Duration::from_secs(2))?;
        db.query_row("SELECT 1 FROM session_v2 WHERE id = ?1", [resume], |_| {
            Ok(())
        })
    });
    matches!(found, Err(Error::QueryReturnedNoRows))
}

/// Assistant texts and tool calls in its export.
pub(super) fn counts(o: &OpenCode, spec: &Spec, resume: &str) -> Option<(u64, u64)> {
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
