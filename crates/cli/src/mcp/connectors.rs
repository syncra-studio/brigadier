//! claude.ai connectors in `brigadier mcp` [D60], and a server only Claude holds the sign-in for
//! [D209]: listed among the servers, and each `tools` or `call` made by a cheap child on the
//! caller's account and level, which has that connector's tools and ToolSearch alone
//! (`claude/connector.rs`), started as a skill run is.
//! Codex's apps aren't here: Codex keeps an app's tools to a list only by config
//! (`apps.<id>.enabled`, `apps.<id>.tools.<tool>.enabled`) and lists apps only on its app-server.

use brigadier_core::adapters::{self, claude::connector};
use brigadier_core::{self as core};
pub(super) use connector::AGENT;
use serde_json::{Value, json};
use std::path::Path;

/// The connectors of the account a call runs on (`routing::account_for`, as its child is pinned
/// to), as servers.
pub(super) fn listed(data: &Path, me: &str) -> Vec<Value> {
    let run = core::load(data, me).ok().and_then(|spec| {
        let f = core::fold(&spec.dir, true).ok()?.fold;
        let id = crate::routing::account_for(data, &spec, &f, connector::AGENT);
        Some(core::as_run(&spec, &f, connector::AGENT, Some(&id)))
    });
    let by = adapters::get(connector::AGENT).map_or("", |a| a.label());
    (connector::connectors(run.as_ref()).into_iter())
        .map(|name| json!({"name": name, "agent": by, "command": format!("its connector, called through {by}"), "connector": true}))
        .collect()
}

/// `mcp tools <connector> [<tool>]` and `mcp call <connector> <tool> ['<json>']`; None for any
/// other server or command.
pub fn run(
    data: &Path,
    me: &str,
    args: &[String],
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Option<Value> {
    let words: Vec<&str> = (args.iter().skip(1).map(String::as_str))
        .filter(|a| *a != "--json")
        .collect();
    // A server only Claude holds the sign-in for is called the same way [D209].
    let named = |s: &str| {
        let (all, _) = super::servers(data, me);
        all.iter().any(|c| c["name"] == s && c["connector"] == true)
    };
    let ask = match words.as_slice() {
        ["tools", s, only @ ..] if only.len() <= 1 && named(s) => match only.first() {
            Some(t) => format!(
                "Reply with the name, description and input schema of the {s} connector's tool {t}, nothing else. Search for it first if your tools defer it."
            ),
            None => format!(
                "List every tool of the {s} connector, one per line: its own name (after the last __), two spaces, and its description's first sentence. Nothing else."
            ),
        },
        ["call", s, tool, rest @ ..] if rest.len() <= 1 && named(s) => {
            let given = rest
                .first()
                .map_or(Ok(json!({})), |a| serde_json::from_str::<Value>(a));
            let Some(given) = given.ok().filter(Value::is_object) else {
                return Some(
                    json!({"ok": false, "error": "Its arguments are one JSON object, in single quotes: '{\"key\": \"value\"}'."}),
                );
            };
            format!(
                "Call the {s} connector's tool {tool} once, with exactly these arguments: {given}\nThen reply with what it returned, whole and unchanged, and nothing else; if it failed, with its error."
            )
        }
        _ => return None,
    };
    Some(crate::workers::skill::connector(
        data, me, words[1], &ask, rows, here,
    ))
}
