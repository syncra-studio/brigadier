//! The computer-use guards on every Claude launch [D28], and, as every launch is naked [D58], the
//! user's own hooks, their plugins' and their plugin options, after Brigadier's own [D55, D56, D61].

use crate::Spec;
use crate::adapters::cli_home;
use serde_json::{Map, Value};
use std::fs;
use std::path::Path;

/// The desktop app's synced computer-use skill says computer use is missing; here it's
/// `brigadier computer`, so that skill is refused with the way to it [D922].
pub const SKILL: &str = "grep -q 'computer-use\"' || exit 0; echo 'Not here: in Brigadier the user'\\''s Mac apps are `brigadier computer`; `brigadier help computer` says how.' >&2; exit 2";

/// Why a command that drives the user's apps is refused, with the way that stays behind [D929].
pub const DRIVE: &str = "Refused: osascript to System Events or an app, and cliclick, drive the user's apps in front of them. Use `brigadier computer` (in the background); `brigadier help computer` says how.";

/// Whether a shell line runs only agent commands by the bare name, each perhaps with its output
/// to `/dev/null` or filters piped after it, and `cd`s, joined by `;`, `&&`, `||` or new lines.
/// Claude Code's Auto sends any compound past the allow rules to its classifier, which refused a
/// lead's `brigadier send … 2>&1 | tail -3` (archived-bench D68); plain words only, so nothing else runs.
pub fn calls(line: &str) -> bool {
    let mut any = false;
    let words = |s: &str| crate::agent::plain_words(s).filter(|w| !w.is_empty());
    fn quiet(mut s: &str) -> &str {
        while let Some(r) = [" 2>&1", " >/dev/null", " 2>/dev/null"]
            .iter()
            .find_map(|r| s.strip_suffix(r))
        {
            s = r.trim_end();
        }
        s
    }
    for step in steps(line).into_iter().filter(|s| !s.trim().is_empty()) {
        // Its new lines are inside quotes, a brief's: `steps` cut at every other one.
        let step = step.replace('\n', " ");
        let stages: Vec<&str> = (crate::agent::piped(&step).into_iter())
            .map(|s| quiet(s.trim()))
            .collect();
        let Some(first) = words(stages[0]) else {
            return false;
        };
        let filters = stages[1..]
            .iter()
            .all(|s| words(s).is_some_and(|w| crate::agent::filter(&w)));
        let cd = first[0] == "cd" && first.len() == 2;
        // The bare name, as the allow rules have it, never another program called brigadier.
        let ours = first[0] == "brigadier" && crate::agent::call(stages[0]);
        if !(filters && (cd || ours)) {
            return false;
        }
        any |= ours;
    }
    any
}

/// A line's steps at `;`, `&&`, `||` and new lines outside quotes; one it misreads isn't plain
/// words, so the line is refused rather than let through.
fn steps(line: &str) -> Vec<&str> {
    let (mut parts, mut from, mut quote, mut escaped) = (vec![], 0, None, false);
    let mut chars = line.char_indices().peekable();
    while let Some((at, ch)) = chars.next() {
        if std::mem::take(&mut escaped) {
            continue;
        }
        let next = chars.peek().map(|&(_, n)| n);
        match (quote, ch) {
            (Some('"'), '\\') => escaped = true,
            (Some(q), ch) if ch == q => quote = None,
            (None, '\'' | '"') => quote = Some(ch),
            (None, ';' | '\n') => {
                parts.push(&line[from..at]);
                from = at + 1;
            }
            (None, '&' | '|') if next == Some(ch) => {
                parts.push(&line[from..at]);
                chars.next();
                from = at + 2;
            }
            _ => {}
        }
    }
    parts.push(&line[from..]);
    parts
}

/// Whether a command drives the user's apps in front of them: cliclick, or osascript to System
/// Events or an app [D929]. A brief to a worker that names them doesn't [D28].
pub fn drives(command: &str) -> bool {
    let c = crate::adapters::guard::said(command).to_lowercase();
    let c = c.split_whitespace().collect::<Vec<_>>().join(" ");
    let app = ["system events", "tell app", "application(", "application ("];
    c.contains("cliclick") || (c.contains("osascript") && app.iter().any(|w| c.contains(w)))
}

