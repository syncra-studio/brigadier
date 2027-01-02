//! The session's grants as Codex's own session answers [D193, D247].

use serde_json::{Value, json};
use std::collections::HashMap;

/// Whether this command can be allowed for the session. Codex now lists a saved rule instead of a
/// session answer for most commands, but still honours the session answer, and only that one stays
/// out of its files [D193]. A request for extra permissions gets neither, so it's asked every time,
/// as is one the user's own `prompt` rule makes: Codex offers to save nothing over a rule
/// (core/src/exec_policy.rs, `try_derive_execpolicy_amendment_for_prompt_rules`).
pub(super) fn can_grant(p: &Value) -> bool {
    p["availableDecisions"].as_array().is_none_or(|d| {
        d.iter()
            .any(|o| o == "acceptForSession" || o.get("acceptWithExecpolicyAmendment").is_some())
    })
}

/// Codex's answer for a request a session grant covers, as its own session answer so it caches it
/// as well [D193, D247]. A command by its exact words and folder, as Codex keys its own cache.
/// `items`: this turn's, by id.
pub(super) fn covered(
    grants: &[Value],
    items: &mut HashMap<String, Value>,
    method: &str,
    p: &Value,
) -> Option<&'static str> {
    // On Ask, Codex runs a command it was allowed in its sandbox first, where `brigadier` can't
    // reach Brigadier and does nothing, then asks again to run it outside: the yes was for that.
    let extra = [
        "networkApprovalContext",
        "additionalPermissions",
        "approvalId",
    ];
    if method == "item/commandExecution/requestApproval"
        && p["command"].as_str().and_then(crate::agent::runs).is_some()
        && extra.iter().all(|k| p[k].is_null())
    {
        let id = p["itemId"].as_str().unwrap_or("").to_string();
        let asked = json!([p["threadId"], p["command"], p["cwd"]]);
        if items.insert(id, asked.clone()) == Some(asked) {
            return Some("accept");
        }
    }
    if method == "item/commandExecution/requestApproval" && p["canGrant"] != true {
        return None;
    }
    let host = p["networkApprovalContext"]["host"].as_str();
    let hit = |g: &Value| {
        let (scope, pattern) = (&g["grant"]["scope"], g["grant"]["pattern"].as_str());
        match method {
            "item/commandExecution/requestApproval" if host.is_some() => {
                scope == "network" && pattern == host
            }
            // One `brigadier` agent command's grant covers them all, in any folder [D2026].
            "item/commandExecution/requestApproval" => {
                let agent = |c: Option<&str>| c.is_some_and(crate::agent::call);
                crate::adapters::repeat(g, &p["command"], &p["cwd"])
                    || scope == "command" && agent(pattern) && agent(p["command"].as_str())
            }
            "item/fileChange/requestApproval" => {
                let files = p["files"].as_array().filter(|f| !f.is_empty());
                let inside = |root: &str| {
                    files.is_some_and(|f| {
                        f.iter().filter_map(Value::as_str).all(|f| {
                            f.strip_prefix(root)
                                .is_some_and(|rest| rest.starts_with('/'))
                        })
                    })
                };
                scope == "edits" && pattern.is_some_and(inside)
            }
            _ => false,
        }
    };
    grants.iter().any(hit).then_some("acceptForSession")
}
