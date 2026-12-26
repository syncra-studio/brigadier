//! Stamp-verified cache of already-synced folder trust entries.

use crate::projects::Project;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

type Key = (PathBuf, String, PathBuf);
type Stamps = (String, String, String, String, Option<bool>);
static VERIFIED: OnceLock<Mutex<HashMap<Key, Stamps>>> = OnceLock::new();

fn stamp(path: &Path) -> String {
    fs::metadata(path).map_or_else(|_| "-".into(), |m| crate::os::stamp(&m))
}

fn entry(data: &Path, id: &str, p: &Project, file: &Path) -> (Key, Stamps) {
    (
        (data.to_path_buf(), id.to_string(), file.to_path_buf()),
        (
            stamp(&data.join("projects.json")),
            stamp(&data.join("trust.json")),
            stamp(file),
            p.folder.clone(),
            p.trusted,
        ),
    )
}

pub(super) fn hit(data: &Path, id: &str, p: &Project, file: &Path) -> bool {
    let (key, stamps) = entry(data, id, p, file);
    VERIFIED
        .get_or_init(Default::default)
        .lock()
        .unwrap()
        .get(&key)
        == Some(&stamps)
}

pub(super) fn remember(data: &Path, id: &str, p: &Project, file: &Path) {
    let (key, stamps) = entry(data, id, p, file);
    VERIFIED
        .get_or_init(Default::default)
        .lock()
        .unwrap()
        .insert(key, stamps);
}
