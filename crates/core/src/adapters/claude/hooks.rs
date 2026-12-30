//! The computer-use guards on every Claude launch [D28], and, as every launch is naked [D58], the
//! user's own hooks after Brigadier's, and their plugins with their options [D55, D56, D61, D41].

use crate::adapters::cli_home;
use crate::standing::extensions::{no_driving, on};
use crate::{Run, Spec};
use serde_json::{Map, Value};
use std::fs;
use std::path::Path;

/// The desktop app's synced computer-use skill says computer use is missing; here it's
/// `brigadier computer`, so that skill is refused with the way to it while that's on [D922].
pub fn no_skill(input: &Value, data: &Path) -> Option<String> {
    let name = input["tool_input"]["skill"].as_str()?;
    (input["tool_name"] == "Skill" && name.ends_with("computer-use"))
        .then(|| format!("Not here: {}", no_driving("skill", &on(data))))
}

/// A skill the user switched off since the session's launch, which linked it, is refused: called by
/// the Skill tool, or typed as `/name`, which passes no tool call.
pub fn skill_off(input: &Value, dir: &Path) -> Option<String> {
    let name = match input["hook_event_name"] == "UserPromptExpansion" {
        true => &input["command_name"],
        false if input["tool_name"] == "Skill" => &input["tool_input"]["skill"],
        false => return None,
    };
    let data = dir.parent()?.parent()?;
    let spec = Run::own_login(&crate::load(data, dir.file_name()?.to_str()?).ok()?);
    let skill = super::commands::started(&spec, name.as_str()?)?;
    let (name, hidden) = (
        skill["name"].as_str()?,
        crate::library::hidden(data, crate::library::scope(&spec)),
    );
    let why = hidden.has(&skill).then(|| hidden.why(name))??;
    Some(format!(
        "The skill {name:?} is {why} in Settings › Plugins."
    ))
}

/// Why a command that drives the user's apps is refused, with the way that stays behind while
/// computer use is on [D929].
pub fn refusal(data: &Path) -> String {
    format!("Refused: {}", no_driving("refused", &on(data)))
}

/// Claude Code's Auto asks its classifier about any compound, past the allow rules; a line of only
/// agent commands is allowed as one alone is (archived-bench D68). On Ask, `default`, one that runs
/// something else asks.
pub fn drive(input: &Value) -> Option<Value> {
    // Claude's shell, never an MCP tool whose arguments merely have a `command`.
    if input["tool_name"] != "Bash" {
        return None;
    }
    let line = input["tool_input"]["command"].as_str()?;
    let auto = matches!(
        input["permission_mode"].as_str(),
        Some("auto" | "bypassPermissions")
    );
    crate::adapters::guard::line::calls(line, auto)
        .then(|| serde_json::json!({"hookEventName": "PreToolUse", "permissionDecision": "allow"}))
}

/// Refuses a call and exits: Claude's prompt for an edit reads only a JSON decision, not exit 2.
pub fn refuse(input: &Value, why: &str) -> ! {
    if input["hook_event_name"] != "PermissionRequest" {
        eprintln!("{why}");
        std::process::exit(2);
    }
    let deny = serde_json::json!({"behavior": "deny", "message": why});
    let out = serde_json::json!({"hookEventName": "PermissionRequest", "decision": deny});
    println!("{}", serde_json::json!({ "hookSpecificOutput": out }));
    std::process::exit(0)
}

/// Whether a command drives the user's apps in front of them: cliclick, or osascript to System
/// Events or an app [D929], read as the programs it starts; a brief to a worker that names them
/// doesn't [D28]. A shell reading a pipe runs what's piped, so the line as said is read then.
pub fn drives(command: &str) -> bool {
    use crate::adapters::guard::{SHELLS, said, started};
    let app = ["system events", "tell app", "application(", "application ("];
    let to_app = |s: &str| {
        let s = s
            .to_lowercase()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        s.contains("cliclick") || (s.contains("osascript") && app.iter().any(|w| s.contains(w)))
    };
    let found = |file: &str, words: std::vec::IntoIter<String>| {
        let ran = match file {
            "cliclick" => true,
            // Without `-e` or a heredoc, it runs a file or what's piped: the line as said is read.
            "osascript" => {
                let words: Vec<String> = words.collect();
                let piped = !words.iter().any(|w| w == "-e" || w.starts_with('\0'));
                to_app(&format!("osascript {}", words.join(" ")))
                    || (piped && to_app(&said(command)))
            }
            sh => SHELLS.contains(&sh) && to_app(&said(command)),
        };
        ran.then(String::new)
    };
    started(command, &found, 0, false).is_some()
}

