//! OpenCode's naked launch [D58, D59, D64]: its config folder is the session's own, so the user's
//! global config, AGENTS.md, commands, agents and skills stay out, with the project's and
//! `~/.claude`'s; the rule files come from `brigadier instructions` [D58]. The user's plugins and
//! commands come back, plugins with their options, behind Settings' hooks switch [D56, D61, D41],
//! and Brigadier's guard goes after every plugin [D28].

use super::super::super::home_path;
use crate::Spec;
use serde_json::{Value, json};
use std::path::Path;

/// The launch's folder and switches, the user's providers, and its plugins: theirs first.
pub(super) fn launch(spec: &Spec, config: &mut Value, env: &mut Vec<(String, String)>) {
    let dir = spec.dir.join("oc-config");
    let _ = std::fs::create_dir_all(&dir);
    env.push(("OPENCODE_CONFIG_DIR".into(), dir.display().to_string()));
    for key in [
        "OPENCODE_DISABLE_CLAUDE_CODE",
        "OPENCODE_DISABLE_PROJECT_CONFIG",
    ] {
        env.push((key.into(), "1".into()));
    }
    let user = home_path(".config/opencode");
    let on = crate::adapters::user_hooks();
    // `~/.agents/skills` has no switch of its own: its loader goes (research/opencode §6).
    let mut plugins = vec![json!("-opencode.config.compatibility")];
    for name in ["opencode.json", "opencode.jsonc"] {
        // A `{file:./…}` there reads beside that file, not in the session's folder; forward
        // slashes, which need no escape in its JSON.
        let text = std::fs::read_to_string(user.join(name)).unwrap_or_default();
        let base = user.display().to_string().replace('\\', "/");
        let text = ["./", "../"].iter().fold(text, |t, r| {
            t.replace(&format!("{{file:{r}"), &format!("{{file:{base}/{r}"))
        });
        let saved: Value =
            serde_json::from_str(&super::super::commands::jsonc(&text)).unwrap_or_default();
        // How the user reaches their models stays: their providers, and which are on [D45]; a
        // provider in the later file over the same one in the earlier, as OpenCode merges them.
        for key in [
            "provider",
            "providers",
            "enabled_providers",
            "disabled_providers",
        ] {
            // `get_mut`, as indexing would leave a null the user never set, which OpenCode refuses.
            let had = config.get_mut(key).and_then(Value::as_object_mut);
            match (had, saved[key].as_object()) {
                (Some(had), Some(more)) => had.extend(more.clone()),
                _ if !saved[key].is_null() => config[key] = saved[key].clone(),
                _ => {}
            }
        }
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
    let js = include_str!("guard.js").replace("__BRIGADIER__", &me.to_string());
    let written =
        std::fs::create_dir_all(&dir).and_then(|_| std::fs::write(dir.join("index.js"), js));
    if written.is_ok() {
        let mut plugins = config["plugins"].as_array().cloned().unwrap_or_default();
        plugins.push(json!(dir.display().to_string()));
        config["plugins"] = plugins.into();
    }
}
