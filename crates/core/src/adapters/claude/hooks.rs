//! The computer-use guards on every Claude launch [D28], the user's own hooks after Brigadier's.

use crate::adapters::SHELL_TOOLS;
use crate::standing::extensions::{no_driving, on};
use crate::{Run, Spec};
use serde_json::{Value, json};
use std::fs;
use std::path::Path;

/// The desktop app's synced computer-use skill says computer use is missing; here it's
/// `brigadier computer`, so that skill is refused with the way to it while that's on [D922].
pub fn no_skill(input: &Value, data: &Path) -> Option<String> {
    let name = input["tool_input"]["skill"].as_str()?;
    (input["tool_name"] == "Skill" && name.ends_with("computer-use"))
        .then(|| format!("Not here: {}", no_driving("skill", &on(data))))
}

/// A skill the user switched off since the session's launch is refused: called by
/// the Skill tool, or typed as `/name`, which passes no tool call.
pub fn skill_off(input: &Value, dir: &Path) -> Option<String> {
    let name = match input["hook_event_name"] == "UserPromptExpansion" {
        true => &input["command_name"],
        false if input["tool_name"] == "Skill" => &input["tool_input"]["skill"],
        false => return None,
    };
    let data = dir.parent()?.parent()?;
    let mut spec = Run::own_login(&crate::load(data, dir.file_name()?.to_str()?).ok()?);
    spec.backend = "claude".into();
    let skill = super::commands::started(&spec, name.as_str()?)?;
    let (name, hidden) = (
        skill["name"].as_str()?,
        crate::library::hidden(data, crate::library::scope(&spec)),
    );
    let why = hidden.has(&skill).then(|| hidden.why(name))??;
    Some(format!("The skill {name:?} is {why} in Add-ons."))
}

/// Whether PowerShell may end a quote where the shell reader doesn't: at a curly one, or at `\"`; and
/// it ends a line at a lone carriage return. Such a line may hold more than it reads as, so it asks.
pub(super) fn odd(tool: &str, line: &str) -> bool {
    tool == "PowerShell"
        && (line.contains("\\\"") || line.contains(['‘', '’', '‚', '‛', '“', '”', '„', '\r']))
}

/// Claude Code's Auto asks its classifier about any compound, past the allow rules; a line of only
/// agent commands is allowed as one alone is (archived-bench D68). On Ask, `default`, one that runs
/// something else asks. So is what the user allowed in the project, but in plan mode: the user's own
/// deny and ask rules and Claude's safety check still come after it.
pub fn drive(input: &Value) -> Option<Value> {
    let mode = input["permission_mode"].as_str().unwrap_or("");
    let auto = matches!(mode, "auto" | "bypassPermissions");
    // Claude's shell, never an MCP tool whose arguments merely have a `command`.
    let tool = input["tool_name"].as_str().unwrap_or("");
    let line = (input["tool_input"]["command"].as_str())
        .filter(|l| SHELL_TOOLS.contains(&tool) && !odd(tool, l));
    let given = || {
        let asked = json!({"tool_name": input["tool_name"], "input": input["tool_input"]});
        let mut card = super::control::approval("", &asked);
        if let crate::adapters::Event::Approval(a) = &mut card {
            a["cli"]["cwd"] = input["cwd"].clone();
        }
        mode != "plan" && crate::allowed::given(card)
    };
    (line.is_some_and(|l| crate::adapters::guard::line::calls(l, auto)) || given())
        .then(|| json!({"hookEventName": "PreToolUse", "permissionDecision": "allow"}))
}

/// Refuses a call and exits: Claude's prompt for an edit reads only a JSON decision, not exit 2.
pub fn refuse(input: &Value, why: &str) -> ! {
    if input["hook_event_name"] != "PermissionRequest" {
        eprintln!("{why}");
        std::process::exit(2);
    }
    let deny = json!({"behavior": "deny", "message": why});
    let out = json!({"hookEventName": "PermissionRequest", "decision": deny});
    println!("{}", json!({ "hookSpecificOutput": out }));
    std::process::exit(0)
}

