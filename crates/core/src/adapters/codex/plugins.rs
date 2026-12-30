//! The user's own Codex plugins in Brigadier's threads [D41, D44, D56]: each loads whole as Codex
//! loads it (its skills, hooks and apps' commands), under the one switch for the user's hooks and
//! plugins [D43]. Its MCP servers stay off, the library being their only source [D209]; those that
//! compete with Brigadier stay off whole: computer use, and the browser ones while agents browse in
//! Brigadier's (Settings › Browser), else as the user has them in Codex [D943, D56]. A plugin
//! named here that isn't installed is skipped by Codex (core-plugins loader.rs:856, 0.175).

use crate::Run;
use serde_json::Value;
use std::fs;
use std::path::Path;

/// Codex's own computer use, off on every turn, sealed or not: Brigadier's drives (`codex features
/// list`, 0.172). Its bundled plugins too, whether or not they're installed (codex-rs
/// plugin/src/bundled_hooks.rs, 0.175).
const COMPUTER: Own = (&["computer_use"], &["computer-use", "unified-computer-use"]);

/// Its own browsers, off while agents browse in Brigadier's.
const BROWSER: Own = (
    &["browser_use", "browser_use_external", "in_app_browser"],
    &["browser", "chrome", "chrome-dev", "chrome-internal"],
);

/// Some of Codex's own tools: their features, and their bundled plugins.
type Own = (&'static [&'static str], &'static [&'static str]);

/// The manifests it reads a plugin by (utils/plugins plugin_namespace.rs).
pub(super) const MANIFESTS: [&str; 4] = [
    ".codex-plugin/plugin.json",
    "plugin.json",
    ".claude-plugin/plugin.json",
    ".cursor-plugin/plugin.json",
];

/// A plugin name that competes with Brigadier, from any marketplace.
pub(super) fn competes(name: &str) -> bool {
    let browser = ["chrome", "browser"].iter().any(|c| name.contains(c));
    name.contains("computer-use") || browser && crate::adapters::guard::browser::ours()
}

pub(super) fn add(spec: &Run, config: &mut Value) {
    config["features.plugins"] = crate::adapters::user_hooks().into();
    let off = |config: &mut Value, id: &str| config[format!("plugins.{id}.enabled")] = false.into();
    let browser = crate::adapters::guard::browser::ours().then_some(BROWSER);
    for (features, plugins) in [COMPUTER].into_iter().chain(browser) {
        for f in features {
            config[format!("features.{f}")] = false.into();
        }
        for name in plugins {
            off(config, &format!("{name}@openai-bundled"));
        }
    }
    let hidden = crate::library::hidden(&crate::data_of(spec), crate::library::scope(spec));
    let cache = super::super::cli_home(spec, ".codex", "plugins/cache");
    for market in dirs(&cache) {
        for plugin in dirs(&market) {
            let name = plugin.file_name().unwrap_or_default().to_string_lossy();
            let market = market.file_name().unwrap_or_default().to_string_lossy();
            let id = format!("{name}@{market}");
            // One that competes, or the user holds off here.
            let root = dirs(&plugin).into_iter().max().unwrap_or_default();
            if competes(&name) || hidden.plugin(&id, &root) {
                off(config, &id);
                continue;
            }
            // One table under the plugin, so a server's name with a dot stays one key: Codex splits
            // an override's path on every dot (config overrides.rs, 0.175).
            let off: serde_json::Map<String, Value> =
                (dirs(&plugin).iter().flat_map(|v| servers(v)))
                    .map(|server| (server, serde_json::json!({"enabled": false})))
                    .collect();
            if !off.is_empty() {
                config[format!("plugins.{id}.mcp_servers")] = off.into();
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

/// The MCP servers a plugin's version folder may declare, any manifest Codex reads: each one's
/// `mcpServers` (inline, or a file), `.mcp.json`, and an Agent Plugin's `mcp.json` (core-plugins
/// manifest.rs:440, loader.rs:1118; utils/plugins plugin_namespace.rs). One named that Codex
/// doesn't load is turned off for nothing.
fn servers(root: &Path) -> Vec<String> {
    let read = |p: &Path| -> Value {
        serde_json::from_slice(&fs::read(p).unwrap_or_default()).unwrap_or_default()
    };
    let mut files = vec![read(&root.join(".mcp.json")), read(&root.join("mcp.json"))];
    for manifest in MANIFESTS {
        match &read(&root.join(manifest))["mcpServers"] {
            Value::String(p) => files.push(read(&root.join(p))),
            inline => files.push(serde_json::json!({ "mcpServers": inline })),
        }
    }
    let names = |v: &Value| -> Vec<String> {
        let map = v.get("mcpServers").unwrap_or(v);
        map.as_object()
            .map_or(vec![], |m| m.keys().cloned().collect())
    };
    files.iter().flat_map(names).collect()
}
