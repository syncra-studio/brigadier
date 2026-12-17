//! Where a session and its workers keep what they make: a screenshot, a recording, a page's or an
//! app's capture, its checkout's files.

use crate::check_id;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

/// The folder, canonical, that holds `path` where `owner`'s agent or one of its workers, any
/// depth, made it: that session's own `tmp`, the browser's, the simulator's or the computer's
/// shots, or its checkout. None for any other file.
pub fn artifact_root(data: &Path, owner: &str, path: &Path) -> Option<PathBuf> {
    let canonical = |p: &Path| brigadier_frames::canonical(p).ok();
    let real = canonical(path)?;
    let by = real.strip_prefix(canonical(&data.join("sessions"))?).ok()?;
    let by = by.components().next()?.as_os_str().to_str()?;
    let mut at = by.to_string();
    for _ in 0..8 {
        if at == owner {
            let dir = crate::session_dir(data, by);
            let shots = ["simulator", "browser", "computer"].map(|d| dir.join(d));
            let checkout = crate::git::files_of(data, &crate::git::Target::Session(by));
            return (std::iter::once(crate::background::tmp(&dir)).chain(shots))
                .chain(checkout.map(|c| c.root))
                .filter_map(|d| canonical(&d))
                .find(|d| real.starts_with(d));
        }
        let link = fs::read(crate::session_dir(data, &at).join("worker.json")).ok()?;
        let link: Value = serde_json::from_slice(&link).ok()?;
        at = link["parent"]
            .as_str()
            .filter(|p| check_id(p).is_ok())?
            .into();
    }
    None
}
