//! OpenCode's naked launch [D58, D59, D64]: its config folder is the session's own, so the user's
//! global config, AGENTS.md, commands, agents and skills stay out, with the project's and
//! `~/.claude`'s; the rule files come from `brigadier instructions` [D58]. The user's settings and
//! permission rules come back but what Brigadier holds, their plugins, with their options, and
//! commands behind Settings' hooks switch [D56, D61, D41], and its guard goes after every plugin
//! [D28].

use super::super::super::setup::{login, set_env};
use crate::{Run, Spec};
use brigadier_frames::system::home_path;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const PROVIDERS: &[&str] = &[
    "provider",
    "providers",
    "enabled_providers",
    "disabled_providers",
];

/// What stays Brigadier's of the user's settings: the model, the agent on it, rule files, tool
/// servers, skills and compaction. Permission rules go into the session's own (`own_rules`),
/// plugins and commands behind their switch.
const HELD: &[&str] = &[
    "model",
    "default_agent",
    "instructions",
    "mcp",
    "skills",
    "compaction",
    "permission",
    "permissions",
    "tools",
    "plugin",
    "plugins",
    "command",
    "commands",
];

/// Isolates OpenCode from the user's global, project, and Claude Code config folders.
fn isolate(dir: &Path, env: &mut Vec<(String, String)>) {
    let _ = std::fs::create_dir_all(dir);
    // The user's own file is read here (`saved_configs`); the other is a second name of a switch below.
    env.retain(|(k, _)| k != "OPENCODE_CONFIG" && k != "OPENCODE_CONFIG_PROJECT_DISABLE");
    set_env(env, "OPENCODE_CONFIG_DIR", &dir.display().to_string());
    for key in [
        "OPENCODE_DISABLE_CLAUDE_CODE",
        "OPENCODE_DISABLE_PROJECT_CONFIG",
    ] {
        set_env(env, key, "1");
    }
}

/// The user's `opencode.json` and `opencode.jsonc`, then the file their terminal names and the
/// config it holds itself, a later one over an earlier as in OpenCode, each with its folder, which
/// its `{file:./…}` is read against: the terminal's own is the project's, as this launch's is.
fn saved_configs() -> Vec<(Value, PathBuf)> {
    let user = super::super::config_home();
    let login = login();
    let mut vars = login.vars;
    vars.insert("PATH".into(), login.path);
    let named = vars.get("OPENCODE_CONFIG").map(PathBuf::from);
    let files = ["opencode.json", "opencode.jsonc"].map(|name| user.join(name));
    let inline = vars.get("OPENCODE_CONFIG_CONTENT").cloned();
    (files.into_iter().chain(named))
        .map(|file| {
            let dir = file.parent().unwrap_or(&user).to_path_buf();
            let base = dir.display().to_string().replace('\\', "/");
            // A `{file:./…}` there reads beside that file, not in the session's folder; forward
            // slashes, which need no escape in its JSON.
            let text = std::fs::read_to_string(&file).unwrap_or_default();
            let text = ["./", "../"].iter().fold(text, |t, r| {
                t.replace(&format!("{{file:{r}"), &format!("{{file:{base}/{r}"))
            });
            (text, dir)
        })
        .chain(inline.map(|text| (text, PathBuf::new())))
        .map(|(text, dir)| (parsed(&text, &vars), dir))
        .collect()
}

/// A config's text with the terminal's variables in its `{env:…}`, as its rules are judged here: in
/// one pass, nothing for one that isn't set, and escaped only where a value as it is breaks the
/// JSON, as OpenCode does (packages/core/src/config/variable.ts).
fn parsed(text: &str, vars: &BTreeMap<String, String>) -> Value {
    let var = |name: &str| {
        let same = |k: &str| k == name || (cfg!(windows) && k.eq_ignore_ascii_case(name));
        let found = vars.iter().find(|(k, _)| same(k));
        found.map_or("", |(_, v)| v.as_str())
    };
    let fill = |escape: bool| {
        let mut parts = text.split("{env:");
        let mut full = parts.next().unwrap_or_default().to_string();
        for part in parts {
            let Some((name, rest)) = part.split_once('}').filter(|(name, _)| !name.is_empty())
            else {
                full += "{env:";
                full += part;
                continue;
            };
            let quoted = json!(var(name)).to_string();
            full += if escape {
                &quoted[1..quoted.len() - 1]
            } else {
                var(name)
            };
            full += rest;
        }
        serde_json::from_str(&super::super::commands::jsonc(&full))
    };
    fill(false).or_else(|_| fill(true)).unwrap_or_default()
}

