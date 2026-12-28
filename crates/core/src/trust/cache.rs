//! Content-verified cache of already-synced trusted folder entries.

use crate::projects::Project;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

pub type Digest = Option<(u64, u64)>;
type Key = (PathBuf, String, PathBuf);
type Stamps = (Digest, Digest, Digest, String);
static VERIFIED: OnceLock<Mutex<HashMap<Key, Stamps>>> = OnceLock::new();

/// A file's length and FNV-1a hash; None where it can't be read.
pub fn digest(path: &Path) -> Digest {
    let bytes = fs::read(path).ok()?;
    let hash = bytes.iter().fold(0xcbf29ce484222325u64, |h, &b| {
        (h ^ b as u64).wrapping_mul(0x100000001b3)
    });
    Some((bytes.len() as u64, hash))
}

fn entry(data: &Path, id: &str, p: &Project, file: &Path) -> (Key, Stamps) {
    (
        (data.to_path_buf(), id.to_string(), file.to_path_buf()),
        (
            digest(&data.join("projects.json")),
            digest(&data.join("trust.json")),
            digest(file),
            p.folder.clone(),
        ),
    )
}

pub(super) fn hit(data: &Path, id: &str, p: &Project, file: &Path) -> bool {
    if p.trusted != Some(true) {
        return false;
    }
    let (key, stamps) = entry(data, id, p, file);
    VERIFIED
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        == Some(&stamps)
}

pub(super) fn remember(data: &Path, id: &str, p: &Project, file: &Path) {
    if p.trusted != Some(true) {
        return;
    }
    let (key, stamps) = entry(data, id, p, file);
    VERIFIED
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, stamps);
}

pub(super) fn clear(data: &Path, id: Option<&str>) {
    VERIFIED
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .retain(|(d, pid, _), _| d != data || id.is_some_and(|want| pid != want));
}
