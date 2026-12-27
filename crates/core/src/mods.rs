//! Brigadier's own extensions ("mods") under `<data>/mods/<id>/`: `state.json` (on or off) and, for
//! one with files of its own, a `mod.json` manifest. Any other folder there is left alone.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

pub fn dir(data: &Path) -> PathBuf {
    data.join("mods")
}

pub fn mod_dir(data: &Path, id: &str) -> PathBuf {
    dir(data).join(id)
}

/// Whether the Simulators integration is enabled (on unless explicitly toggled off).
pub fn simulators_on(data: &Path) -> bool {
    load_state(&mod_dir(data, "simulators")).is_none_or(|s| s.on)
}

/// Whether the Mockups board is on: built in, so on unless turned off.
pub fn mockups_on(data: &Path) -> bool {
    load_state(&mod_dir(data, "mockups")).is_none_or(|s| s.on)
}

/// Whether the Simulators integration is installed and turned on.
pub fn simulators_ready(data: &Path) -> bool {
    let dirs = ["simulator", "android", "jdk", "openh264"];
    let installed =
        dirs.iter().any(|d| data.join(d).exists()) || mod_dir(data, "simulators").exists();
    installed && simulators_on(data)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Manifest {
    pub id: String,
    pub name: String,
    #[serde(default = "default_version")]
    pub version: String,
    #[serde(default)]
    pub tier: String,
    #[serde(default)]
    pub line: String,
    #[serde(default)]
    pub about: String,
    #[serde(default)]
    pub maker: String,
}

fn default_version() -> String {
    "0.1.0".into()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct State {
    #[serde(default = "default_true")]
    pub on: bool,
    #[serde(default = "default_scope")]
    pub scope: Value,
}

fn default_true() -> bool {
    true
}

fn default_scope() -> Value {
    json!({"all": true})
}

impl Default for State {
    fn default() -> Self {
        Self {
            on: true,
            scope: default_scope(),
        }
    }
}

/// Reads `<root>/state.json` when present.
pub fn load_state(root: &Path) -> Option<State> {
    fs::read(root.join("state.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
}

/// The state of an extension its manifest says is installed.
pub fn load(data: &Path, id: &str) -> Option<State> {
    let root = mod_dir(data, id);
    let manifest: Manifest = serde_json::from_slice(&fs::read(root.join("mod.json")).ok()?).ok()?;
    (manifest.id == id).then(|| load_state(&root).unwrap_or_default())
}

pub fn save_state(root: &Path, state: &State) -> io::Result<()> {
    fs::create_dir_all(root)?;
    let bytes = serde_json::to_vec_pretty(state)?;
    crate::write_atomic(&root.join("state.json"), &bytes)
}

pub fn save_manifest(root: &Path, manifest: &Manifest) -> io::Result<()> {
    fs::create_dir_all(root)?;
    let bytes = serde_json::to_vec_pretty(manifest)?;
    crate::write_atomic(&root.join("mod.json"), &bytes)
}

/// Recursive size of a mod's folder on disk (symlinks not followed).
pub fn disk_bytes(root: &Path) -> u64 {
    let mut total = 0u64;
    let mut stack = vec![root.to_path_buf()];
    while let Some(next) = stack.pop() {
        let Ok(meta) = fs::symlink_metadata(&next) else {
            continue;
        };
        if meta.is_symlink() {
            continue;
        }
        if meta.is_dir() {
            for entry in fs::read_dir(&next).into_iter().flatten().flatten() {
                stack.push(entry.path());
            }
        } else {
            total = total.saturating_add(meta.len());
        }
    }
    total
}
