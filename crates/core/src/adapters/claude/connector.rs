//! A claude.ai connector's call through a Claude child [D60]: the caller's account and level with
//! the user's own settings, as `--setting-sources project,local` and `--strict-mcp-config` each
//! drop the account's connectors; every other server denied by name, and its own tools cut to
//! ToolSearch. `--tools` cuts only Claude's own tools: 2.1.336 still loads every server's. The same
//! child reaches a library server an account's own plugin holds the sign-in for [D27].

use super::super::reach::{Connectors, Hold, Reach, SignIn};
use super::super::{Adapter, cli_home, probe_as};
use crate::{Run, Spec};
use brigadier_frames::system::home_path;
use serde_json::{Value, json};
use std::path::Path;
use std::time::Instant;

/// The model a connector's call runs on: its cheap one [D60].
const MODEL: &str = "haiku";
/// Claude Code's own plugin directory, built in: a server's official plugin comes from there [D72].
const DIRECTORY: &str = "anthropic-plugin-directory";

impl Reach for super::Claude {
    /// Its config for this account has the server (a plugin's, with the plugin's own client), and
    /// `claude mcp get` says it's connected: no model, no secret printed.
    fn holds(&self, spec: &Run, server: &Value, until: Instant) -> Hold {
        let cwd = Path::new(&spec.cwd);
        let own = super::mcp::profile(spec, Some(cwd));
        let named = own.iter().find(|s| crate::library::same(s, server));
        let (Some(name), Some(exe)) = (named.and_then(|s| s["name"].as_str()), self.exe()) else {
            return Hold::Not;
        };
        let secs = until
            .saturating_duration_since(Instant::now())
            .as_secs_f64()
            .ceil() as u64;
        let at = if spec.cwd.is_empty() {
            home_path("")
        } else {
            cwd.into()
        };
        match probe_as(
            spec,
            &exe,
            &at,
            &self.keys(),
            &["mcp", "get", name],
            secs.max(1),
        ) {
            Ok(o) if String::from_utf8_lossy(&o.stdout).contains("✔ Connected") => {
                Hold::Signed(name.into())
            }
            Ok(_) => Hold::Not,
            Err(e) => Hold::Unknown(format!("{}'s check {e}", self.label())),
        }
    }

    fn step(&self, label: &str) -> Option<String> {
        Some(format!(
            "In Claude Code: install its plugin with /plugin, then /mcp › {label} › Sign in."
        ))
    }

    /// The server's official plugin installed for the account if its config hasn't the server yet,
    /// then `claude mcp login`, which takes only a terminal [D72].
    fn sign_in(&self, spec: &Run, server: &Value, until: Instant) -> Result<SignIn, String> {
        let exe = self.exe().ok_or("Claude Code isn't installed.")?;
        let named = || {
            let own = super::mcp::profile(spec, None);
            let found = own.into_iter().find(|s| crate::library::same(s, server));
            found.and_then(|s| s["name"].as_str().map(String::from))
        };
        let name = match named() {
            Some(name) => name,
            None => {
                let plugin = format!("{}@{DIRECTORY}", server["name"].as_str().unwrap_or(""));
                let secs = until
                    .saturating_duration_since(Instant::now())
                    .as_secs()
                    .max(1);
                let args = ["plugin", "install", &plugin, "-s", "user"];
                let failed = |why: String| format!("Claude Code couldn't install {plugin}: {why}");
                let o = probe_as(spec, &exe, &home_path(""), &self.keys(), &args, secs)
                    .map_err(|e| failed(e.to_string()))?;
                if !o.status.success() {
                    return Err(failed(String::from_utf8_lossy(&o.stderr).trim().into()));
                }
                named().ok_or_else(|| format!("{plugin} brought no server for it."))?
            }
        };
        Ok(SignIn::Run(vec!["mcp".into(), "login".into(), name]))
    }

    fn helper(&self) -> Option<&'static str> {
        Some(MODEL)
    }

    /// Those its config names; none, or an account last checked as one with none: why.
    fn connectors(&self, spec: Option<&Run>) -> Connectors {
        let mut names = connectors(spec);
        let own = Run::own_login(&Spec::default());
        let spec = spec.unwrap_or(&own);
        let id = (spec.account.as_ref()).map_or(Some(""), |(_, home)| home.file_name()?.to_str());
        let data = crate::data_of(spec);
        let checked = crate::checked::kept_on(&data, self.name(), id, Path::new(&spec.cwd));
        let out = checked.is_some_and(|c| c["signed_in"] == false || c["how"] == "API key");
        let missing = self.exe().is_none();
        // Its config still names those of an account since signed out: none can be called.
        if missing || out {
            names.clear();
        }
        let note = if missing {
            None
        } else if out {
            Some(
                "Claude Code isn't signed in to a Claude account, so its connectors can't be used. The user can sign in in Settings › Providers › Claude Code.",
            )
        } else if names.is_empty() {
            Some(
                "Claude Code has no connectors yet. One the user adds on claude.ai shows here after Claude Code itself has been opened once.",
            )
        } else {
            None
        };
        Connectors {
            names,
            note: note.map(String::from),
            unread: false,
        }
    }
}

/// The account's claude.ai connectors by name ("claude.ai Google Drive"), as its config keeps
/// those it ever connected; the default account's with no session.
// shortcut: one never connected yet isn't named, so it isn't denied either; read Claude's own
// list if it ever writes one.
fn connectors(spec: Option<&Run>) -> Vec<String> {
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
    spec: &Run,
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
    argv.extend(["--tools".into(), "ToolSearch".into()]);
    for k in ["MCP_CONNECT_TIMEOUT_MS", "CLAUDE_CODE_MCP_STARTUP_WAIT_MS"] {
        env.push((k.into(), WAIT.into()));
    }
    env.push(("MCP_CONNECTION_NONBLOCKING".into(), "0".into()));
}

/// Proposed: the most its startup and first turn wait for the connector, the docs' `MCP_TIMEOUT`.
const WAIT: &str = "30000";
