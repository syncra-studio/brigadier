//! The user's own Claude settings on a launch. Claude reads only the project's itself
//! (`control::naked`): its user source would bring their CLAUDE.md, skills and servers too, and on
//! an account added in Brigadier it would read that account's empty folder.

use super::super::{
    Adapter, Rule, Say,
    setup::{own, set_env, setup_home},
};
use crate::Run;
use serde_json::{Map, Value};
use std::path::{Path, PathBuf};

/// What stays Brigadier's: the model, the effort, the level, compaction, rule files, skills and
/// tool servers. `env` goes through the process's own (`env`), the sign-in helpers by `mcp::launch`,
/// and `agent` names a file of the user source.
const HELD: &[&str] = &[
    "model",
    "fallbackModel",
    "availableModels",
    "availableModelsMatch",
    "enforceAvailableModels",
    "modelSettings",
    "effortLevel",
    "maxEffortLevel",
    "ultracode",
    "disableAutoMode",
    "autoCompactEnabled",
    "autoCompactWindow",
    "idleCompaction",
    "precomputeCompactionEnabled",
    "claudeMd",
    "claudeMdExcludes",
    "skillOverrides",
    "skillListingBudgetFraction",
    "skillListingMaxDescChars",
    "disableBundledSkills",
    "syncClaudeAiSkills",
    "enableAllProjectMcpServers",
    "enabledMcpjsonServers",
    "disabledMcpjsonServers",
    "allowedMcpServers",
    "deniedMcpServers",
    "disableClaudeAiConnectors",
    "disableAllHooks",
    "env",
    "apiKeyHelper",
    "awsAuthRefresh",
    "awsCredentialExport",
    "gcpAuthRefresh",
    "forceLoginMethod",
    "forceLoginOrgUUID",
    "agent",
];

/// The same under `permissions`: each would beat the level picked in the app.
const HELD_LEVEL: &[&str] = &[
    "defaultMode",
    "disableAutoMode",
    "disableBypassPermissionsMode",
    "denyInsteadOfPrompting",
];

pub(super) fn read(path: &Path) -> Value {
    serde_json::from_slice(&std::fs::read(path).unwrap_or_default())
        .unwrap_or(Value::Object(Map::new()))
}

/// The main setup's folder, where the account `spec` runs on was added in Brigadier.
fn shared(spec: &Run) -> Option<PathBuf> {
    let main = setup_home(spec, ".claude");
    (spec.account.as_ref()).and_then(|(_, home)| (*home != main).then_some(main))
}

/// The variables the user's settings set, over the terminal's as Claude has them, but
/// `login_keys` and the account's own folder; never on the command line, as they may hold a secret.
/// An added account finds the main setup's plugins by Claude's variable for their folder.
pub(super) fn env(spec: &Run, env: &mut Vec<(String, String)>) {
    if let Some(main) = shared(spec)
        && !env.iter().any(|(k, _)| k == "CLAUDE_CODE_PLUGIN_CACHE_DIR")
    {
        let plugins = main.join("plugins").display().to_string();
        env.push(("CLAUDE_CODE_PLUGIN_CACHE_DIR".into(), plugins));
    }
    let user = read(&setup_home(spec, ".claude").join("settings.json"));
    let mut held = super::Claude.login_keys(spec);
    held.extend(super::Claude.accounts().map(|a| a.var));
    for (k, v) in user["env"].as_object().into_iter().flatten() {
        let ours =
            own(k) || k.starts_with("BRIGADIER_") || held.iter().any(|h| h.eq_ignore_ascii_case(k));
        if let Some(v) = v.as_str().filter(|_| !ours) {
            set_env(env, k, v);
        }
    }
}

