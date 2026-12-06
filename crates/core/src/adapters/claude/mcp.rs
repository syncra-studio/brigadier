//! The user's own MCP servers in Claude Code's config, for the relay [D100], and the library at
//! launch [D2043].

use crate::adapters::{cli_home, files, home_path};
use crate::{Spec, library};
use serde_json::{Map, Value, json};

use std::io;
use std::path::{Path, PathBuf};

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

pub(super) fn profile(spec: &Spec, folder: Option<&Path>) -> Vec<Value> {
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
pub fn api_key(spec: &Spec) -> bool {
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

/// Whether Claude Code has plugin `key` installed, at home or for a project [D608].
pub fn has_plugin(key: &str) -> bool {
    let installed = read(&home_path(".claude/plugins/installed_plugins.json"));
    installed["plugins"][key]
        .as_array()
        .is_some_and(|a| !a.is_empty())
}

/// Turns plugin `key` on, as `enabledPlugins` [D608]: in the user's settings for every project,
/// or in each folder's own local settings. A file that isn't JSON is left as it is.
pub fn plugin_on(key: &str, folders: Option<&[PathBuf]>) -> io::Result<()> {
    let files: Vec<PathBuf> = match folders {
        None => vec![home_path(".claude/settings.json")],
        Some(f) => (f.iter())
            .map(|f| f.join(".claude/settings.local.json"))
            .collect(),
    };
    for f in files {
        let text = std::fs::read(&f).unwrap_or_default();
        let bad = || io::Error::other(format!("{} isn't JSON Brigadier can change.", f.display()));
        let mut v: Value = match text.iter().all(u8::is_ascii_whitespace) {
            true => json!({}),
            false => serde_json::from_slice(&text).map_err(|_| bad())?,
        };
        let on = v.get("enabledPlugins").unwrap_or(&Value::Null);
        if !v.is_object() || !(on.is_object() || on.is_null()) {
            return Err(bad());
        }
        v["enabledPlugins"][key] = true.into();
        std::fs::create_dir_all(f.parent().unwrap_or(Path::new(".")))?;
        // Through a link to the file the link points at, so a dotfiles link stays one.
        let to = brigadier_frames::canonical(&f).unwrap_or(f);
        crate::write_atomic(&to, format!("{v:#}\n").as_bytes())?;
    }
    Ok(())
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

/// Every launch is naked and gets the library's skills alone of the user's [D58, D62]: no MCP
/// server at all, as each is reached only through `brigadier mcp` [D209].
pub fn launch(spec: &Spec, argv: &mut Vec<String>, env: &mut Vec<(String, String)>) {
    let cwd = Path::new(&spec.cwd);
    // A connector call's child keeps the account's claude.ai connectors, that one alone [D60].
    if let Some(name) = spec.opts.get("connector") {
        return super::connector::launch(spec, cwd, name, argv, env);
    }
    library(spec, cwd, argv);
    super::control::naked(argv);
    // A skill run's skill, in a folder Claude reads skills from [D60].
    let run = spec.dir.join("skill-run");
    if library::run_skill(spec, &run.join(".claude/skills")).is_some() {
        argv.extend(["--add-dir".into(), run.display().to_string()]);
    }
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
        // Its commands and skills are back [D60]: those the library holds off stay off.
        // Beside the computer-use skill held off at every launch [D28].
        for (name, off) in skills_held(spec, cwd) {
            settings["skillOverrides"][name] = off;
        }
        argv[at + 1] = settings.to_string();
    }
}

/// Its own skills the library holds off here: `skillOverrides` (code.claude.com/docs/en/skills),
/// which a plugin's skill doesn't take.
fn skills_held(spec: &Spec, cwd: &Path) -> Map<String, Value> {
    let hidden = library::hidden(&crate::data_of(spec), library::scope(spec));
    (super::commands::fixed(Some(cwd), Some(spec)).iter())
        .filter(|k| hidden.has(k))
        .filter_map(|k| Some((k["name"].as_str()?.to_string(), "off".into())))
        .collect()
}

/// The library's skills' folder at launch.
fn library(spec: &Spec, cwd: &Path, argv: &mut Vec<String>) {
    // Its own skill of a library skill's name wins, and no flag turns only that one off: the
    // library's isn't linked [D415]. A naked one loads only the project's own.
    let project = cwd.join(".claude");
    let own: Vec<String> = (super::commands::fixed(Some(cwd), Some(spec)).into_iter())
        .filter(|k| k["kind"] == "skill")
        .filter(|k| {
            k["path"]
                .as_str()
                .is_some_and(|p| Path::new(p).starts_with(&project))
        })
        .filter_map(|k| k["name"].as_str().map(String::from))
        .collect();
    if let Some(kit) = library::kit(spec, &own, false) {
        argv.extend(["--add-dir".into(), kit.dir.display().to_string()]);
    }
}
