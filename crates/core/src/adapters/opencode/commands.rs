//! OpenCode's own commands and skills for the session's folder, as its V2 API lists them, printed
//! as one line for the adapter; its compact, which runs at once, first [D164, D2009, D2011].

use super::super::Delivery;
use super::http::Server;
use super::server::say;
use brigadier_frames::system::{encode, home_path};
use serde_json::{Value, json};

/// Its compact, which runs at once: all of its list it has before it lists the rest [D2098].
pub(super) fn compact() -> Value {
    json!({"name": "compact", "description": "Compact the conversation", "kind": "command", "path": null, "instant": true})
}

/// Its compact, then the skills its folders hold, the project's first (opencode.ai/docs/skills).
pub(super) fn fixed(cwd: Option<&std::path::Path>) -> Vec<Value> {
    let home = home_path("");
    let local = [".opencode", ".claude", ".agents"].into_iter();
    let roots = (cwd.into_iter().flat_map(super::super::files::up_to_repo))
        .flat_map(|c| local.clone().map(|d| c.join(d).join("skills")));
    let global = [
        ".config/opencode/skills",
        ".claude/skills",
        ".agents/skills",
    ]
    .map(|d| home.join(d));
    let skills = super::super::files::skills_in(roots.chain(global).map(|r| (r, String::new())));
    std::iter::once(compact()).chain(skills).collect()
}

/// Lists both again; one its server can't list stays out, and the listing goes on without it.
pub(super) fn list(server: &Server, dir: &str) {
    let get = |what: &str| -> Vec<Value> {
        let path = format!("/api/{what}?location%5Bdirectory%5D={}", encode(dir));
        let v: Value = (server.request("GET", &path, &Value::Null).ok())
            .filter(|(code, _)| *code < 300)
            .and_then(|(_, body)| serde_json::from_str(&body).ok())
            .unwrap_or_default();
        v["data"].as_array().cloned().unwrap_or_default()
    };
    // Its API names no command's file, so a user's is found by it; a skill's own is a path, a
    // built-in one a `skill:` uri.
    let commands = get("command").into_iter().map(|c| {
        let path = file(dir, c["name"].as_str().unwrap_or(""));
        json!({"name": c["name"], "description": c["description"], "kind": "command", "path": path, "instant": false})
    });
    let skills = get("skill").into_iter().map(|k| {
        let path = k["path"].as_str().filter(|p| p.starts_with('/'));
        json!({"name": k["id"], "description": k["description"], "kind": "skill", "path": path, "instant": false})
    });
    // A skill named as one of its commands shows once, as the command [D54].
    let mut all: Vec<Value> = (std::iter::once(compact()).chain(commands).chain(skills)).collect();
    crate::library::unique(&mut all);
    say(json!({"type": "brigadier.commands", "data": all}));
}

/// A user's command file, the project's (up to its repo's root) before the user's
/// (opencode.ai/docs/commands); none for its built-ins, which stay in its own chats [D160].
// shortcut: a command written in its config's `command` key has no file and stays here too; read the config if one must cross.
fn file(dir: &str, name: &str) -> Option<std::path::PathBuf> {
    let roots =
        super::super::files::up_to_repo(std::path::Path::new(dir)).map(|d| d.join(".opencode"));
    let roots = roots.chain([home_path(".config/opencode")]);
    let mut files =
        roots.flat_map(|r| ["command", "commands"].map(|f| r.join(f).join(format!("{name}.md"))));
    files.find(|f| !name.is_empty() && f.is_file())
}

/// Its compact, as `POST /api/session/{id}/compact` [D2011].
pub(super) fn command(spec: &crate::Run, name: &str) -> Result<Delivery, String> {
    match name {
        "compact" => Ok(Delivery::Stdin(format!(
            "{}\n",
            json!({"compact": true, "id": spec.cid})
        ))),
        _ => Err("This agent has no command by that name".into()),
    }
}

/// Its MCP servers in the folder's `opencode.json(c)` and the user's, read only, each as the relay
/// takes it, the folder's first (opencode.ai/docs/mcp-servers) [D100], with the file it comes
/// from [D565].
pub(super) fn mcp_servers(folder: &std::path::Path) -> Vec<Value> {
    let names = ["opencode.jsonc", "opencode.json"];
    let dirs = [folder.to_path_buf(), home_path(".config/opencode")];
    let files = dirs.iter().flat_map(|d| names.map(|n| d.join(n)));
    let mut all = vec![];
    for file in files {
        let text = std::fs::read_to_string(&file).unwrap_or_default();
        // Its `{env:NAME}`, as `brigadier mcp` fills one in.
        let text = jsonc(&text).replace("{env:", "${");
        let v: Value = serde_json::from_str(&text).unwrap_or_default();
        // Its current `mcp.servers` and `disabled`, else the older `mcp` and `enabled`.
        let servers = v["mcp"]["servers"].as_object().or(v["mcp"].as_object());
        for (name, d) in servers.into_iter().flatten() {
            let command = d["command"].as_array().cloned().unwrap_or_default();
            let enabled = if d["disabled"] == true {
                json!(false)
            } else {
                d["enabled"].clone()
            };
            all.push(json!({"name": name, "command": command.first(), "args": command.get(1..),
                "env": d["environment"], "url": d["url"], "headers": d["headers"], "enabled": enabled,
                "source": file.display().to_string()}));
        }
    }
    all
}

/// JSON with comments and trailing commas, as plain JSON.
pub(super) fn jsonc(text: &str) -> String {
    let (mut out, mut chars) = (String::new(), text.chars().peekable());
    let mut string = false;
    while let Some(c) = chars.next() {
        match c {
            '"' if !out.ends_with('\\') || out.ends_with("\\\\") => {
                string = !string;
                out.push(c);
            }
            '/' if !string && chars.peek() == Some(&'/') => {
                chars.by_ref().take_while(|c| *c != '\n').for_each(drop);
                out.push('\n');
            }
            '/' if !string && chars.peek() == Some(&'*') => {
                chars.next();
                let mut last = ' ';
                for c in chars.by_ref() {
                    if last == '*' && c == '/' {
                        break;
                    }
                    last = c;
                }
            }
            '}' | ']' if !string => {
                let trimmed = out.trim_end().len();
                if out[..trimmed].ends_with(',') {
                    out.truncate(trimmed - 1);
                }
                out.push(c);
            }
            c => out.push(c),
        }
    }
    out
}
