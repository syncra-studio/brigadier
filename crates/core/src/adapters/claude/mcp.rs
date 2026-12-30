//! The user's own MCP servers in Claude Code's config, for the relay [D100], and the library at
//! launch [D2043].

use crate::adapters::{cli_home, files};
use crate::{Run, Spec, library};
use brigadier_frames::system::home_path;
use serde_json::{Map, Value};

use std::path::Path;

/// The user's MCP servers in its global config, user scope, this folder's local scope, its
/// `.mcp.json` and its plugins', read only, the local first (code.claude.com/docs/en/mcp) [D100];
/// each with its `source`, the file or plugin it comes from [D565].
// shortcut: `${VAR}` in values isn't expanded; upgrade when a relay call needs one.
pub fn mcp_servers(folder: &Path) -> Vec<Value> {
    read_servers(
        Some(folder),
        &home_path(".claude.json"),
        &home_path(".claude"),
    )
}

pub(super) fn profile(spec: &Run, folder: Option<&Path>) -> Vec<Value> {
    let home = cli_home(spec, ".claude", "");
    let config = match spec.account.is_some() {
        true => home.join(".claude.json"),
        false => home_path(".claude.json"),
    };
    read_servers(folder, &config, &home)
}

fn read_servers(folder: Option<&Path>, config: &Path, home: &Path) -> Vec<Value> {
    let v = read(config);
    let (project, mcp) = folder.map_or_else(
        || (Value::Null, String::new()),
        |folder| {
            let path = folder.join(".mcp.json");
            (read(&path), path.display().to_string())
        },
    );
    let local = folder.map_or(&Value::Null, |folder| {
        &v["projects"][folder.display().to_string()]["mcpServers"]
    });
    let config = config.display().to_string();
    let all = [
        (local, &config),
        (&project["mcpServers"], &mcp),
        (&v["mcpServers"], &config),
    ];
    let mut found: Vec<Value> = (all.into_iter())
        .flat_map(|(m, from)| (m.as_object().into_iter().flatten()).map(move |s| (s, from)))
        .map(|((name, d), from)| {
            let mut d = d.clone();
            (d["name"], d["source"]) = (name.as_str().into(), from.as_str().into());
            d
        })
        .collect();
    found.extend(read_plugins(folder, home));
    found
}

fn read(path: &Path) -> Value {
    serde_json::from_slice(&std::fs::read(path).unwrap_or_default()).unwrap_or_default()
}

/// Whether it bills an API key: the computer's login last checked as one, by the catalogue or
/// Accounts (an added account is a Claude account), the user's key helper (carried at launch), or
/// the project's helper or `env` key. A doubt leaves it untagged, slower but never refused.
pub fn api_key(spec: &Run) -> bool {
    let cwd = Path::new(&spec.cwd);
    let data = crate::data_of(spec);
    let checked = crate::checked::kept_on(&data, "claude", Some(""), cwd).unwrap_or_default();
    let kept = &read(&data.join("usage.json"))["claude/"]["check"];
    if spec.account.is_none() && (checked["how"] == "API key" || kept["how"] == "API key") {
        return true;
    }
    // Its local file is at the main checkout's root, the starting folder's still read too
    // (code.claude.com/docs/en/settings).
    let root = crate::projects::root(cwd).map(|r| r.join(".claude/settings.local.json"));
    let project = cwd.join(".claude");
    let files = [
        project.join("settings.json"),
        project.join("settings.local.json"),
    ];
    let set = |v: &Value| v.as_str().is_some_and(|v| !v.is_empty());
    let keyed = |s: Value| set(&s["apiKeyHelper"]) || set(&s["env"]["ANTHROPIC_API_KEY"]);
    set(&read(&cli_home(spec, ".claude", "settings.json"))["apiKeyHelper"])
        || files.into_iter().chain(root).any(|f| keyed(read(&f)))
}

/// The servers of each plugin on in this folder, the last of the user's, the project's and its
/// local `enabledPlugins` winning, named as Claude names them, `plugin:<plugin>:<server>`
/// (code.claude.com/docs/en/plugins-reference) [D565].
fn read_plugins(folder: Option<&Path>, home: &Path) -> Vec<Value> {
    let local = folder.into_iter().flat_map(|folder| {
        [
            folder.join(".claude/settings.json"),
            folder.join(".claude/settings.local.json"),
        ]
    });
    let settings = std::iter::once(home.join("settings.json")).chain(local);
    let mut on = Map::new();
    for f in settings.map(|f| read(&f)) {
        on.extend(f["enabledPlugins"].as_object().cloned().unwrap_or_default());
    }
    let installed = read(&home.join("plugins/installed_plugins.json"));
    let mut all = vec![];
    for (key, _) in on.iter().filter(|(_, v)| **v == true) {
        let installs = installed["plugins"][key].as_array().cloned();
        let installs = installs.unwrap_or_default();
        let here =
            (installs.iter()).find(|i| i["projectPath"].as_str() == folder.and_then(Path::to_str));
        if let Some(root) = here
            .or(installs.first())
            .and_then(|i| i["installPath"].as_str())
        {
            let (manifest, var) = (".claude-plugin/plugin.json", Some("${CLAUDE_PLUGIN_ROOT}"));
            all.extend(files::plugin_servers(Path::new(root), manifest, key, var));
        }
    }
    all
}