/// A worker's edit as it runs, after a hook's rewrite its `PreToolUse` guard never sees (hooks run
/// side by side on the call as it was): deny rules, judged on the rewritten input at every level,
/// keep it out of its lead's and the main checkout, and at Ask its prompt passes the whole guard.
fn fence(spec: &Spec, settings: &mut Value, drive: &str) {
    if !spec.dir.join("worker.json").exists() {
        return;
    }
    let edits = "^(Edit|MultiEdit|Write|NotebookEdit)$";
    let hook = serde_json::json!({"type": "command", "command": drive, "timeout": 600});
    settings["hooks"]["PermissionRequest"] =
        serde_json::json!([{"matcher": edits, "hooks": [hook]}]);
    // Claude's absolute path is `//path`; a Windows path has no such rule.
    let deny: Vec<Value> = (crate::adapters::guard::worker::fenced(&spec.dir).iter())
        .map(|p| p.display().to_string())
        .filter(|p| p.starts_with('/'))
        .map(|p| format!("Edit(/{p}/**)").into())
        .collect();
    if !deny.is_empty() {
        settings["permissions"]["deny"] = deny.into();
    }
}

/// Adds the shell guard to `settings`, and the user's hooks after Brigadier's.
pub(super) fn add(spec: &Run, settings: &mut Value, me: &Path) {
    let drive = format!("{} hook drive claude", quote(&me.display().to_string()));
    fence(spec, settings, &drive);
    settings["hooks"]["UserPromptExpansion"] =
        serde_json::json!([{"hooks": [{"type": "command", "command": drive, "timeout": 600}]}]);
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
    // Off, or the user's own `disableAllHooks`: neither their hooks nor their plugins [D61, D43].
    if !crate::adapters::user_hooks() || user["disableAllHooks"] == true {
        return;
    }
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
    // The user's plugins load whole, as Claude loads them: under their installed name with their
    // saved options, their commands, agents, skills and hooks; `--strict-mcp-config` keeps their
    // servers out [D41, D44, D209]. One the project turns on or off is Claude's, as it does.
    let enabled = user["enabledPlugins"].as_object().into_iter().flatten();
    let set = |k: &String| theirs.iter().any(|t| !t["enabledPlugins"][k].is_null());
    settings["enabledPlugins"] = (enabled.filter(|(k, _)| !set(k)))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect::<Map<_, _>>()
        .into();
    // One the user holds off here stays off, whoever turned it on.
    let hidden = crate::library::hidden(&crate::data_of(spec), crate::library::scope(spec));
    let installed = read(&home.join("plugins/installed_plugins.json"));
    let root = |k: &str| {
        let at = installed["plugins"][k][0]["installPath"].as_str();
        std::path::PathBuf::from(at.unwrap_or_default())
    };
    for k in (theirs.iter().chain([&user]))
        .filter_map(|t| t["enabledPlugins"].as_object())
        .flat_map(|all| all.keys())
        .filter(|k| hidden.plugin(k, &root(k)))
    {
        settings["enabledPlugins"][k] = false.into();
    }
    for (event, groups) in user["hooks"].as_object().into_iter().flatten() {
        let Some(groups) = groups.as_array() else {
            continue;
        };
        match settings["hooks"][event].as_array_mut() {
            Some(ours) => ours.extend(groups.iter().cloned()),
            None => settings["hooks"][event] = groups.clone().into(),
        }
    }
}

/// The step hook's command: `hook` only while the session's queue has something to hand over (its
/// own mark), else its input is just read, as Claude reports a hook that leaves it unread as failed.
pub(super) fn step(dir: &Path, hook: &str) -> String {
    let mark = quote(&dir.join("queue.waiting").display().to_string());
    format!("test -e {mark} || exec cat >/dev/null; {hook}")
}

/// The prefix Claude runs each command through: a script in the session's directory, as Claude
/// takes a lone path, that hands the command to `brigadier hook shell`. A file it can't write
/// leaves a path that fails every command, never one unguarded.
fn prefix(dir: &Path, me: &Path) -> String {
    let path = dir.join("claude-shell");
    // A hook's own command (Claude names its project only there) is checked for nothing but driving
    // apps (`drives`), so one that can't be that runs at once, with no Brigadier process.
    let body = format!(
        r#"#!/bin/sh
if [ -n "$CLAUDE_PROJECT_DIR" ]; then
  case "$1" in
    *[Oo][Ss][Aa][Ss][Cc][Rr][Ii][Pp][Tt]* | *[Cc][Ll][Ii][Cc][Ll][Ii][Cc][Kk]*) ;;
    *) exec /bin/sh -c "$1" ;;
  esac
fi
exec {} hook shell "$1"
"#,
        quote(&me.display().to_string())
    );
    if fs::read_to_string(&path).ok().as_deref() != Some(&body) {
        let tmp = dir.join(format!(
            ".claude-shell.{}.tmp",
            brigadier_frames::system::uuid()
        ));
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
