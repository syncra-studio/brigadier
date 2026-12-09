//! The user's own Codex plugins in Brigadier's threads [D41, D44, D56]: each loads whole as Codex
//! loads it (its skills, hooks and apps' commands), under the one switch for the user's hooks and
//! plugins [D43]. Its MCP servers stay off, the library being their only source [D209]; those that
//! compete with Brigadier stay off whole: computer use and the browser ones [D943, D56]. A plugin
//! named here that isn't installed is skipped by Codex (core-plugins loader.rs:856, 0.175).

use crate::Spec;
use serde_json::Value;
use std::fs;
use std::path::Path;

/// Codex's bundled plugins that compete with Brigadier: off whether or not they're installed
/// (codex-rs plugin/src/bundled_hooks.rs, 0.175).
const BUNDLED: &[&str] = &[
    "browser",
    "chrome",
    "chrome-dev",
    "chrome-internal",
    "computer-use",
    "unified-computer-use",
];

/// A plugin name that competes with Brigadier, from any marketplace.
fn competes(name: &str) -> bool {
    ["computer-use", "chrome", "browser"]
        .iter()
        .any(|c| name.contains(c))
}

pub(super) fn add(spec: &Spec, config: &mut Value) {
    config["features.plugins"] = crate::adapters::user_hooks().into();
    let off = |config: &mut Value, id: &str| config[format!("plugins.{id}.enabled")] = false.into();
    for name in BUNDLED {
        off(config, &format!("{name}@openai-bundled"));
    }
    let cache = super::super::cli_home(spec, ".codex", "plugins/cache");
    for market in dirs(&cache) {
        for plugin in dirs(&market) {
            let name = plugin.file_name().unwrap_or_default().to_string_lossy();
            let market = market.file_name().unwrap_or_default().to_string_lossy();
            let id = format!("{name}@{market}");
            if competes(&name) {
                off(config, &id);
                continue;
            }
            for server in dirs(&plugin).iter().flat_map(|v| servers(v)) {
                config[format!("plugins.{id}.mcp_servers.{server}.enabled")] = false.into();
            }
        }
    }
}

/// The folders in `dir`, hidden ones left out.
fn dirs(dir: &Path) -> Vec<std::path::PathBuf> {
    (fs::read_dir(dir).into_iter().flatten().flatten())
        .filter(|e| e.path().is_dir() && !e.file_name().to_string_lossy().starts_with('.'))
        .map(|e| e.path())
        .collect()
}

/// The MCP servers a plugin's version folder declares: its manifest's `mcpServers` (inline, or a
/// file), and its `.mcp.json` (core-plugins manifest.rs:440, loader.rs:1118).
fn servers(root: &Path) -> Vec<String> {
    let read = |p: &Path| -> Value {
        serde_json::from_slice(&fs::read(p).unwrap_or_default()).unwrap_or_default()
    };
    let manifest = read(&root.join(".codex-plugin/plugin.json"));
    let mut files = vec![read(&root.join(".mcp.json"))];
    match &manifest["mcpServers"] {
        Value::String(p) => files.push(read(&root.join(p))),
        inline => files.push(serde_json::json!({ "mcpServers": inline })),
    }
    let names = |v: &Value| -> Vec<String> {
        let map = v.get("mcpServers").unwrap_or(v);
        map.as_object()
            .map_or(vec![], |m| m.keys().cloned().collect())
    };
    files.iter().flat_map(names).collect()
}
