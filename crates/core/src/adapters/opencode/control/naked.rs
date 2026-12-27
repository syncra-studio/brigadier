//! OpenCode's naked launch [D58, D59, D64]: its config folder is the session's own, so the user's
//! global config, AGENTS.md, commands, agents and skills stay out, with the project's and
//! `~/.claude`'s; the rule files come from `brigadier instructions` [D58]. The user's plugins and
//! commands come back, plugins with their options, behind Settings' hooks switch [D56, D61, D41],
//! and Brigadier's guard goes after every plugin [D28].

use super::super::super::home_path;
use crate::Spec;
use serde_json::{Value, json};
use std::path::Path;

const PROVIDERS: &[&str] = &[
    "provider",
    "providers",
    "enabled_providers",
    "disabled_providers",
];

/// Isolates OpenCode from the user's global, project, and Claude Code config folders.
fn isolate(dir: &Path, env: &mut Vec<(String, String)>) {
    let _ = std::fs::create_dir_all(dir);
    env.push(("OPENCODE_CONFIG_DIR".into(), dir.display().to_string()));
    for key in [
        "OPENCODE_DISABLE_CLAUDE_CODE",
        "OPENCODE_DISABLE_PROJECT_CONFIG",
    ] {
        env.push((key.into(), "1".into()));
    }
}

/// Reads the user's `opencode.json` and `opencode.jsonc`, resolving `{file:./…}` against `user`.
fn saved_configs(user: &Path) -> Vec<Value> {
    let base = user.display().to_string().replace('\\', "/");
    ["opencode.json", "opencode.jsonc"]
        .into_iter()
        .map(|name| {
            // A `{file:./…}` there reads beside that file, not in the session's folder; forward
            // slashes, which need no escape in its JSON.
            let text = std::fs::read_to_string(user.join(name)).unwrap_or_default();
            let text = ["./", "../"].iter().fold(text, |t, r| {
                t.replace(&format!("{{file:{r}"), &format!("{{file:{base}/{r}"))
            });
            serde_json::from_str(&super::super::commands::jsonc(&text)).unwrap_or_default()
        })
        .collect()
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
pub(super) fn probe_env(exe: &Path, keys: &[String]) -> Vec<(String, String)> {
    let mut env = super::super::super::base_env(&Spec::default(), exe, keys);
    isolate(&crate::data_dir().join("agents/opencode-check"), &mut env);
    let mut config = json!({"plugins": ["-opencode.config.compatibility"]});
    let keep: Vec<&str> = PROVIDERS.iter().copied().chain(["model"]).collect();
    for saved in saved_configs(&home_path(".config/opencode")) {
        copy_keys(&mut config, &saved, &keep);
    }
    env.push(("OPENCODE_CONFIG_CONTENT".into(), config.to_string()));
    env
}

/// The launch's folder and switches, the user's providers, and its plugins: theirs first.
pub(super) fn launch(spec: &Spec, config: &mut Value, env: &mut Vec<(String, String)>) {
    let dir = spec.dir.join("oc-config");
    isolate(&dir, env);
    let user = home_path(".config/opencode");
    let on = crate::adapters::user_hooks();
    // `~/.agents/skills` has no switch of its own: its loader goes (research/opencode §6).
    let mut plugins = vec![json!("-opencode.config.compatibility")];
    for saved in saved_configs(&user) {
        // How the user reaches their models stays: their providers, and which are on [D45]; a
        // provider in the later file over the same one in the earlier, as OpenCode merges them.
        copy_keys(config, &saved, PROVIDERS);
        if on {
            plugins.extend(entries(&saved, &user));
            // Their own commands written in the config, as their folder's below [D41].
            for (k, c) in saved["command"].as_object().into_iter().flatten() {
                config["command"][k] = c.clone();
            }
        }
    }
    // Single-file plugins load only from a `plugins/` folder, and their commands from theirs:
    // linked [D56, D61, D41].
    for name in ["plugin", "plugins", "command", "commands"] {
        let link = dir.join(name);
        let _ = std::fs::remove_file(&link);
        if on && user.join(name).is_dir() {
            let _ = crate::library::link_dir(&user.join(name), &link);
        }
    }
    config["plugins"] = plugins.into();
    // A skill run's skill: the project's and the user's own folders are off here [D60].
    if let Some(at) = crate::library::run_skill(spec, &spec.dir.join("oc-skill")) {
        config["skills"] = json!([at.display().to_string()]);
    }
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

/// Brigadier's guard as the last plugin of every launch, so it sees each rewrite before it [D28].
pub(super) fn guard(spec: &Spec, config: &mut Value) {
    let dir = spec.dir.join("oc-guard");
    let me = json!(brigadier_frames::beside("brigadier").display().to_string());
    let skill = json!(crate::adapters::claude::hooks::no_skill(&spec.told.on));
    let js = include_str!("guard.js")
        .replace("__BRIGADIER__", &me.to_string())
        .replace("__SKILL__", &skill.to_string());
    let written =
        std::fs::create_dir_all(&dir).and_then(|_| std::fs::write(dir.join("index.js"), js));
    if written.is_ok() {
        let mut plugins = config["plugins"].as_array().cloned().unwrap_or_default();
        plugins.push(json!(dir.display().to_string()));
        config["plugins"] = plugins.into();
    }
}
