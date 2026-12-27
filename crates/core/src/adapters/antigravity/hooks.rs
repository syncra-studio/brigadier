//! What a session's own agy folder tells agy to run: Brigadier's hooks, then the user's, and the
//! words Brigadier's `PreInvocation` one hands agy as the system's, never as the user's.

use serde_json::{Map, Value, json};
use std::io::Write;
use std::path::Path;

/// The keys agy's tools name a command line and its folder by.
pub const COMMAND: [&str; 4] = ["CommandLine", "commandLine", "command", "command_line"];
pub const FOLDER: [&str; 5] = [
    "Cwd",
    "cwd",
    "WorkingDirectory",
    "working_dir",
    "workingDir",
];

/// Whether the MCP tool a `PreToolUse` hook is asked about, by the tool's `name` and its `args`, is
/// one of a server session `dir`'s own agy folder was given (`servers::direct`).
pub fn given(dir: &Path, name: &str, args: &Value) -> bool {
    let at = crate::os::unindexed(dir, "antigravity").join("config/mcp_config.json");
    let config = super::worker::json_file(&at).unwrap_or_default();
    (config["mcpServers"].as_object().into_iter().flatten()).any(|(server, _)| {
        match name == "call_mcp_tool" {
            true => args["ServerName"] == server.as_str(),
            false => name.starts_with(&format!("mcp_{server}_")),
        }
    })
}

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
