//! A claude.ai connector's call through a Claude child [D60]: the caller's account and level with
//! the user's own settings, as `--setting-sources project,local` and `--strict-mcp-config` each
//! drop the account's connectors; every other server denied by name, and its own tools cut to
//! ToolSearch. `--tools` cuts only Claude's own tools: 2.1.336 still loads every server's.

use super::super::{cli_home, home_path};
use crate::Spec;
use serde_json::{Value, json};
use std::path::Path;

/// The agent and model a connector's call runs on: its cheap one [D60].
pub const AGENT: &str = "claude";
pub const MODEL: &str = "haiku";

/// The account's claude.ai connectors by name ("claude.ai Google Drive"), as its config keeps
/// those it ever connected; the default account's with no session.
// shortcut: one never connected yet isn't named, so it isn't denied either; read Claude's own
// list if it ever writes one.
pub fn connectors(spec: Option<&Spec>) -> Vec<String> {
    let config = match spec.filter(|s| s.account.is_some()) {
        Some(s) => cli_home(s, ".claude", ".claude.json"),
        None => home_path(".claude.json"),
    };
    let v: Value =
        serde_json::from_slice(&std::fs::read(config).unwrap_or_default()).unwrap_or_default();
    (v["claudeAiMcpEverConnected"]
        .as_array()
        .into_iter()
        .flatten())
    .filter_map(|n| n.as_str().map(String::from))
    .collect()
}

/// Its launch: connector `name` and ToolSearch, nothing else. Claude fetches the connector list
/// and connects them in the background, so a first turn that starts at once often had no
/// connector at all (init `mcp_servers: []`, measured on 2.1.336): the turn had no tool to call
/// and wrote calls as text. Its startup waits for the connections instead
/// (`MCP_CONNECTION_NONBLOCKING=0`), and its first turn for one still connecting, named by an
/// allow rule (code.claude.com/docs/en/agent-sdk/mcp#connection-timing). The grant only spares a
/// second ask: the user's level already let the caller's `brigadier mcp call` run.
pub(super) fn launch(
    spec: &Spec,
    cwd: &Path,
    name: &str,
    argv: &mut Vec<String>,
    env: &mut Vec<(String, String)>,
) {
    let mut off: Vec<String> = (super::mcp::profile(spec, Some(cwd)).iter())
        .filter_map(|s| s["name"].as_str().map(String::from))
        .collect();
    off.extend(connectors(Some(spec)).into_iter().filter(|c| c != name));
    off.push("brigadier".into());
    // Its tools' prefix: the name with every character but letters, digits, `_` and `-` as `_`.
    let tools: String = (name.chars())
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if let Some(at) = argv.iter().rposition(|a| a == "--settings") {
        let mut settings: Value = serde_json::from_str(&argv[at + 1]).unwrap_or_default();
        if let Some(allow) = settings["permissions"]["allow"].as_array_mut() {
            allow.push(format!("mcp__{tools}__*").into());
        }
        settings["deniedMcpServers"] = (off.iter())
            .filter(|n| *n != name)
            .map(|n| json!({ "serverName": n }))
            .collect();
        argv[at + 1] = settings.to_string();
    }
    // A library one only an agent signs in to, not in Claude's own config: given at its url, so
    // Claude uses its own sign-in for it [D209].
    let data = crate::data_of(spec);
    let given = (crate::library::on_for(&data, crate::library::scope(spec)).into_iter())
        .find(|i| i["kind"] == "server" && i["sign_in"] == "cli" && i["name"] == name);
    if let Some(i) = given.as_ref()
        && let Some(url) = i["url"].as_str()
        && !(super::mcp::profile(spec, Some(cwd)).iter()).any(|s| crate::library::same(s, i))
    {
        let config = json!({"mcpServers": {name: {"type": "http", "url": url}}});
        argv.extend(["--mcp-config".into(), config.to_string()]);
    }
    argv.extend(["--tools".into(), "ToolSearch".into()]);
    for k in ["MCP_CONNECT_TIMEOUT_MS", "CLAUDE_CODE_MCP_STARTUP_WAIT_MS"] {
        env.push((k.into(), WAIT.into()));
    }
    env.push(("MCP_CONNECTION_NONBLOCKING".into(), "0".into()));
}

/// Proposed: the most its startup and first turn wait for the connector, the docs' `MCP_TIMEOUT`.
const WAIT: &str = "30000";
