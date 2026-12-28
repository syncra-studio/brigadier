//! Antigravity's MCP servers: the ones its files name, and those it's given to reach itself.

use super::super::cli_home;
use crate::Run;
use brigadier_frames::system::s;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// The servers agy is given to reach itself, by name, as its `mcp_config.json` holds them: those
/// `brigadier mcp` can't reach for it. They're the user's own with legacy SSE or a `${VAR}`, and
/// those only each agent signs in to, the user's own copy where there is one, as its sign-in is
/// saved by that name [wave4 D2045]. The rest go through `brigadier mcp` [D209].
pub(super) fn direct(spec: &Run) -> serde_json::Map<String, Value> {
    use crate::{adapters::guard::browser::competes, library};
    let mut all = serde_json::Map::new();
    if ["no_tools", "sealed"]
        .iter()
        .any(|o| spec.opts.contains_key(*o))
    {
        return all;
    }
    let (data, scope) = (crate::data_of(spec), library::scope(spec));
    let on = library::on_for(&data, scope);
    let on = || on.iter().filter(|i| i["kind"] == "server");
    let own = mcp_servers(spec, Some(Path::new(&spec.cwd)));
    // The folder's own file names programs, and a branch can change it: one of its servers is given
    // only as the trusted project's own folder has it, or the user does, and once it's switched on.
    let project = (scope.and_then(|p| crate::projects::get(&data, p).ok()))
        .filter(|p| p.trusted == Some(true));
    let known = mcp_servers(spec, project.as_ref().map(|p| Path::new(&p.folder)));
    let file = Path::new(&spec.cwd).join(".agents/mcp_config.json");
    let unknown = own.iter().filter(|o| {
        let known = known.iter().any(|k| {
            let mut k = k.clone();
            k["source"] = o["source"].clone();
            k == **o
        });
        Path::new(s(o, &["source"])) == file && !(known && on().any(|i| library::same(o, i)))
    });
    // By name, as agy reads that file too: another's of the name would let its own through.
    let mut off = library::own_off(&data, scope, &own);
    off.extend(unknown.map(|o| s(o, &["name"]).to_string()));
    let signs: Vec<&Value> = on()
        .filter(|i| i["sign_in"] == "cli" && i["url"].is_string())
        .collect();
    for o in &own {
        let name = s(o, &["name"]);
        let ours = o["type"] == "sse"
            || o.to_string().contains("${")
            || signs.iter().any(|i| library::same(o, i));
        if !ours || off.iter().any(|n| n == name) || competes(o).is_some() {
            continue;
        }
        let mut def = o.clone();
        if let Some(def) = def.as_object_mut() {
            def.remove("name");
            def.remove("source");
            if def.contains_key("serverUrl") {
                def.remove("url");
            }
        }
        all.entry(name).or_insert(def);
    }
    for i in signs {
        if !own.iter().any(|o| library::same(o, i)) && competes(i).is_none() {
            let name = library::named(s(i, &["name"]));
            all.insert(name, json!({"serverUrl": i["url"]}));
        }
    }
    all
}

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