/// Adds the user's settings to a launch's own, which win, as the project's do over the user's:
/// `--settings` outranks its files. Lists add up, as Claude adds its sources' [D55, D56, D61, D41].
pub(super) fn add(spec: &Run, settings: &mut Value) {
    let home = setup_home(spec, ".claude");
    let mut user = read(&home.join("settings.json"));
    // Claude reads plugin options only from the user's settings or these, so a plugin the project
    // turns on keeps the user's options [D56].
    if user["pluginConfigs"].is_object() {
        settings["pluginConfigs"] = user["pluginConfigs"].clone();
    }
    // Off, or the user's own `disableAllHooks`: neither their hooks nor their plugins [D61, D43].
    let on = crate::adapters::user_hooks() && user["disableAllHooks"] != true;
    let added = shared(spec).is_some();
    let Some(all) = user.as_object_mut() else {
        return;
    };
    all.retain(|k, _| {
        !(HELD.contains(&k.as_str())
            || (!on && (k == "hooks" || k == "enabledPlugins"))
            // It may sign in for the main setup's account.
            || (added && k == "customHeadersHelper"))
    });
    if let Some(level) = all.get_mut("permissions").and_then(Value::as_object_mut) {
        level.retain(|k, _| !HELD_LEVEL.contains(&k.as_str()));
        for rules in level.values_mut().filter_map(Value::as_array_mut) {
            rules.iter_mut().for_each(|r| anchor(r, &home));
        }
    }
    // Brigadier's own command reaches its app, which a sandbox the user turned on would stop.
    if user["sandbox"]["enabled"] == true {
        settings["sandbox"]["excludedCommands"] = serde_json::json!(["brigadier *"]);
    }
    let theirs = project(Path::new(&spec.cwd));
    theirs.iter().for_each(|t| less(&mut user, t));
    // A plugin the user holds off here stays off, whoever turned it on. The rest load whole, as
    // Claude loads them; `--strict-mcp-config` keeps their servers out [D41, D44, D209].
    let hidden = crate::library::hidden(&crate::data_of(spec), crate::library::scope(spec));
    let installed = read(&home.join("plugins/installed_plugins.json"));
    let root = |k: &str| {
        let at = installed["plugins"][k][0]["installPath"].as_str();
        PathBuf::from(at.unwrap_or_default())
    };
    let mut off = vec![];
    for k in (theirs.iter().chain([&user]))
        .filter_map(|t| t["enabledPlugins"].as_object())
        .flat_map(|all| all.keys())
    {
        let (root, name) = (root(k), crate::library::plugin_name(k));
        if hidden.plugin(k, &root) {
            settings["enabledPlugins"][k] = false.into();
        }
        // `skillOverrides` doesn't reach a plugin's skill; a rule does.
        off.extend((hidden.parts(k, &root)).map(|skill| format!("Skill({name}:{skill})")));
    }
    if !off.is_empty() {
        let deny = settings["permissions"]["deny"].take();
        let deny = deny.as_array().cloned().unwrap_or_default().into_iter();
        let deny: Vec<Value> = deny.chain(off.into_iter().map(Value::from)).collect();
        settings["permissions"]["deny"] = deny.into();
    }
    merge(settings, user);
}

/// The project's settings as Claude reads them: shared in its folder, local there or at the main
/// checkout's root (code.claude.com/docs/en/settings).
fn project(cwd: &Path) -> [Value; 3] {
    let main = crate::projects::root(cwd).unwrap_or_else(|| cwd.into());
    [
        cwd.join(".claude/settings.json"),
        cwd.join(".claude/settings.local.json"),
        main.join(".claude/settings.local.json"),
    ]
    .map(|f| read(&f))
}

/// The settings an organisation manages on this computer.
pub(super) fn managed() -> Value {
    read(Path::new(if cfg!(target_os = "linux") {
        "/etc/claude-code/managed-settings.json"
    } else if cfg!(target_os = "windows") {
        r"C:\Program Files\ClaudeCode\managed-settings.json"
    } else {
        "/Library/Application Support/ClaudeCode/managed-settings.json"
    }))
}

/// The user's rule for a server's tool, as Claude judges one: a deny first, then an ask, which asks
/// at every level, then an allow. A project not trusted allows nothing.
/// (code.claude.com/docs/en/permissions)
pub(super) fn tool_rule(spec: &Run, servers: &[Value], tool: &str, args: &Value) -> Option<Rule> {
    let managed = managed();
    let theirs = match managed["allowManagedPermissionRulesOnly"] == true {
        true => vec![],
        false => project(Path::new(&spec.cwd)).into(),
    };
    let mut ours = vec![managed];
    if ours[0]["allowManagedPermissionRulesOnly"] != true {
        ours.push(read(&setup_home(spec, ".claude").join("settings.json")));
    }
    let held = crate::projects::held(&crate::data_of(spec), spec);
    [
        ("deny", Say::Deny),
        ("ask", Say::Ask),
        ("allow", Say::Allow),
    ]
    .into_iter()
    .find_map(|(key, say)| {
        let theirs = theirs.iter().filter(|_| say != Say::Allow || !held);
        let text = (ours.iter().chain(theirs))
            .filter_map(|s| s["permissions"][key].as_array())
            .flatten()
            .filter_map(|r| r.as_str())
            .find(|r| servers.iter().any(|s| covers(r, s, tool, args, say)))?
            .to_string();
        Some(Rule { say, text })
    })
}