/// Copies `keys` from `saved` into `config`, merging objects in order and skipping nulls.
fn copy_keys(config: &mut Value, saved: &Value, keys: &[&str]) {
    for key in keys {
        // `get_mut`, as indexing would leave a null the user never set, which OpenCode refuses.
        let had = config.get_mut(*key).and_then(Value::as_object_mut);
        match (had, saved[*key].as_object()) {
            (Some(had), Some(more)) => had.extend(more.clone()),
            _ if !saved[*key].is_null() => config[*key] = saved[*key].clone(),
            _ => {}
        }
    }
}

/// Environment for a short-lived OpenCode probe or model catalogue: providers and default model
/// from the user's config, with no MCP servers, user plugins, project config or skills.
pub(super) fn probe_env(exe: &Path) -> Vec<(String, String)> {
    let mut env = super::super::super::base_env(&Run::own_login(&Spec::default()), exe, &[]);
    isolate(&crate::data_dir().join("agents/opencode-check"), &mut env);
    let mut config = json!({"plugins": ["-opencode.config.compatibility"]});
    let keep: Vec<&str> = PROVIDERS.iter().copied().chain(["model"]).collect();
    for (saved, _) in saved_configs() {
        copy_keys(&mut config, &saved, &keep);
    }
    set_env(&mut env, "OPENCODE_CONFIG_CONTENT", &config.to_string());
    env
}

/// The user's own settings but `HELD`, for Brigadier's to go over; how they reach their models
/// too [D45].
pub(super) fn settings() -> Value {
    let mut config = json!({});
    for (saved, _) in saved_configs() {
        let keys = saved.as_object().into_iter().flat_map(|s| s.keys());
        let keys: Vec<&str> = (keys.map(String::as_str))
            .filter(|k| !HELD.contains(k))
            .collect();
        copy_keys(&mut config, &saved, &keys);
    }
    config
}

/// `name`'s object in `at`, made where the user has none.
pub(super) fn part<'a>(at: &'a mut Value, name: &str) -> &'a mut Value {
    let part = &mut at[name];
    if !part.is_object() {
        *part = json!({});
    }
    part
}

/// The user's own permission rules, to go over `level`'s, the last match winning: their main
/// agent's after the rest, as in OpenCode. One that allows or asks for everything is a level: the
/// picked one replaces it and all before it. One that allows a whole tool is the level's in that
/// tool, so all of it asks where the level asks for everything but its own free tools. At a level
/// that never asks, theirs don't either; a deny always holds.
pub(super) fn own_rules(level: &[Value]) -> Vec<Value> {
    let saved = saved_configs();
    let main = (saved.iter())
        .flat_map(|(s, _)| ["agent", "mode", "agents"].map(|k| &s[k]["build"]))
        .flat_map(saved_rules);
    let asks = level.iter().any(|l| l["effect"] == "ask");
    let mut all: Vec<Value> = vec![];
    for mut r in (saved.iter().flat_map(|(s, _)| saved_rules(s))).chain(main) {
        let whole = r["resource"] == "*" && r["effect"] != "deny";
        if whole && r["action"] == "*" {
            all.clear();
            continue;
        }
        if !asks && r["effect"] == "ask" {
            r["effect"] = "allow".into();
        }
        let tool = r["action"].clone();
        let allows = whole && r["effect"] == "allow";
        all.push(r);
        if allows {
            let own = |l: &&Value| l["action"] == "*" || l["action"] == tool;
            all.extend(level.iter().filter(own).cloned().map(|mut l| {
                l["action"] = tool.clone();
                l
            }));
        }
    }
    all
}

