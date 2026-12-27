//! Cached metadata of the last rewind snapshot, enabling an O(stat) clean fast path.

use super::modes::Modes;
use crate::write_atomic;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fmt::Write;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

const LAST_CACHE: &str = "last.json";
const MAX_CACHE_ENTRIES: usize = 4000;

#[derive(Serialize, Deserialize)]
pub(super) struct Cached {
    pub(super) index_stamp: String,
    pub(super) exclude: String,
    pub(super) tracked: Vec<String>,
    pub(super) out_base: BTreeMap<String, String>,
    pub(super) entries: Vec<String>,
    pub(super) empty_dirs: Vec<String>,
    pub(super) modes_map: Modes,
    pub(super) tree: String,
    pub(super) modes: Option<String>,
}

/// Combines file metadata with the git index's trailing 20/32-byte checksum so same-tick,
/// same-size index rewrites still invalidate the cache in O(1).
fn index_stamp(index: &Path) -> Option<String> {
    let mut f = fs::File::open(index).ok()?;
    let meta = f.metadata().ok()?;
    let tail_len = meta.len().min(32) as usize;
    let mut tail = [0u8; 32];
    f.seek(SeekFrom::End(-(tail_len as i64))).ok()?;
    f.read_exact(&mut tail[..tail_len]).ok()?;
    let mut stamp = crate::os::stamp(&meta);
    stamp.push(':');
    for b in &tail[..tail_len] {
        let _ = write!(stamp, "{b:02x}");
    }
    Some(stamp)
}

pub(super) fn has_dir_entry(nul_list: &[u8]) -> bool {
    nul_list.split(|&b| b == 0).any(|p| p.ends_with(b"/"))
}

pub(super) fn load(git: &Path, index: &Path) -> Option<Cached> {
    let stamp = index_stamp(index)?;
    let cached: Cached = serde_json::from_slice(&fs::read(git.join(LAST_CACHE)).ok()?).ok()?;
    (cached.index_stamp == stamp
        && cached.empty_dirs.is_empty()
        && !cached.entries.iter().any(|e| e.starts_with("160000 ")))
    .then_some(cached)
}

pub(super) fn save(git: &Path, index: &Path, mut next: Cached) {
    let path = git.join(LAST_CACHE);
    if next.entries.len() <= MAX_CACHE_ENTRIES
        && next.empty_dirs.is_empty()
        && !next.entries.iter().any(|e| e.starts_with("160000 "))
        && let Some(stamp) = index_stamp(index)
    {
        next.index_stamp = stamp;
        if let Ok(bytes) = serde_json::to_vec(&next) {
            let _ = write_atomic(&path, &bytes);
        }
    } else {
        let _ = fs::remove_file(&path);
    }
}

pub(super) fn clear(git: &Path) {
    let _ = fs::remove_file(git.join(LAST_CACHE));
}

/// Initializes a bare `rewind.git` store directly on disk without spawning git.
pub(super) fn init_bare(git: &Path) -> std::io::Result<()> {
    // Written last, so it's there only once the store is whole.
    if git.join("info/attributes").exists() {
        return Ok(());
    }
    for sub in [
        "objects/info",
        "objects/pack",
        "refs/heads",
        "refs/tags",
        "info",
    ] {
        fs::create_dir_all(git.join(sub))?;
    }
    if !git.join("HEAD").exists() {
        fs::write(git.join("HEAD"), "ref: refs/heads/main\n")?;
    }
    if !git.join("config").exists() {
        let filemode = if cfg!(windows) { "false" } else { "true" };
        fs::write(
            git.join("config"),
            format!(
                "[core]\n\trepositoryformatversion = 0\n\tfilemode = {filemode}\n\tbare = true\n[gc]\n\tauto = 0\n"
            ),
        )?;
    }
    // The same bytes back, whatever the project's filters and line endings do.
    fs::write(
        git.join("info/attributes"),
        "* -text -filter -ident -working-tree-encoding\n",
    )
}

pub(super) struct TempFiles(pub(super) Vec<std::path::PathBuf>);
impl Drop for TempFiles {
    fn drop(&mut self) {
        for p in &self.0 {
            let _ = fs::remove_file(p);
        }
    }
}

/// Recursively removes empty subdirectories under `dir` only when `mine(d)` allows it, preserving
/// user-created empty directories that `back.kept` wants left on disk.
pub(super) fn prune_unkept_empty(dir: &Path, mine: &dyn Fn(&Path) -> bool) {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let p = entry.path();
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            prune_unkept_empty(&p, mine);
        }
    }
    if mine(dir) {
        let _ = fs::remove_dir(dir);
    }
}
