//! The configured MCP servers and plugin manifests in a Codex profile.

use super::config;
use crate::adapters::{Rule, Say, codex::plugins};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// Its MCP servers in the folder's `.codex/config.toml` and its home's, read only, each as the
/// relay takes it [D100], and those of the plugins on in them, each with the file or plugin it
/// comes from [D565].
pub(super) fn read(data: &Path, home: &Path, folder: Option<&Path>) -> Vec<Value> {
    let mut all = vec![];
    for (doc, file) in docs(data, home, folder) {
        let servers = doc.get("mcp_servers").and_then(|t| t.as_table_like());
        for (name, item) in servers.into_iter().flat_map(|t| t.iter()) {
            let mut d = json_of(item);
            d["name"] = name.into();
            by_name(&mut d);
            d["source"] = file.display().to_string().into();
            all.push(d);
        }
    }
    let docs = docs(data, home, folder);
    for (key, root, manifest) in on(data, home, folder) {
        let var = Some("${CLAUDE_PLUGIN_ROOT}");
        for mut s in crate::adapters::files::plugin_servers(&root, manifest, &key, var) {
            // The user's rules for its tools are beside the plugin's `enabled`.
            let name = s["name"].as_str().and_then(|n| n.rsplit(':').next());
            let name = name.unwrap_or("").to_string();
            for (doc, _) in &docs {
                let item = (doc.get("plugins").and_then(|t| t.get(&key)))
                    .and_then(|t| t.get("mcp_servers")?.get(&name));
                let own = item.map(json_of).unwrap_or_default();
                for k in TOOL_RULES.iter().filter(|k| !own[**k].is_null()) {
                    if s[*k].is_null() {
                        s[*k] = own[*k].clone();
                    }
                }
            }
            all.push(s);
        }
    }
    all
}

/// The keys of a server's entry that rule its tools (config/src/mcp_types.rs).
const TOOL_RULES: [&str; 4] = [
    "enabled_tools",
    "disabled_tools",
    "default_tools_approval_mode",
    "tools",
];

/// The user's rule for a server's tool, as Codex judges one, the folder's entry over its home's: a
/// tool left out or turned off is denied, and its approval mode asks but under Full access.
/// (core/src/mcp_tool_call.rs)
pub(in crate::adapters::codex) fn tool_rule(
    spec: &crate::Run,
    servers: &[Value],
    tool: &str,
) -> Option<Rule> {
    let rule = |say, s: &Value, key: &str| {
        let name = s["name"].as_str().unwrap_or("");
        let plugin = s["source"].as_str().and_then(|p| p.strip_prefix("plugin "));
        let text = match plugin.zip(name.rsplit(':').next()) {
            Some((plugin, name)) => format!("plugins.{plugin}.mcp_servers.{name}.{key}"),
            None => format!("mcp_servers.{name}.{key}"),
        };
        Some(Rule { say, text })
    };
    let set = |k: &str| servers.iter().find(|s| !s[k].is_null());
    let [on, off, mode, _] = TOOL_RULES;
    for (key, left) in [(on, false), (off, true)] {
        if let Some(s) = set(key)
            && let Some(list) = s[key].as_array()
            && list.iter().any(|t| t == tool) == left
        {
            return rule(Say::Deny, s, key);
        }
    }
    let own = |s: &&Value| s["tools"][tool]["approval_mode"].is_string();
    let (s, key, mode) = match servers.iter().find(own) {
        Some(s) => {
            let mode = &s["tools"][tool]["approval_mode"];
            (s, format!("tools.{tool}.approval_mode"), mode)
        }
        None => set(mode).map(|s| (s, mode.to_string(), &s[mode]))?,
    };
    match mode.as_str()? {
        "approve" => rule(Say::Allow, s, &key),
        // shortcut: `writes` asks for a tool that says it only reads too; read its list to tell.
        "prompt" | "writes" if spec.level.as_deref() != Some("full") => rule(Say::Ask, s, &key),
        _ => None,
    }
}