/// The permission rules of a config or an agent in it, in every form OpenCode reads and its order:
/// `tools`, `permission`, `permissions` (packages/core/src/config/normalize.ts).
fn saved_rules(at: &Value) -> Vec<Value> {
    let map = |key: &str| at[key].as_object().cloned().unwrap_or_default();
    let mut all: Vec<(String, String, Value)> = vec![];
    for (action, on) in map("tools") {
        let effect = on.as_bool().map(|on| if on { "allow" } else { "deny" });
        all.push((action, "*".into(), effect.into()));
    }
    if at["permission"].is_string() {
        all.push(("*".into(), "*".into(), at["permission"].clone()));
    }
    for (action, rule) in map("permission") {
        match rule {
            Value::Object(by) => {
                all.extend((by.into_iter()).map(|(what, e)| (action.clone(), what, e)));
            }
            e => all.push((action, "*".into(), e)),
        }
    }
    for r in at["permissions"].as_array().into_iter().flatten() {
        let text = |k: &str| r[k].as_str().unwrap_or_default().to_string();
        all.push((text("action"), text("resource"), r["effect"].clone()));
    }
    let home = home_path("").display().to_string();
    let home = home.trim_end_matches(['/', '\\']);
    (all.into_iter())
        .filter(|(.., effect)| ["allow", "ask", "deny"].iter().any(|e| effect == e))
        .map(|(action, resource, effect)| {
            // Its older names for its tools.
            let action = match action.as_str() {
                "write" | "patch" | "apply_patch" => "edit",
                "task" => "subagent",
                "bash" => "shell",
                "experimental_image_generate" => "generate_image",
                "experimental_video_generate" => "generate_video",
                a => a,
            };
            let rest = (resource.strip_prefix("~"))
                .or(resource.strip_prefix("$HOME"))
                .filter(|r| r.is_empty() || r.starts_with(['/', '\\']))
                .filter(|_| ["external_directory", "read", "edit"].contains(&action));
            let resource = rest.map_or(resource.clone(), |r| format!("{home}{r}"));
            json!({"action": action, "resource": resource, "effect": effect})
        })
        .collect()
}

/// The launch's folder and switches, and its plugins: the user's first.
pub(super) fn launch(spec: &Spec, config: &mut Value, env: &mut Vec<(String, String)>) {
    let dir = spec.dir.join("oc-config");
    isolate(&dir, env);
    let user = super::super::config_home();
    let on = crate::adapters::user_hooks();
    let hidden = crate::library::hidden(&crate::data_of(spec), crate::library::scope(spec));
    // `~/.agents/skills` has no switch of its own: its loader goes (research/opencode §6).
    let mut plugins = vec![json!("-opencode.config.compatibility")];
    for (saved, from) in saved_configs().into_iter().filter(|_| on) {
        let entries = entries(&saved, &from).into_iter();
        plugins.extend(entries.filter(|e| !hidden.plugin(&id(e), Path::new(package(e)))));
        // Their own commands written in the config, as their folder's below [D41].
        copy_keys(config, &saved, &["command", "commands"]);
    }
    // Single-file plugins load only from a `plugins/` folder, and their commands from theirs:
    // linked [D56, D61, D41].
    for name in ["plugin", "plugins", "command", "commands"] {
        let (from, link) = (user.join(name), dir.join(name));
        // A link goes, or the folder of links a launch that held one off left.
        let _ = std::fs::remove_file(&link).or_else(|_| std::fs::remove_dir(&link));
        if !link.is_symlink() {
            let _ = std::fs::remove_dir_all(&link);
        }
        if !on || !from.is_dir() {
            continue;
        }
        let held = |p: &PathBuf| name.starts_with("plugin") && hidden.plugin(&stem(p), p);
        let all: Vec<PathBuf> = (std::fs::read_dir(&from).into_iter().flatten().flatten())
            .map(|e| e.path())
            .collect();
        if !all.iter().any(held) {
            let _ = crate::library::link_dir(&from, &link);
            continue;
        }
        let _ = std::fs::create_dir_all(&link);
        for p in all.iter().filter(|p| !held(p)) {
            let at = link.join(p.file_name().unwrap_or_default());
            let _ = match p.is_dir() {
                true => crate::library::link_dir(p, &at),
                #[cfg(unix)]
                false => std::os::unix::fs::symlink(p, &at),
                #[cfg(windows)]
                false => std::fs::hard_link(p, &at),
            };
        }
    }
    config["plugins"] = plugins.into();
}

