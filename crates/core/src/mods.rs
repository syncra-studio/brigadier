//! Installable integrations ("mods") under `<data>/mods/<id>/`: each holds a `mod.json` manifest,
//! `state.json` (on/off and project scope), and optional executable, `help.txt`, Agent Skills and
//! MCP server declaration. Everything stays inside `<data>/mods/<id>/` and is removed cleanly on
//! uninstall, without ever touching another CLI's config files.

use crate::agent::COMMANDS;
use crate::library;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// Reserved names an external mod or verb cannot claim.
const RESERVED: [&str; 22] = [
    "mods",
    "mockups",
    "plugins",
    "voice",
    "computer-use",
    "simulators",
    "connections",
    "settings",
    "storage",
    "status",
    "quit",
    "hook",
    "helper",
    "uninstall-cleanup",
    "preview",
    "check",
    "a2ui",
    "draw",
    "suggest",
    "tabs",
    "attach",
    "note",
];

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

/// Whether `name` is a safe mod id or CLI verb: lowercase letters, digits and dashes, never
/// colliding with built-in Brigadier commands.
pub fn valid_id(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !name.starts_with('-')
        && !name.ends_with('-')
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !COMMANDS.contains(&name)
        && !RESERVED.contains(&name)
}

/// Valid id for first-party built-in integrations (which may hold a reserved name like `voice`).
pub fn valid_builtin_id(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !name.starts_with('-')
        && !name.ends_with('-')
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Manifest {
    pub id: String,
    pub name: String,
    #[serde(default = "default_version")]
    pub version: String,
    #[serde(default = "default_tier")]
    pub tier: String,
    #[serde(default)]
    pub line: String,
    #[serde(default)]
    pub about: String,
    #[serde(default)]
    pub maker: String,
    #[serde(default)]
    pub verb: Option<String>,
    #[serde(default)]
    pub exec: Option<String>,
    #[serde(default)]
    pub help: Option<String>,
    #[serde(default)]
    pub skills: Vec<String>,
    #[serde(default)]
    pub mcp: Option<Value>,
    #[serde(default)]
    pub source: Option<String>,
}

fn default_version() -> String {
    "0.1.0".into()
}

fn default_tier() -> String {
    "external".into()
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

#[derive(Clone, Debug)]
pub struct Mod {
    pub manifest: Manifest,
    pub state: State,
    pub root: PathBuf,
}

impl Mod {
    pub fn first_party(&self) -> bool {
        self.manifest.tier == "first_party"
    }

    /// Whether this mod is switched on for `project`.
    pub fn on_for(&self, project: Option<&str>) -> bool {
        if !self.state.on {
            return false;
        }
        if self.state.scope["all"] == true {
            return true;
        }
        project.is_some_and(|p| {
            self.state.scope["projects"]
                .as_array()
                .is_some_and(|list| list.iter().any(|x| x == p))
        })
    }

    /// The mod's CLI verb when it declares both a valid verb and an executable inside its folder.
    pub fn verb(&self) -> Option<&str> {
        let verb = self.manifest.verb.as_deref()?;
        let ok = if self.first_party() {
            valid_builtin_id(verb)
        } else {
            valid_id(verb)
        };
        (ok && self.exec_path().is_some()).then_some(verb)
    }

    /// Canonical path to the mod's executable, strictly inside `self.root`.
    pub fn exec_path(&self) -> Option<PathBuf> {
        let rel = self.manifest.exec.as_deref()?;
        let path = inside(&self.root, rel)?;
        path.is_file().then_some(path)
    }

    /// Help text for `brigadier help <verb>`.
    pub fn help_text(&self) -> String {
        let rel = self.manifest.help.as_deref().unwrap_or("help.txt");
        if let Some(path) = inside(&self.root, rel)
            && let Ok(text) = fs::read_to_string(path)
            && !text.trim().is_empty()
        {
            return text;
        }
        let verb = self.manifest.verb.as_deref().unwrap_or(&self.manifest.id);
        let desc = if !self.manifest.about.is_empty() {
            &self.manifest.about
        } else {
            &self.manifest.line
        };
        format!("brigadier {verb} [args…]\n\n{desc}")
    }

    /// Every Agent Skill folder inside this mod, as `(skill_name, canonical_path)`.
    pub fn skill_dirs(&self) -> Vec<(String, PathBuf)> {
        let mut out = vec![];
        if !self.manifest.skills.is_empty() {
            for rel in &self.manifest.skills {
                if let Some(dir) = inside(&self.root, rel)
                    && dir.join("SKILL.md").is_file()
                    && let Some(name) = dir.file_name().and_then(|n| n.to_str())
                {
                    let key = library::key_name(name);
                    if !key.is_empty() {
                        out.push((key, dir));
                    }
                }
            }
            return out;
        }
        let skills_root = self.root.join("skills");
        for entry in fs::read_dir(&skills_root).into_iter().flatten().flatten() {
            let path = entry.path();
            if let Ok(canon) = brigadier_frames::canonical(&path)
                && let Ok(root) = brigadier_frames::canonical(&self.root)
                && canon.starts_with(&root)
                && canon.join("SKILL.md").is_file()
                && let Some(name) = canon.file_name().and_then(|n| n.to_str())
            {
                let key = library::key_name(name);
                if !key.is_empty() {
                    out.push((key, canon));
                }
            }
        }
        out
    }

    /// The mod's declared MCP server normalized into the library's server shape, if any.
    pub fn mcp_server(&self) -> Option<Value> {
        let raw = self.manifest.mcp.as_ref()?;
        let obj = raw.as_object()?;
        let name = obj
            .get("name")
            .and_then(Value::as_str)
            .map(library::key_name)
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| self.manifest.id.clone());
        let mut item = json!({
            "key": format!("mod:{}", self.manifest.id),
            "kind": "server",
            "name": name,
            "on": self.state.on,
            "scope": self.state.scope,
        });
        if let Some(url) = obj.get("url").and_then(Value::as_str) {
            item["url"] = url.into();
        } else {
            let cmd = obj.get("command").and_then(Value::as_str)?;
            item["command"] = cmd.into();
            item["args"] = obj
                .get("args")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default()
                .into();
            if let Some(secrets) = obj.get("secrets").and_then(Value::as_array) {
                item["secrets"] = Value::Array(secrets.clone());
            }
        }
        Some(item)
    }
}

/// Resolves `rel` strictly inside `root`, refusing absolute paths, `..`, and symlink escapes.
pub fn inside(root: &Path, rel: &str) -> Option<PathBuf> {
    if rel.is_empty() || rel.starts_with('/') || rel.contains('\\') {
        return None;
    }
    if rel
        .split('/')
        .any(|p| p.is_empty() || p == "." || p == "..")
    {
        return None;
    }
    let canon_root = brigadier_frames::canonical(root).ok()?;
    let canon = brigadier_frames::canonical(root.join(rel)).ok()?;
    canon.starts_with(&canon_root).then_some(canon)
}

/// Reads `<root>/state.json` when present.
pub fn load_state(root: &Path) -> Option<State> {
    fs::read(root.join("state.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
}

/// Loads one installed mod by id.
pub fn load(data: &Path, id: &str) -> Option<Mod> {
    if !valid_builtin_id(id) {
        return None;
    }
    let root = mod_dir(data, id);
    let bytes = fs::read(root.join("mod.json")).ok()?;
    let manifest: Manifest = serde_json::from_slice(&bytes).ok()?;
    if manifest.id != id {
        return None;
    }
    if manifest.tier != "first_party" && !valid_id(&manifest.id) {
        return None;
    }
    let state = fs::read(root.join("state.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    Some(Mod {
        manifest,
        state,
        root,
    })
}

/// Every valid mod installed under `<data>/mods/`, sorted by id.
pub fn installed(data: &Path) -> Vec<Mod> {
    let mut out = vec![];
    for entry in fs::read_dir(dir(data)).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        if let Some(m) = load(data, &name) {
            out.push(m);
        }
    }
    out.sort_by(|a, b| a.manifest.id.cmp(&b.manifest.id));
    out
}

pub fn enabled_for(data: &Path, project: Option<&str>) -> Vec<Mod> {
    installed(data)
        .into_iter()
        .filter(|m| m.on_for(project))
        .collect()
}

pub fn by_verb(data: &Path, verb: &str, project: Option<&str>) -> Option<Mod> {
    enabled_for(data, project)
        .into_iter()
        .find(|m| m.verb() == Some(verb))
}

pub fn skill_dirs(data: &Path, project: Option<&str>) -> Vec<(String, PathBuf)> {
    enabled_for(data, project)
        .into_iter()
        .flat_map(|m| m.skill_dirs())
        .collect()
}

pub fn mcp_servers(data: &Path, project: Option<&str>) -> Vec<Value> {
    enabled_for(data, project)
        .into_iter()
        .filter_map(|m| m.mcp_server())
        .collect()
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
