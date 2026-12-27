//! `mcp list`: the servers by name, with where each is; `mcp tools`: one's tools.

use super::{PAGES, START, app, refuse, request, str, through};
use serde_json::{Value, json};
use std::path::Path;

pub(super) fn list(data: &Path, cwd: &Path, all: &mut [Value], notes: &str) -> Value {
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
    let (note, line) = match notes {
        "" => (None, String::new()),
        n => (Some(n), format!("{n}\n")),
    };
    json!({"ok": true, "servers": list, "note": note, "text": text + &line + "`brigadier mcp tools <server>` lists its tools."})
}

/// A server's tools by name and first line; with `only`, that tool whole, its input schema too:
/// every schema at once ran past the reply's cap.
pub(super) fn tools(
    data: &Path,
    me: &str,
    server: &Value,
    cwd: &Path,
    only: Option<&str>,
) -> Value {
    let mut all: Vec<Value> = vec![];
    let mut cursor = Value::Null;
    for _ in 0..PAGES {
        let params = match &cursor {
            Value::Null => json!({}),
            c => json!({"cursor": c}),
        };
        match request(data, me, server, cwd, "tools/list", params, START) {
            Ok(r) => {
                all.extend(r["tools"].as_array().cloned().unwrap_or_default());
                cursor = r["nextCursor"].clone();
                if !cursor.is_string() {
                    break;
                }
            }
            Err(e) => return refuse(&e),
        }
    }
    // What's only for its own page isn't the agent's to call.
    all.retain(|t| app::takes(t, "model"));
    let named: Vec<&str> = all.iter().map(|t| str(&t["name"])).collect();
    crate::plugins::describe(data, server, &named.join(", "));
    let name = str(&server["name"]);
    if let Some(only) = only {
        let Some(t) = all.iter().find(|t| t["name"] == only) else {
            return refuse(&format!(
                "{name} has no tool {only:?}. `brigadier mcp tools {name}` lists them."
            ));
        };
        let text = format!(
            "{only}  {}\n  input: {}\n",
            str(&t["description"]),
            t["inputSchema"]
        );
        return json!({"ok": true, "tools": [t], "text": text});
    }
    let line = |t: &Value| -> String {
        (str(&t["description"])
            .lines()
            .next()
            .unwrap_or("")
            .chars()
            .take(200))
        .collect()
    };
    let text: String = (all.iter())
        .map(|t| format!("{}  {}\n", str(&t["name"]), line(t)))
        .collect();
    let text =
        text + &format!("`brigadier mcp tools {name} <tool>` prints one tool's input schema.");
    let all: Vec<Value> = (all.iter())
        .map(|t| json!({"name": t["name"], "description": line(t)}))
        .collect();
    json!({"ok": true, "tools": all, "text": text})
}

/// The refusal for a name `mcp list` doesn't have, which may be a connector `notes` tells of.
pub(super) fn missing(name: &str, notes: &str) -> Value {
    let line = format!("No MCP server {name:?}. `brigadier mcp list` names them. {notes}");
    refuse(line.trim_end())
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