/// The user's plugins: their config's entries, then the files of its plugin folders.
pub(in crate::adapters::opencode) fn plugins() -> Vec<(String, PathBuf, &'static str)> {
    let user = super::super::config_home();
    let named = (saved_configs().iter())
        .flat_map(|(saved, from)| entries(saved, from))
        .map(|e| (id(&e), PathBuf::from(package(&e))))
        .filter(|(id, _)| !id.starts_with('-'))
        .collect::<Vec<_>>();
    let files = (["plugin", "plugins"].iter())
        .flat_map(|name| std::fs::read_dir(user.join(name)).into_iter().flatten())
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "js" || e == "ts"))
        .map(|p| (stem(&p), p));
    (named.into_iter().chain(files))
        .map(|(id, at)| (id, at, "package.json"))
        .collect()
}

fn package(entry: &Value) -> &str {
    let named = entry.as_str().or(entry["package"].as_str());
    named.unwrap_or_default()
}

/// A plugin entry's id: its package, or its file's name for one at a path.
fn id(entry: &Value) -> String {
    let at = package(entry).trim_start_matches("file://");
    match Path::new(at).is_absolute() {
        true => stem(Path::new(at)),
        false => at.into(),
    }
}

fn stem(at: &Path) -> String {
    let name = at.file_stem().unwrap_or_default();
    name.to_string_lossy().into_owned()
}

/// A config's plugin entries, the older `plugin` too, each with its options; a path relative to
/// its file made whole, as OpenCode reads it there (config/plugin/source.ts).
fn entries(saved: &Value, dir: &Path) -> Vec<Value> {
    let whole = |p: &str| match p.starts_with("./") || p.starts_with("../") {
        true => dir.join(p).display().to_string(),
        false => p.into(),
    };
    let all = (saved["plugin"].as_array().into_iter().flatten())
        .chain(saved["plugins"].as_array().into_iter().flatten());
    all.filter_map(|e| match e {
        Value::String(p) => Some(json!(whole(p))),
        Value::Array(t) => Some(json!({"package": whole(t[0].as_str()?), "options": t.get(1)})),
        Value::Object(_) => {
            let mut e = e.clone();
            e["package"] = whole(e["package"].as_str()?).into();
            Some(e)
        }
        _ => None,
    })
    .collect()
}

const GUARD: &str = "oc-guard";

/// Whether the launch wrote its guard.
pub(super) fn guarded(spec: &Spec) -> bool {
    spec.dir.join(GUARD).join("index.js").is_file()
}

/// Brigadier's guard as the last plugin of every launch, so it sees each rewrite before it [D28].
pub(super) fn guard(spec: &Spec, config: &mut Value) {
    let dir = spec.dir.join(GUARD);
    let me = json!(brigadier_frames::beside("brigadier").display().to_string());
    let js = include_str!("guard.js").replace("__BRIGADIER__", &me.to_string());
    let at = dir.join("index.js");
    let written = std::fs::create_dir_all(&dir).and_then(|_| std::fs::write(&at, js));
    if let Err(e) = written {
        // What a failed write left would load and guard nothing.
        let _ = std::fs::remove_file(&at);
        eprintln!("OpenCode runs no commands, its guard couldn't be written: {e}");
        return;
    }
    let mut plugins = config["plugins"].as_array().cloned().unwrap_or_default();
    plugins.push(json!(dir.display().to_string()));
    config["plugins"] = plugins.into();
}