/// A worker's edit as it runs, after a hook's rewrite its `PreToolUse` guard never sees (hooks run
/// side by side on the call as it was): deny rules, judged on the rewritten input at every level,
/// keep it out of its lead's and the main checkout, and at Ask its prompt passes the whole guard.
fn fence(spec: &Spec, settings: &mut Value, me: &Path) {
    if !spec.dir.join("worker.json").exists() {
        return;
    }
    let edits = "^(Edit|MultiEdit|Write|NotebookEdit)$";
    settings["hooks"]["PermissionRequest"] = json!([{"matcher": edits, "hooks": [guard(me)]}]);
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

/// Adds the shell guard to `settings`, and the user's own settings after Brigadier's.
pub(super) fn add(spec: &Run, settings: &mut Value, me: &Path) {
    fence(spec, settings, me);
    settings["hooks"]["UserPromptExpansion"] = json!([{"hooks": [guard(me)]}]);
    // Every command Claude runs passes `hook shell` as it runs, so a hook's rewrite of it, from any
    // settings, is checked too: hooks run side by side on the call as it was [D28, D65 Q10].
    // `--settings` outranks the project's own `env`. Linux runs the device guard for Android.
    if cfg!(any(target_os = "macos", target_os = "linux")) && !spec.dir.as_os_str().is_empty() {
        settings["env"]["CLAUDE_CODE_SHELL_PREFIX"] = prefix(&spec.dir, me).into();
    }
    // The vendor computer-use skill held off too, so Claude refuses a hook's rewrite into it, from
    // any settings, as its Skill hook sees only the call as it was [D28, D922].
    settings["skillOverrides"]["computer-use"] = "off".into();
    super::settings::add(spec, settings);
}

/// `brigadier hook <what>` as a hook's entry. Claude Code gives a command line to Git Bash on Windows, and
/// to PowerShell with none installed, which can't read our quotes: there it starts the program itself.
/// shortcut: `args` is read from Claude Code 2.1.139 (May 2026); gate it if an older one must work on Windows.
pub(super) fn hook(me: &Path, what: &str) -> Value {
    let me = me.display().to_string();
    if cfg!(windows) {
        let args: Vec<&str> = ["hook"].into_iter().chain(what.split(' ')).collect();
        return json!({"type": "command", "command": me, "args": args});
    }
    json!({"type": "command", "command": format!("{} hook {what}", quote(&me))})
}

/// The guard before a call; it may wait while the build output copies in [D56].
pub(super) fn guard(me: &Path) -> Value {
    let mut guard = hook(me, "drive claude");
    guard["timeout"] = 600.into();
    guard
}

/// The hook that prints its input, for the folder a command runs in [D391].
pub(super) fn echo(me: &Path) -> Value {
    match cfg!(windows) {
        true => hook(me, "echo"),
        false => json!({"type": "command", "command": "cat"}),
    }
}

/// The step hook: Brigadier's only while the session's queue has something to hand over (its
/// own mark), else its input is just read, as Claude reports a hook that leaves it unread as failed.
/// Windows has no such shell line, so there Brigadier's runs each time.
pub(super) fn step(dir: &Path, me: &Path) -> Value {
    let mut step = hook(me, "step claude");
    if !cfg!(windows) {
        let mark = quote(&dir.join("queue.waiting").display().to_string());
        let run = step["command"].as_str().unwrap_or_default();
        step["command"] = format!("test -e {mark} || exec cat >/dev/null; {run}").into();
    }
    step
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

/// Whether Claude runs this for a hook, not a Bash call.
/// shortcut: told by `CLAUDE_PROJECT_DIR`, which Claude Code 2.1.336 sets for hooks and not Bash
/// calls (their env is Brigadier's own list); recheck if a Bash call runs under /bin/sh.
#[cfg(unix)]
pub fn is_hook() -> bool {
    std::env::var_os("CLAUDE_PROJECT_DIR").is_some()
}

/// The shells Claude would run a command under, the first there is: a hook's `/bin/sh`; a Bash
/// call's `CLAUDE_CODE_SHELL`, else `$SHELL`, as bash or zsh, else the first zsh, then bash
/// (code.claude.com/docs/en/env-vars).
#[cfg(unix)]
pub fn shells(hook: bool) -> Vec<String> {
    if hook {
        return vec!["/bin/sh".into()];
    }
    let named = |v: &str| {
        let s = std::env::var(v).ok()?;
        let name = Path::new(&s).file_name()?.to_str()?;
        (name == "bash" || name == "zsh").then_some(s)
    };
    (named("CLAUDE_CODE_SHELL")
        .or_else(|| named("SHELL"))
        .into_iter())
    .chain(["zsh".into(), "bash".into()])
    .collect()
}
