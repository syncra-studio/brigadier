//! Stamp-validated in-memory cache for the routing table.

use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

type Stamp = ([u64; 5], Vec<(String, u64)>);
static CACHE: Mutex<Option<(PathBuf, Stamp, Value)>> = Mutex::new(None);

fn meta(path: &Path) -> u64 {
    let Ok(m) = fs::metadata(path) else {
        return 0;
    };
    let t = m
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos() as u64);
    t ^ m.len().rotate_left(17)
}

pub(super) fn get_or_build(data: &Path, build: impl FnOnce() -> Value) -> Value {
    let mut agents: Vec<(String, u64)> = fs::read_dir(data.join("agents"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_str()?.to_string();
            name.ends_with(".json").then(|| (name, meta(&e.path())))
        })
        .collect();
    agents.sort();
    let stamp: Stamp = (
        [
            meta(&data.join(super::FILE)),
            super::jobs::scores::stamp(data),
            meta(&data.join("settings.json")),
            meta(&data.join("accounts.json")),
            meta(&data.join("usage.json")),
        ],
        agents,
    );
    if let Some((d, s, v)) = CACHE.lock().unwrap_or_else(|e| e.into_inner()).as_ref()
        && d == data
        && s == &stamp
    {
        return v.clone();
    }
    let v = build();
    *CACHE.lock().unwrap_or_else(|e| e.into_inner()) = Some((data.to_path_buf(), stamp, v.clone()));
    v
}
