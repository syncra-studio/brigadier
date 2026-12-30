//! Antigravity's MCP servers: the ones its files name, reached through `brigadier mcp` [D209].

use super::super::cli_home;
use crate::Run;
use brigadier_frames::system::s;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// The user's plugins on, each a folder in `~/.gemini/config/plugins`.
pub(super) fn plugins(spec: &Run) -> Vec<(String, PathBuf, &'static str)> {
    let read = |p: PathBuf| super::worker::json_file(&p).unwrap_or_default();
    let config = cli_home(spec, ".gemini", "config");
    let set = read(config.join("config.json"));
    let mut all: Vec<_> = (std::fs::read_dir(config.join("plugins")).into_iter())
        .flatten()
        .flatten()
        .map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            (name, e.path(), "plugin.json")
        })
        .filter(|(_, at, _)| at.is_dir())
        // The user's own switch wins over what the plugin says of itself.
        .filter(|(name, at, _)| {
            (set["plugins"][name]["enabled"].as_bool())
                .unwrap_or_else(|| read(at.join("plugin.json"))["disabled"] != true)
        })
        .collect();
    all.sort();
    all
}

/// The MCP servers of `<folder>/.agents/mcp_config.json`, the user's
/// `~/.gemini/config/mcp_config.json` and each of their plugins that's on.
pub fn mcp_servers(spec: &Run, folder: Option<&Path>) -> Vec<Value> {
    let read = |p: PathBuf| super::worker::json_file(&p).unwrap_or_default();
    let config = cli_home(spec, ".gemini", "config");
    let plugins = plugins(spec);
    let own = folder.map(|dir| (dir.join(".agents"), false));
    let all = (own.into_iter())
        .chain([(config, false)])
        .chain(plugins.into_iter().map(|(_, p, _)| (p, true)));
    let mut found = vec![];
    for (dir, plugin) in all {
        let path = dir.join("mcp_config.json");
        let src = path.display().to_string();
        for (name, def) in read(path)["mcpServers"].as_object().into_iter().flatten() {
            if !def.is_object() || def["disabled"] == true {
                continue;
            }
            let mut d = def.clone();
            d["name"] = name.as_str().into();
            d["source"] = src.as_str().into();
            // agy's older key for the same.
            if d["url"].is_null() && d["serverUrl"].is_string() {
                d["url"] = d["serverUrl"].clone();
            }
            if plugin && d["command"].is_string() {
                as_plugin(&mut d, &dir, &plugin_data(spec, &dir));
            }
            found.push(d);
        }
    }
    found
}

/// A plugin's server as agy starts it: told its folder and its `data` one, by variable and by name,
/// and a relative `cwd` read from the first.
fn as_plugin(server: &mut Value, dir: &Path, data: &Path) {
    let [root, data] = [dir, data].map(|p| p.display().to_string());
    let fill = |v: &mut Value| {
        if let Some(s) = v.as_str() {
            *v = (s.replace("${PLUGIN_ROOT}", &root))
                .replace("${PLUGIN_DATA}", &data)
                .into();
        }
    };
    (server["args"].as_array_mut().into_iter().flatten()).for_each(fill);
    fill(&mut server["command"]);
    fill(&mut server["cwd"]);
    let cwd = dir.join(server["cwd"].as_str().unwrap_or(""));
    server["cwd"] = cwd.display().to_string().into();
    if !server["env"].is_object() {
        server["env"] = json!({});
    }
    (server["env"].as_object_mut().into_iter().flatten()).for_each(|(_, v)| fill(v));
    server["env"]["PLUGIN_ROOT"] = root.as_str().into();
    server["env"]["PLUGIN_DATA"] = data.as_str().into();
}

/// Where agy keeps the data of the plugin in `dir`: in its own app folder, the one that has some
/// already, else the one it uses for this account, made as agy makes it.
fn plugin_data(spec: &Run, dir: &Path) -> PathBuf {
    let mut apps = ["antigravity-cli", "antigravity-acp"];
    if spec.account.is_some() {
        apps.reverse();
    }
    let at = apps.map(|app| {
        let kept = cli_home(spec, ".gemini", app).join("plugin_data");
        kept.join(dir.file_name().unwrap_or_default())
    });
    let data = at.iter().find(|p| p.is_dir()).unwrap_or(&at[0]).clone();
    let _ = std::fs::create_dir_all(&data);
    data
}

/// An MCP server's own tool, as `server/tool`: by ACP's `name`, else its title's
/// (`boot_sim(simulatorId: …)`).
pub(super) fn server_tool(tc: &Value) -> Option<String> {
    let server = tc["_meta"]["mcpServerName"].as_str()?;
    let title = s(tc, &["title"]).split('(').next().unwrap_or("");
    let tool = match tc["name"].as_str() {
        // agy's own call of any server's tool names it in its arguments.
        Some("call_mcp_tool") => s(&tc["rawInput"], &["ToolName"]),
        name => name.unwrap_or(title).trim(),
    };
    (!tool.is_empty()).then(|| format!("{server}/{tool}"))
}
