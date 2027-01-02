//! What a session's own agy folder tells agy to run: Brigadier's hooks, then the user's, and the
//! words Brigadier's `PreInvocation` one hands agy as the system's, never as the user's.

use serde_json::{Map, Value, json};
use std::io::Write;
use std::path::Path;

/// The keys agy's tools name a command line and its folder by.
pub(super) const COMMAND: [&str; 4] = ["CommandLine", "commandLine", "command", "command_line"];
pub(super) const FOLDER: [&str; 5] = [
    "Cwd",
    "cwd",
    "WorkingDirectory",
    "working_dir",
    "workingDir",
];

/// A step that does nothing, put before a line of only `brigadier` commands for the chat's own ask
/// rule to name (`worker::direct`): a rule for the commands would catch lines with others too.
/// Not on Windows, where a rule is the whole line, and the user's own deny would miss a changed one.
pub(super) const DIRECT: &str = ": brigadier; ";

/// The `hooks.json` of a session whose account's `config` folder is `from`: Brigadier's hooks, then
/// the user's own unless they're switched off.
pub(super) fn file(from: &Path) -> Value {
    let me = quote(&brigadier_frames::beside("brigadier"));
    let hook = |event: &str, timeout: u32| json!({"type": "command", "command": format!("{me} hook agy {event}"), "timeout": timeout});
    let user = match crate::adapters::user_hooks() {
        true => super::worker::json_file(&from.join("hooks.json")).unwrap_or_default(),
        false => Value::Null,
    };
    let mut name = String::from("brigadier");
    while user.get(&name).is_some() {
        name.push('_');
    }
    let mut all = Map::new();
    // A build waits in the first while its worktree's build output copies in [D56].
    all.insert(
        name,
        json!({
            "PreToolUse": [{"matcher": "*", "hooks": [hook("PreToolUse", 600)]}],
            "PreInvocation": [hook("PreInvocation", 15)],
        }),
    );
    for (name, events) in user.as_object().into_iter().flatten() {
        let mut events = events.clone();
        for handler in (events.as_object_mut().into_iter().flatten())
            .filter_map(|(_, list)| list.as_array_mut())
            .flatten()
        {
            match handler.get_mut("hooks").and_then(Value::as_array_mut) {
                Some(group) => group.iter_mut().for_each(|h| at_home(h, from)),
                None => at_home(handler, from),
            }
        }
        all.insert(name.clone(), events);
    }
    all.into()
}

/// A user's hook run in their own `config` folder: agy runs each where its `hooks.json` is. Grouped,
/// so its own `||` or `;` runs nothing outside that folder.
fn at_home(handler: &mut Value, from: &Path) {
    if let Some(command) = handler["command"].as_str() {
        let from = quote(from);
        handler["command"] = match cfg!(windows) {
            true => format!("cd /d {from} && ({command})"),
            false => format!("cd {from} && {{ {command}\n}}"),
        }
        .into();
    }
}

/// A path as agy's shell takes it: `sh -c`, or `cmd /c` on Windows.
fn quote(path: &Path) -> String {
    let path = path.display().to_string();
    match cfg!(windows) {
        true => format!("\"{path}\""),
        false => format!("'{}'", path.replace('\'', r"'\''")),
    }
}

/// Queues `text` for agy's next model step, where `brigadier hook agy PreInvocation` hands it over
/// once as a system message.
pub(super) fn inject(dir: &Path, text: &str) {
    // Without a session's folder there's no hook of Brigadier's either.
    if dir.as_os_str().is_empty() {
        return;
    }
    let queued = (std::fs::OpenOptions::new().create(true).append(true))
        .open(dir.join(QUEUE))
        .and_then(|mut f| f.write_all(format!("{}\n", json!(text)).as_bytes()));
    if let Err(e) = queued {
        eprintln!("Antigravity wasn't told \"{text}\": {e}");
    }
}

/// Drops what waits for agy's next step, as a Stop does.
pub(super) fn clear(dir: &Path) {
    let _ = std::fs::remove_file(dir.join(QUEUE));
}

const QUEUE: &str = "antigravity-inject.jsonl";

/// Why the guards every agent shares refuse a call (tool and input), its shell line, in its folder.
type Refused<'a> = dyn Fn(&Value, &str, &Path) -> Option<String> + 'a;
/// What the agent hears of a shell line it runs in a folder.
type Notes<'a> = dyn Fn(&str, &Path) -> Option<String> + 'a;