/// Adds the shell guard to `settings`, and the user's hooks after Brigadier's.
pub(super) fn add(spec: &Spec, settings: &mut Value, me: &Path) {
    // Every command Claude runs passes `hook shell` as it runs, so a hook's rewrite of it, from any
    // settings, is checked too: hooks run side by side on the call as it was [D28, D65 Q10].
    // `--settings` outranks the project's own `env`. Linux runs the device guard for Android.
    if cfg!(any(target_os = "macos", target_os = "linux")) && !spec.dir.as_os_str().is_empty() {
        settings["env"]["CLAUDE_CODE_SHELL_PREFIX"] = prefix(&spec.dir, me).into();
    }
    // The vendor computer-use skill held off too, so Claude refuses a hook's rewrite into it, from
    // any settings, as its Skill hook sees only the call as it was [D28, D922].
    settings["skillOverrides"]["computer-use"] = "off".into();
    let home = cli_home(spec, ".claude", "");
    let user = read(&home.join("settings.json"));
    // Claude reads plugin options only from the user's settings or these, so a plugin the project
    // turns on keeps the user's options [D56].
    if user["pluginConfigs"].is_object() {
        settings["pluginConfigs"] = user["pluginConfigs"].clone();
    }
    // Off, or the user's own `disableAllHooks`, merges nothing [D61].
    if !crate::adapters::user_hooks() || user["disableAllHooks"] == true {
        return;
    }
    let mut all = vec![user["hooks"].clone()];
    // The project's settings as Claude reads them: shared in its folder, local there or at the
    // main checkout's root (code.claude.com/docs/en/settings).
    let cwd = Path::new(&spec.cwd);
    let main = crate::projects::root(cwd).unwrap_or_else(|| cwd.into());
    let theirs = [
        cwd.join(".claude/settings.json"),
        cwd.join(".claude/settings.local.json"),
        main.join(".claude/settings.local.json"),
    ]
    .map(|f| read(&f));
    let installed = read(&home.join("plugins/installed_plugins.json"));
    let enabled = user["enabledPlugins"].as_object().into_iter().flatten();
    for (key, _) in enabled.filter(|(_, on)| **on == true) {
        // One the project turns on or off is Claude's to load, as it does.
        if theirs.iter().any(|t| !t["enabledPlugins"][key].is_null()) {
            continue;
        }
        let installs = installed["plugins"][key].as_array();
        let install = installs.and_then(|a| a.iter().find(|i| i["scope"] == "user").or(a.first()));
        let Some(root) = install.and_then(|i| i["installPath"].as_str()) else {
            continue;
        };
        // What Claude gives a plugin's hooks: its folders and each saved option, the key upper-cased
        // (plugins/manifest-reference). Sensitive options live in its credential store: not here.
        let data = home.join("plugins/data").join(key.replace('@', "-"));
        let mut vars = vec![
            ("CLAUDE_PLUGIN_ROOT".to_string(), root.to_string()),
            ("CLAUDE_PLUGIN_DATA".to_string(), data.display().to_string()),
        ];
        let options = user["pluginConfigs"][key]["options"].as_object();
        for (k, v) in options.into_iter().flatten() {
            let v = v.as_str().map_or_else(|| v.to_string(), String::from);
            vars.push((format!("CLAUDE_PLUGIN_OPTION_{}", k.to_uppercase()), v));
        }
        for mut hooks in plugin_hooks(Path::new(root)) {
            let commands = hooks
                .as_object_mut()
                .into_iter()
                .flat_map(|e| e.values_mut());
            let commands = commands.flat_map(|g| g.as_array_mut().into_iter().flatten());
            let commands = commands.flat_map(|g| g["hooks"].as_array_mut().into_iter().flatten());
            for h in commands.filter(|h| h["type"] == "command" && h["shell"] != "powershell") {
                with(h, &vars, options);
            }
            all.push(hooks);
        }
    }
    for hooks in all {
        for (event, groups) in hooks.as_object().into_iter().flatten() {
            let Some(groups) = groups.as_array() else {
                continue;
            };
            match settings["hooks"][event].as_array_mut() {
                Some(ours) => ours.extend(groups.iter().cloned()),
                None => settings["hooks"][event] = groups.clone().into(),
            }
        }
    }
}