/// Its headers and environment, those it names a variable for as `${NAME}`, which `brigadier mcp`
/// fills in: one that isn't set is left out, but a token it needs is missed [D209].
fn by_name(d: &mut Value) {
    let token = d["bearer_token_env_var"].as_str();
    let token = token.map(|n| json!({"Authorization": format!("Bearer ${{{n}}}")}));
    let named =
        |(k, n): (&String, &Value)| Some((k.clone(), format!("${{{}:-}}", n.as_str()?).into()));
    let mut headers = d["http_headers"].as_object().cloned().unwrap_or_default();
    headers.extend(
        token
            .iter()
            .filter_map(Value::as_object)
            .flatten()
            .map(|(k, v)| (k.clone(), v.clone())),
    );
    headers.extend((d["env_http_headers"].as_object().into_iter().flatten()).filter_map(named));
    let mut env: serde_json::Map<String, Value> = (d["env_vars"].as_array().into_iter().flatten())
        // Either a name, or a table with one.
        .filter_map(|v| v.as_str().or(v["name"].as_str()))
        .map(|n| (n.to_string(), format!("${{{n}:-}}").into()))
        .collect();
    env.extend(d["env"].as_object().cloned().unwrap_or_default());
    (d["headers"], d["env"]) = (headers.into(), env.into());
}

/// The folder's config and its home's, each with its file, those that read.
fn docs(data: &Path, home: &Path, folder: Option<&Path>) -> Vec<(toml_edit::DocumentMut, PathBuf)> {
    let locals = folder.map(|folder| folder.join(".codex/config.toml"));
    (locals.into_iter().chain([home.join("config.toml")]))
        .filter_map(|file| Some((config(data, &file)?, file)))
        .collect()
}

/// Its plugins on, `[plugins."<plugin>@<marketplace>"] enabled = …`, the folder's word first, each
/// with its cached copy's folder and manifest, less those its launches turn off [D943].
fn on(data: &Path, home: &Path, folder: Option<&Path>) -> Vec<(String, PathBuf, &'static str)> {
    let mut on = std::collections::BTreeMap::new();
    for (doc, _) in docs(data, home, folder) {
        let plugins = doc.get("plugins").and_then(|t| t.as_table_like());
        for (key, item) in plugins.into_iter().flat_map(|t| t.iter()) {
            if let Some(enabled) = item.get("enabled").and_then(|e| e.as_bool()) {
                on.entry(key.to_string()).or_insert(enabled);
            }
        }
    }
    let mut all = vec![];
    for (key, _) in on.into_iter().filter(|(_, on)| *on) {
        let (plugin, market) = key.split_once('@').unwrap_or((&key, ""));
        if plugins::competes(plugin) {
            continue;
        }
        // shortcut: the last version folder by name; upgrade if Codex records the one in use.
        let dir = home.join("plugins/cache").join(market).join(plugin);
        let versions = (std::fs::read_dir(dir).into_iter().flatten()).flatten();
        let manifest = |p: &Path| (plugins::MANIFESTS.into_iter()).find(|m| p.join(m).is_file());
        let last = versions
            .filter_map(|e| Some((e.path(), manifest(&e.path())?)))
            .max();
        if let Some((root, manifest)) = last {
            all.push((key, root, manifest));
        }
    }
    all
}

/// Its plugins on at `spec`'s home.
pub(in crate::adapters::codex) fn plugins(
    spec: &crate::Run,
) -> Vec<(String, PathBuf, &'static str)> {
    let home = crate::adapters::cli_home(spec, ".codex", "");
    let mut all = on(&crate::data_of(spec), &home, None);
    // The Codex app's own tools, nothing the user added.
    all.retain(|(id, ..)| crate::library::plugin_name(id) != "codex-app-tools");
    all
}

