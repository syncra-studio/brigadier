//! "On this Mac" in Add project: the git repositories beside projects already added, that is the
//! folders directly in each added project's parent folder that hold a `.git` folder, minus those
//! added, newest changed first. Nothing else is read and no folder deeper.

use crate::adapters::home_path;
use crate::projects;
use crate::repos::{protected, used_ms};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// Proposed: enough to choose from, few enough to read at once.
const MAX_NEARBY: usize = 30;

pub fn nearby(data: &Path) -> io::Result<Vec<Value>> {
    let home = brigadier_frames::canonical(home_path("")).unwrap_or_else(|_| home_path(""));
    let added = projects::list(data)?;
    let folders: HashSet<PathBuf> = added.iter().map(|p| PathBuf::from(&p.folder)).collect();
    let parents: HashSet<PathBuf> = folders
        .iter()
        .filter_map(|f| f.parent().map(Path::to_path_buf))
        .filter(|p| p != &home && !protected(&home, p))
        .collect();
    let mut repos: Vec<(u64, PathBuf)> = vec![];
    for parent in parents {
        let Ok(entries) = fs::read_dir(&parent) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            // Links are passed over, so it never leaves the folder it was given.
            let dir = entry.file_type().is_ok_and(|t| t.is_dir());
            if !dir
                || entry.file_name().to_string_lossy().starts_with('.')
                || folders.contains(&path)
            {
                continue;
            }
            if path.join(".git").is_dir() {
                repos.push((used_ms(&path), path));
            }
        }
    }
    repos.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    repos.truncate(MAX_NEARBY);
    Ok(repos
        .into_iter()
        .map(|(used, path)| {
            let name = path.file_name().map(|n| n.to_string_lossy().into_owned());
            json!({"path": path.display().to_string(), "name": name, "used": used})
        })
        .collect())
}