/// A plugin's command hook run with `vars`: exported before a shell command; an exec-form one
/// (`args`) spawned through `env`, its `${…}` substituted as Claude does, with no shell to expand
/// them (code.claude.com/docs/en/hooks).
fn with(hook: &mut Value, vars: &[(String, String)], options: Option<&Map<String, Value>>) {
    let Some(command) = hook["command"].as_str().map(String::from) else {
        return;
    };
    let Some(args) = hook["args"].as_array().cloned() else {
        let set = vars.iter().map(|(k, v)| format!("{k}={}", quote(v)));
        hook["command"] = format!("export {}; {command}", set.collect::<Vec<_>>().join(" ")).into();
        return;
    };
    let put = |s: &str| {
        let mut s = s.replace("${CLAUDE_PLUGIN_ROOT}", &vars[0].1);
        s = s.replace("${CLAUDE_PLUGIN_DATA}", &vars[1].1);
        for (k, v) in options.into_iter().flatten() {
            let v = v.as_str().map_or_else(|| v.to_string(), String::from);
            s = s.replace(&format!("${{user_config.{k}}}"), &v);
        }
        Value::from(s)
    };
    let rest = args.iter().map(|a| a.as_str().map_or(a.clone(), put));
    // shortcut: Windows has no `env`, so its exec-form hooks get the paths but not the variables.
    if cfg!(windows) {
        hook["command"] = put(&command);
        hook["args"] = rest.collect();
        return;
    }
    let set = vars.iter().map(|(k, v)| Value::from(format!("{k}={v}")));
    hook["args"] = set.chain([put(&command)]).chain(rest).collect();
    hook["command"] = "/usr/bin/env".into();
}

/// A plugin's hook sets: its `hooks/hooks.json` and those its manifest names, by file or inline
/// (code.claude.com/docs/en/plugins-reference).
fn plugin_hooks(root: &Path) -> Vec<Value> {
    let named = read(&root.join(".claude-plugin/plugin.json"))["hooks"].clone();
    let named = match named {
        Value::Array(a) => a,
        Value::Null => vec![],
        one => vec![one],
    };
    let mut files = vec![root.join("hooks/hooks.json")];
    let mut sets = vec![];
    for n in named {
        match n.as_str() {
            Some(f) => files.push(root.join(f)),
            None => sets.push(n.get("hooks").cloned().unwrap_or(n)),
        }
    }
    files.sort();
    files.dedup();
    let files = files.iter().map(|f| read(f)["hooks"].clone());
    sets.extend(files.filter(Value::is_object));
    sets
}

/// The prefix Claude runs each command through: a script in the session's directory, as Claude
/// takes a lone path, that hands the command to `brigadier hook shell`. A file it can't write
/// leaves a path that fails every command, never one unguarded.
fn prefix(dir: &Path, me: &Path) -> String {
    let path = dir.join("claude-shell");
    let body = format!(
        "#!/bin/sh\nexec {} hook shell \"$1\"\n",
        quote(&me.display().to_string())
    );
    if fs::read_to_string(&path).ok().as_deref() != Some(&body) {
        let tmp = dir.join(format!(".claude-shell.{}.tmp", crate::adapters::uuid()));
        let made = fs::write(&tmp, &body).and_then(|()| executable(&tmp));
        if made.and_then(|()| fs::rename(&tmp, &path)).is_err() {
            let _ = fs::remove_file(&tmp);
        }
    }
    path.display().to_string()
}

#[cfg(unix)]
fn executable(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o755))
}

#[cfg(not(unix))]
fn executable(_: &Path) -> std::io::Result<()> {
    Ok(())
}

fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

fn read(path: &Path) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap_or_default()).unwrap_or(Value::Object(Map::new()))
}

#[cfg(test)]
mod tests {
    use super::drives;

    #[test]
    fn refuses_driving_not_a_brief_naming_it() {
        assert!(drives(
            "osascript -e 'tell application \"Finder\" to activate'"
        ));
        assert!(drives("echo x | osascript -e 'tell app \"Mail\"'"));
        assert!(drives("'bash' '-lc' 'cliclick c:10,10'"));
        assert!(drives("brigadier start \"cliclick\" | sh"));
        for c in [
            "brigadier keep \"no osascript tell app\" 2>&1 | tail -1; brigadier start --title t \"refuse cliclick\"",
            "'bash' '-lc' 'brigadier start --title t \"refuse osascript to System Events\"'",
        ] {
            assert!(!drives(c), "{c}");
        }
    }
}