/// Every launch is naked [D58, D62]: no MCP server of the user's, as each is reached only through
/// `brigadier mcp` [D209], and no skill of theirs but a plugin's, as `brigadier skill` reads them.
pub fn launch(spec: &Run, argv: &mut Vec<String>, env: &mut Vec<(String, String)>) {
    let cwd = Path::new(&spec.cwd);
    // A connector call's child keeps the account's claude.ai connectors, that one alone [D60].
    if let Some(name) = spec.opts.get("connector") {
        return super::connector::launch(spec, cwd, name, argv, env);
    }
    let fixed = super::commands::fixed(Some(cwd), Some(spec));
    super::control::naked(argv);
    // Claude's list of skills is held to the size of `library::listed`'s: past the first number it
    // leaves out what a skill is for, never its name (code.claude.com/docs/en/skills).
    let most = library::SKILLS + library::NAMES;
    env.push(("SLASH_COMMAND_TOOL_CHAR_BUDGET".into(), most.to_string()));
    let width = library::width(library::SKILLS, plugin_skills(spec).len());
    // How it signs in stays, though the user's settings don't: their helper commands, never a value.
    let user = read(&cli_home(spec, ".claude", "settings.json"));
    let at = argv.iter().rposition(|a| a == "--settings");
    if let Some(at) = at {
        let mut settings: Value = serde_json::from_str(&argv[at + 1]).unwrap_or_default();
        for k in [
            "apiKeyHelper",
            "awsAuthRefresh",
            "awsCredentialExport",
            "gcpAuthRefresh",
        ] {
            if user[k].is_string() {
                settings[k] = user[k].clone();
            }
        }
        // Beside the computer-use skill held off at every launch [D28].
        for (name, off) in skills_held(spec, &fixed) {
            settings["skillOverrides"][name] = off;
        }
        settings["skillListingMaxDescChars"] = width.into();
        argv[at + 1] = settings.to_string();
    }
}

/// `skillOverrides` (code.claude.com/docs/en/skills), which a plugin's skill doesn't take: its
/// built-in skills by name alone; its project's own for the user's `/` alone, as `library::listed`
/// names them, or off where the library holds them off.
fn skills_held(spec: &Spec, fixed: &[Value]) -> Map<String, Value> {
    let hidden = library::hidden(&crate::data_of(spec), library::scope(spec));
    let built_in = super::commands::built_in_skills().into_iter();
    let mut all: Map<String, Value> = built_in.map(|n| (n, "name-only".into())).collect();
    for k in fixed {
        let name = k["name"].as_str().unwrap_or_default();
        let off = hidden.has(k);
        if name.contains(':') || (!off && k["kind"] != "skill") {
            continue;
        }
        let text = std::fs::read_to_string(k["path"].as_str().unwrap_or_default());
        let text = text.unwrap_or_default();
        let how = if off { "off" } else { "user-invocable-only" };
        // By its own name too, as either starts it.
        for name in [Some(name), library::called(&text)].into_iter().flatten() {
            all.insert(name.into(), how.into());
        }
    }
    all
}

/// Its plugins' skills, which it lists itself: a plugin loads whole, for its hooks (`hooks::add`).
pub fn plugin_skills(spec: &Run) -> Vec<Value> {
    let mut all = super::commands::fixed(None, Some(spec));
    let hidden = library::hidden(&crate::data_of(spec), library::scope(spec));
    all.retain(|k| k["name"].as_str().is_some_and(|n| n.contains(':')) && !hidden.has(k));
    all
}

/// The rules that let it read a skill's other files unasked: `//` starts a full path, its drive
/// as `/c` on Windows (code.claude.com/docs/en/permissions).
pub fn skill_reads(spec: &Spec) -> impl Iterator<Item = String> {
    library::skill_folders(spec).into_iter().map(|f| {
        let path = f.replace('\\', "/").replacen(":/", "/", 1);
        format!("Read(//{}/**)", path.trim_start_matches('/'))
    })
}