/// The start hooks the user answered for of its plugins `lent` names, by the key Codex has them
/// under: `<plugin id>:<its file>:session_start:<n>:<n>` (codex-rs `hook_key`).
pub(super) fn lent_hooks(spec: &crate::Run, lent: &[String]) -> Vec<String> {
    let home = crate::adapters::cli_home(spec, ".codex", "");
    let doc = config(&crate::data_of(spec), &home.join("config.toml"));
    let state = (doc.as_ref()).and_then(|d| d.get("hooks")?.get("state")?.as_table_like());
    let ids: Vec<String> = (plugins(spec).into_iter())
        .filter(|(id, root, _)| lent.contains(&crate::library::plugin_key(id, root)))
        .map(|(id, ..)| format!("{id}:"))
        .collect();
    (state.into_iter().flat_map(|t| t.iter()))
        .map(|(key, _)| key)
        .filter(|k| k.contains(":session_start:") && ids.iter().any(|id| k.starts_with(id)))
        .map(String::from)
        .collect()
}

/// Whether the skill in this file is one it ships or its admin's.
pub(in crate::adapters::codex) fn bundled(path: &Value) -> bool {
    let path = Path::new(path.as_str().unwrap_or(""));
    path.starts_with("/etc/codex") || path.ancestors().any(|a| a.ends_with("skills/.system"))
}

/// Its skills; those it ships (`skills/.system`) are its own, on in its chats, never the library's [D191].
pub(in crate::adapters::codex) fn skills(
    cwd: Option<&Path>,
    run: Option<&crate::Run>,
) -> Vec<Value> {
    let mut skills = crate::adapters::files::skills_in(skill_roots(cwd, run));
    for k in &mut skills {
        k["bundled"] = bundled(&k["path"]).into();
    }
    skills
}

/// Where it finds skills: the repo's, its home's and the user's `.agents` folders (ext/skills
/// host_roots.rs), then each plugin's on as `<plugin>:<skill>` [D60].
fn skill_roots(cwd: Option<&Path>, run: Option<&crate::Run>) -> Vec<(PathBuf, String)> {
    use crate::adapters::{cli_home, own_home};
    use brigadier_frames::system::home_path;
    let home = run.map_or_else(|| own_home(".codex"), |s| cli_home(s, ".codex", ""));
    let data = run.map_or_else(crate::data_dir, |s| crate::data_of(s));
    let own = (cwd.into_iter().flat_map(crate::adapters::files::up_to_repo))
        .map(|c| c.join(".agents/skills"))
        // Its bundled skills (imagegen, openai-docs, …) are in `skills/.system`, listed before any chat.
        .chain([
            home.join("skills"),
            home.join("skills/.system"),
            home_path(".agents/skills"),
        ])
        .map(|r| (r, String::new()));
    let plugins = (on(&data, &home, cwd).into_iter()).map(|(key, root, _)| {
        (
            root.join("skills"),
            format!("{}:", crate::library::plugin_name(&key)),
        )
    });
    own.chain(plugins).collect()
}

/// A TOML item as JSON: tables, arrays, strings, numbers and booleans.
fn json_of(item: &toml_edit::Item) -> Value {
    if let Some(t) = item.as_table_like() {
        let map: serde_json::Map<String, Value> =
            t.iter().map(|(k, v)| (k.to_string(), json_of(v))).collect();
        return map.into();
    }
    match item.as_value() {
        Some(toml_edit::Value::String(s)) => s.value().clone().into(),
        Some(toml_edit::Value::Boolean(b)) => (*b.value()).into(),
        Some(toml_edit::Value::Integer(i)) => (*i.value()).into(),
        Some(toml_edit::Value::Array(a)) => (a.iter())
            .map(|v| json_of(&toml_edit::Item::Value(v.clone())))
            .collect::<Vec<_>>()
            .into(),
        _ => Value::Null,
    }
}

/// Every launch's naked overrides, a lead's too [D58]: its apps off [D89, D28] unless the user
/// lets agents use their accounts' connectors, and each of `own` [D209]; its plugins'
/// (`plugins.rs`) go by plugin. Its own list of skills goes too: `library::listed` names them all.
pub(super) fn naked(config: &mut Value, own: &[Value], data: &Path) {
    config["features.apps"] = crate::adapters::account_connectors(data).into();
    config["skills.include_instructions"] = false.into();
    for server in own
        .iter()
        .filter(|s| !s["name"].as_str().is_some_and(|n| n.starts_with("plugin:")))
    {
        config[format!(
            "mcp_servers.{}.enabled",
            server["name"].as_str().unwrap_or("")
        )] = false.into();
    }
}