/// Whether a rule names a server's tool: `mcp__server`, `mcp__server__tool` or one with `*`, which
/// allows only after the server's name; a deny or an ask may name an input too, `(param:value)`.
fn covers(rule: &str, server: &Value, tool: &str, args: &Value, say: Say) -> bool {
    // As Claude names them: every character but letters, digits, `_` and `-` as `_`.
    let plain = |s: &str| {
        s.replace(
            |c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_',
            "_",
        )
    };
    let server = format!("mcp__{}", plain(server["name"].as_str().unwrap_or("")));
    let whole = format!("{server}__{}", plain(tool));
    let (name, input) = match rule.trim().split_once('(') {
        Some((name, input)) => (name, Some(input.trim_end_matches(')'))),
        None => (rule.trim(), None),
    };
    if say == Say::Allow {
        let inside = name.starts_with(&format!("{server}__")) && glob(name, &whole);
        return input.is_none() && (name == server || inside);
    }
    // `mcp__reports` covers a server named `reports__v2` too.
    let bare = (name.strip_prefix("mcp__")).is_some_and(|n| !n.contains("__"));
    if !(name == server || glob(name, &whole) || bare && whole.starts_with(&format!("{name}__"))) {
        return false;
    }
    let Some((key, value)) = input.and_then(|i| i.split_once(':')) else {
        return input.is_none_or(|i| i == "*");
    };
    let is = |v: &Value| match v {
        Value::Object(_) => true,
        Value::String(s) => glob(&value.to_lowercase(), &s.to_lowercase()),
        v => glob(&value.to_lowercase(), &v.to_string()),
    };
    (args.as_object().into_iter().flatten())
        .filter(|(k, _)| k.eq_ignore_ascii_case(key))
        .any(|(_, v)| v.as_array().map_or_else(|| is(v), |l| l.iter().any(is)))
}

/// Whether `pattern`, `*` for any run of characters, is the whole of `text`.
fn glob(pattern: &str, text: &str) -> bool {
    let pattern = regex::escape(pattern).replace(r"\*", ".*");
    regex::Regex::new(&format!("(?s)^{pattern}$")).is_ok_and(|r| r.is_match(text))
}

/// Moves the launch's settings from its command line, which the session's log keeps, to a file only
/// the user may read: theirs may hold a secret, and Windows holds a command line to 32,767
/// characters. One that can't be written is missing, so Claude refuses to start. A run beside others
/// in its folder has one of its own (`spec::Apart`).
pub(super) fn to_file(spec: &Run, argv: &mut [String]) {
    let Some(at) = argv.iter().rposition(|a| a == "--settings") else {
        return;
    };
    let dir = spec.opts.get("own_dir").map_or(&*spec.dir, Path::new);
    let file = dir.join("claude-settings.json");
    let _ = std::fs::remove_file(&file);
    let tmp = file.with_extension("json.tmp");
    let _ = brigadier_frames::atomic::write_atomic_private(&file, &tmp, argv[at + 1].as_bytes());
    argv[at + 1] = file.display().to_string();
}

/// A file rule's `/path` is under the settings file's own folder, which `--settings` hasn't: made
/// whole, as Claude's `//path` (code.claude.com/docs/en/permissions#read-and-edit).
fn anchor(rule: &mut Value, home: &Path) {
    let Some((tool, path)) = rule.as_str().and_then(|r| r.split_once("(/")) else {
        return;
    };
    let files = ["Read", "Edit", "Write", "MultiEdit", "NotebookEdit"];
    if path.starts_with('/') || !files.contains(&tool) {
        return;
    }
    let mut root = home.display().to_string();
    if cfg!(windows) {
        // `C:\Users` as Claude writes it: `/c/Users`.
        root = root.replace('\\', "/").replacen(':', "", 1);
        root = format!("/{}{}", root[..1].to_lowercase(), &root[1..]);
    }
    *rule = format!("{tool}(/{root}/{path}").into();
}

/// Drops from `mine` each single value `theirs` sets too; lists stay, as they add up.
fn less(mine: &mut Value, theirs: &Value) {
    let (Some(mine), Some(theirs)) = (mine.as_object_mut(), theirs.as_object()) else {
        return;
    };
    for (k, t) in theirs {
        match mine.get_mut(k) {
            Some(m) if m.is_object() => less(m, t),
            Some(m) if !m.is_array() => drop(mine.remove(k)),
            _ => {}
        }
    }
}

/// Adds `more` to `ours`: tables joined, lists longer, `ours` first and any other value kept.
fn merge(ours: &mut Value, more: Value) {
    match (ours, more) {
        (Value::Object(ours), Value::Object(more)) => {
            for (k, v) in more {
                match ours.get_mut(&k) {
                    Some(had) => merge(had, v),
                    None => drop(ours.insert(k, v)),
                }
            }
        }
        (Value::Array(ours), Value::Array(more)) => {
            let new: Vec<_> = more.into_iter().filter(|v| !ours.contains(v)).collect();
            ours.extend(new);
        }
        _ => {}
    }
}
