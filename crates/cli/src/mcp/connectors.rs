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

/// A login a chat could go on to: its agent and account ("" the computer's login) [D225].
pub(super) type On<'a> = Option<(&'a str, &'a str)>;

/// The caller as it runs, its live agent and account, which its saved spec doesn't hold, or as it
/// would on `on`; then Claude on the account a connector's child runs on (`routing::account_for`,
/// as it's pinned to).
pub(super) fn runs(data: &Path, spec: Option<&core::Spec>, on: On) -> [Option<core::Spec>; 2] {
    let f = spec.and_then(|s| Some((s, core::fold(&s.dir, true).ok()?.fold)));
    let Some((s, mut f)) = f else {
        return [None, None];
    };
    if let Some((agent, account)) = on {
        (f.picked, f.backend) = (None, agent.into());
        let _ = match account {
            "" => f.accounts.remove(agent),
            a => f.accounts.insert(agent.into(), a.into()),
        };
    }
    let agent = crate::models::next_agent(s, &f).to_string();
    let mut run = core::as_run(s, &f, &agent, None);
    run.backend = agent;
    let id = crate::routing::account_for(data, s, &f, connector::AGENT);
    let mut child = core::as_run(s, &f, connector::AGENT, Some(&id));
    child.backend = connector::AGENT.into();
    [Some(run), Some(child)]
}

/// The servers and connectors session `me` would reach on `agent`'s login `account` and not on its
/// own (`gained`), and the reverse (`lost`), by name [D225].
pub fn changes(data: &Path, me: &str, agent: &str, account: &str) -> Value {
    let names = |on| -> std::collections::BTreeSet<String> {
        (super::servers(data, me, on).0.iter())
            .filter_map(|s| s["name"].as_str().map(String::from))
            .collect()
    };
    let (now, then) = (names(None), names(Some((agent, account))));
    json!({"gained": then.difference(&now).collect::<Vec<_>>(), "lost": now.difference(&then).collect::<Vec<_>>()})
}

/// Agent `a`'s servers as the account it runs on here has them: an added one's config as it
/// would load it.
pub(super) fn own(
    runs: &[Option<core::Spec>; 2],
    a: &dyn adapters::Adapter,
    folder: &Path,
) -> Vec<Value> {
    let on = |s: &&core::Spec| s.backend == a.name() && s.account.is_some();
    match runs.iter().flatten().find(on) {
        Some(s) => a.mcp_profile(s, Some(folder)),
        None => a.mcp_servers(folder),
    }
}

/// The connectors of the account a call runs on, as servers.
pub(super) fn listed(data: &Path, me: &str, on: On) -> Vec<Value> {
    let run = core::load(data, me)
        .ok()
        .and_then(|s| runs(data, Some(&s), on)[1].take());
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
        let (all, _) = super::servers(data, me, None);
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
