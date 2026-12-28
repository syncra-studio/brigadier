//! Content-validated in-memory cache for the routing table.

use brigadier_core::trust::{Digest, digest};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

type Stamp = (u64, [Digest; 5], Vec<(String, Digest)>);
static CACHE: Mutex<Option<(PathBuf, Stamp, Value)>> = Mutex::new(None);

pub(super) fn get_or_build(data: &Path, build: impl FnOnce() -> Value) -> Value {
    let mut agents: Vec<(String, Digest)> = fs::read_dir(data.join("agents"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_str()?.to_string();
            name.ends_with(".json").then(|| (name, digest(&e.path())))
        })
        .collect();
    agents.sort();
    let stamp: Stamp = (
        brigadier_frames::log::now_ms() / 60_000,
        [
            digest(&data.join(super::FILE)),
            digest(&data.join("benchmarks.json")),
            digest(&data.join("settings.json")),
            digest(&data.join("accounts.json")),
            digest(&data.join("usage.json")),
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
