//! `mcp list`: the servers by name, with where each is.

use super::{connectors, refuse, str, through};
use serde_json::{Value, json};
use std::path::Path;

pub(super) fn list(data: &Path, cwd: &Path, all: &mut [Value]) -> Value {
    // Who holds each one's sign-in, all checked at once [D25].
    let cwd = cwd.display().to_string();
    std::thread::scope(|t| {
        for s in all.iter_mut().filter(|s| s["through"] == true) {
            let cwd = &cwd;
            t.spawn(move || s["state"] = through::state(data, cwd, s).into());
        }
    });
    let list: Vec<Value> = (all.iter())
        .map(|s| json!({"name": s["name"], "agent": s["agent"], "at": at(s), "state": s["state"]}))
        .collect();
    let text: String = match list.is_empty() {
        true => "No MCP servers.\n".into(),
        false => (list.iter())
            .map(|s| {
                let state = s["state"]
                    .as_str()
                    .map_or(String::new(), |t| format!(" · {t}"));
                format!(
                    "{}  {} · {}{state}\n",
                    str(&s["name"]),
                    str(&s["agent"]),
                    str(&s["at"])
                )
            })
            .collect(),
    };
    let off = connectors::off(data);
    let line = off.map_or(String::new(), |l| format!("{l}\n"));
    json!({"ok": true, "servers": list, "note": off, "text": text + &line + "`brigadier mcp tools <server>` lists its tools."})
}

/// The refusal for a name `mcp list` doesn't have, which may be a connector the user keeps off.
pub(super) fn missing(data: &Path, name: &str) -> Value {
    let off = connectors::off(data).map_or(String::new(), |l| format!(" {l}"));
    refuse(&format!(
        "No MCP server {name:?}. `brigadier mcp list` names them.{off}"
    ))
}

/// Where a server is, without what may hold a secret: a URL to its `?`, a command without its
/// arguments.
fn at(s: &Value) -> String {
    match s["url"].as_str() {
        Some(url) => {
            let plain = url.split(['?', '#']).next().unwrap_or("");
            // `https://user:key@host` too.
            match plain.split_once("://") {
                Some((scheme, rest)) => {
                    let (host, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
                    let host = host.rsplit_once('@').map_or(host, |(_, h)| h);
                    format!("{scheme}://{host}{path}")
                }
                None => plain.into(),
            }
        }
        None => str(&s["command"]).into(),
    }
}
