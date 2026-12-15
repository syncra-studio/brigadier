//! Fast workspace watermark (`HEAD`, `tree_hash`, `latest_edit_ms`) so audits, screenshots,
//! checks and invariants can be proved fresh against the exact repo state.

use crate::workers;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

#[derive(Serialize, Deserialize, Clone, Default, Debug)]
pub struct Watermark {
    pub head: Option<String>,
    pub tree_hash: String,
    pub dirty: bool,
    pub latest_edit_ms: u64,
}

fn mtime_ns(path: &Path) -> u128 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos())
}

/// Computes a deterministic watermark for `cwd` in <5 ms: `HEAD`, SHA-256 over `HEAD` + dirty/untracked
/// file paths/sizes/mtimes, and the newest edit/commit timestamp in ms.
pub fn watermark(cwd: &str) -> Watermark {
    let head = workers::git(cwd, &["rev-parse", "HEAD"])
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let status =
        workers::git(cwd, &["status", "--porcelain", "--untracked-files=all"]).unwrap_or_default();
    let mut hasher = Sha256::new();
    hasher.update(head.as_deref().unwrap_or("none").as_bytes());
    hasher.update(b"\0");
    let root = Path::new(cwd);
    let mut latest_ns: u128 = 0;

    if let Some(git_dir) = workers::git(cwd, &["rev-parse", "--git-dir"]) {
        let g = git_dir.trim();
        let gpath = if Path::new(g).is_absolute() {
            Path::new(g).to_path_buf()
        } else {
            root.join(g)
        };
        latest_ns = latest_ns
            .max(mtime_ns(&gpath.join("HEAD")))
            .max(mtime_ns(&gpath.join("index")));
        if let Some(ref_name) = workers::git(cwd, &["symbolic-ref", "-q", "HEAD"]) {
            latest_ns = latest_ns.max(mtime_ns(&gpath.join(ref_name.trim())));
        }
    }
    if let Some(ct) = workers::git(cwd, &["log", "-1", "--format=%ct"])
        && let Ok(secs) = ct.trim().parse::<u128>()
    {
        latest_ns = latest_ns.max(secs * 1_000_000_000);
    }

    let mut dirty = false;
    for line in status.lines().take(500) {
        if line.len() < 4 {
            continue;
        }
        dirty = true;
        let code = &line[..2];
        let raw_path = line[3..].trim();
        let rel = raw_path.rsplit_once(" -> ").map_or(raw_path, |(_, to)| to);
        let rel = rel.trim_matches('"');
        let full = root.join(rel);
        hasher.update(code.as_bytes());
        hasher.update(b":");
        hasher.update(rel.as_bytes());
        hasher.update(b":");
        match fs::metadata(&full) {
            Ok(meta) => {
                let mt = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map_or(0, |d| d.as_nanos());
                latest_ns = latest_ns.max(mt);
                hasher.update(meta.len().to_le_bytes());
                hasher.update(mt.to_le_bytes());
            }
            Err(_) => hasher.update(b"gone"),
        }
        hasher.update(b"\n");
    }

    let tree_hash: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    Watermark {
        head,
        tree_hash,
        dirty,
        latest_edit_ms: (latest_ns / 1_000_000) as u64,
    }
}

/// Checks whether a stamped artifact (`head`, `tree_hash`, `at`) is still fresh against `now`.
pub fn is_fresh(
    head: Option<&str>,
    tree_hash: Option<&str>,
    at: u64,
    now: &Watermark,
) -> Result<(), String> {
    if let (Some(was), Some(curr)) = (head, now.head.as_deref())
        && was != curr
    {
        return Err(format!(
            "taken at commit {} before current HEAD {}",
            short(was),
            short(curr)
        ));
    }
    if let Some(was_hash) = tree_hash.filter(|h| !h.is_empty()) {
        if was_hash != now.tree_hash {
            return Err("workspace was edited after it was captured".into());
        }
        return Ok(());
    }
    if now.latest_edit_ms > 0 && at < now.latest_edit_ms {
        return Err("captured before the latest workspace edit".into());
    }
    Ok(())
}

pub fn short(sha: &str) -> &str {
    &sha[..sha.len().min(7)]
}