/// What `brigadier hook agy <event>` prints for session `dir`, `given` what agy passed it.
pub fn answer(
    event: &str,
    given: Value,
    dir: Option<&Path>,
    refused: &Refused,
    notes: &Notes,
) -> Option<Value> {
    match event {
        "PreToolUse" => Some(tool(&given, dir, refused, notes)),
        "PreInvocation" => dir
            .and_then(injected)
            .map(|text| json!({"injectSteps": [{"systemMessage": {"systemMessage": text}}]})),
        _ => None,
    }
}

/// Its tool call, checked: refused, or let through, one of only `brigadier` commands past its sandbox.
fn tool(given: &Value, dir: Option<&Path>, refused: &Refused, notes: &Notes) -> Value {
    let deny = |why: &str| json!({"decision": "deny", "reason": why});
    let (name, args) = (
        given["toolCall"]["name"].as_str().unwrap_or_default(),
        &given["toolCall"]["args"],
    );
    let mcp = name == "call_mcp_tool" || name.starts_with("mcp_");
    // The server's own tool, which `call_mcp_tool` names in its arguments.
    let tool = ["ToolName", "toolName", "tool_name", "name"]
        .iter()
        .find_map(|k| args[*k].as_str().filter(|_| name == "call_mcp_tool"))
        .unwrap_or(name);
    let first = |keys: &[&str]| keys.iter().find_map(|k| args[*k].as_str());
    let command = first(&COMMAND)
        .filter(|_| name == "run_command")
        .unwrap_or_default();
    // A command's own folder, from the agent's.
    let cwd =
        Path::new(given["cwd"].as_str().unwrap_or("/")).join(first(&FOLDER).unwrap_or_default());
    // It starts a skill by opening its file.
    let off = dir.and_then(|d| {
        let mut spec = crate::load(d.parent()?.parent()?, d.file_name()?.to_str()?).ok()?;
        spec.backend = "antigravity".into();
        let hidden = crate::library::hidden(&crate::data_of(&spec), crate::library::scope(&spec));
        hidden.opened(args)
    });
    if let Some(why) = off {
        return deny(&why);
    }
    let call = json!({"tool_name": tool, "tool_input": args});
    if let Some(why) = refused(&call, command, &cwd) {
        return deny(&why);
    }
    if mcp {
        return deny(
            "Refused: MCP tools run through `brigadier mcp` here: `brigadier mcp list` names the servers, `brigadier mcp call <server> <tool> '<json>'` runs one.",
        );
    }
    if command.is_empty() {
        return json!({});
    }
    if let (Some(dir), Some(text)) = (dir, notes(command, &cwd)) {
        inject(dir, &text);
    }
    if !crate::adapters::guard::line::calls(command, true) {
        return json!({});
    }
    // Only `brigadier` commands: they reach the daemon outside the sandbox. Whether one asks is the
    // helper's to say, by the level the turn runs on (`server/perm.rs`).
    let mut args = json!({"BypassSandbox": true});
    // One that starts something else keeps agy's review, and a chat an older start set up has no rule.
    let ruled = |dir| {
        let at = crate::os::unindexed(dir, "antigravity").join("antigravity-acp/settings.json");
        std::fs::read_to_string(at).is_ok_and(|s| s.contains(&super::worker::direct()))
    };
    if !cfg!(windows)
        && crate::adapters::guard::line::calls(command, false)
        && dir.is_some_and(ruled)
    {
        args["CommandLine"] = format!("{DIRECT}{}", command.trim_start()).into();
    }
    json!({"overwrite": args})
}

/// What waits in session `dir`, taken whole: moved aside first, so each line goes in once.
fn injected(dir: &Path) -> Option<String> {
    let taken = dir.join(format!(".{QUEUE}.{}.tmp", std::process::id()));
    std::fs::rename(dir.join(QUEUE), &taken).ok()?;
    let text = std::fs::read_to_string(&taken).unwrap_or_default();
    let _ = std::fs::remove_file(&taken);
    let said: Vec<String> = (text.lines())
        .filter_map(|l| serde_json::from_str::<String>(l).ok())
        .filter(|l| !l.trim().is_empty())
        .collect();
    (!said.is_empty()).then(|| said.join("\n\n"))
}
