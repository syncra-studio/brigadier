//! The try-it offer [archived-bench D34]: a tool this project never used (computer use, sim) is
//! offered by its lead once when a task fits it, until the user tries it or says Not now twice.
//! The browser isn't offered: a lead whose task fits it uses its own tab and says so
//! [archived-bench D95]. `data/projects/<id>/offers.json` keeps each: "tried", or how many Not nows.

use serde_json::{Value, json};
use std::path::{Path, PathBuf};

const TOOLS: [&str; 2] = ["computer", "sim"];

fn file(data: &Path, me: &str) -> Option<PathBuf> {
    let project = brigadier_core::load(data, me).ok()?.project?;
    Some(brigadier_core::projects::dir(data, &project).join("offers.json"))
}

fn read(path: &Path) -> Value {
    (std::fs::read(path).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_else(|| json!({}))
}

/// `tool`'s entry changed under the project's lock: sessions of one project run at once. Once
/// tried, it stays so.
fn change(path: &Path, tool: &str, f: impl FnOnce(&Value) -> Value) {
    let dir = path.parent().unwrap_or(path);
    let Ok(_lock) = brigadier_core::projects::lock(dir, "offers.lock") else {
        return;
    };
    let mut v = read(path);
    if v[tool] != "tried" {
        v[tool] = f(&v[tool]);
        let _ = brigadier_core::write_atomic(path, v.to_string().as_bytes());
    }
}

/// A session of the project ran the tool (`args[0]`), not only its help, and it answered: tried,
/// never offered again.
pub fn used(data: &Path, me: &str, args: &[String], reply: Value) -> Value {
    let help = args.get(1).is_none_or(|a| a == "help") || args.iter().any(|a| a == "--help");
    if let Some(path) = file(data, me).filter(|_| reply["ok"] == true && !help) {
        change(&path, &args[0], |_| "tried".into());
    }
    reply
}

/// An agent's `brigadier browser|sim …`, its use kept by `used`, or `brigadier offer`.
pub fn run(
    data: &Path,
    me: &str,
    args: &[String],
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Value {
    let reply = match args[0].as_str() {
        "browser" => crate::browser::agent(data, me, args, here),
        "sim" => crate::sim::agent(data, me, args, rows, here),
        _ => return agent(data, me, args),
    };
    used(data, me, args, reply)
}

/// `brigadier offer <tool> no`: the user said Not now to its card. `brigadier offer computer try`:
/// they said Try it, and computer use waits on its switch, so Settings opens there [archived-bench D61].
pub fn agent(data: &Path, me: &str, args: &[String]) -> Value {
    let tool = args.get(1).map(String::as_str).unwrap_or("");
    if tool == "computer" && args.get(2).is_some_and(|a| a == "try") {
        return match crate::browser::settings("computerUse") {
            true => {
                json!({"ok": true, "text": "Settings › Computer use is open at its switch. Wait until the user says it is on, then go on with the task."})
            }
            false => {
                json!({"ok": false, "error": "Brigadier's window isn't open: ask the user to turn on Settings › Computer use."})
            }
        };
    }
    if !TOOLS.contains(&tool) || args.get(2).is_none_or(|a| a != "no") {
        return json!({"ok": false, "error": "usage: brigadier offer computer|sim no (the user said Not now), or brigadier offer computer try (they said Try it: opens its Settings switch)"});
    }
    let Some(path) = file(data, me) else {
        return json!({"ok": false, "error": "this session has no project"});
    };
    change(&path, tool, |n| (n.as_u64().unwrap_or(0) + 1).into());
    json!({"ok": true})
}

/// A lead's line in `brigadier instructions`, while a tool is still untried and not declined twice.
pub fn line(session: &Path) -> Option<String> {
    let (me, data) = (session.file_name()?.to_str()?, session.parent()?.parent()?);
    // A worker or a reviewer has its link; only a lead offers.
    if session.join("worker.json").exists() {
        return None;
    }
    let v = read(&file(data, me)?);
    let left: Vec<&str> = (TOOLS.iter().copied())
        .filter(|t| v[*t] != "tried" && v[*t].as_u64().unwrap_or(0) < 2)
        // Linux has no computer use to try.
        .filter(|t| *t != "computer" || !cfg!(target_os = "linux"))
        .collect();
    let mut out = String::new();
    if v["browser"] != "tried" {
        out += "\nThe browser isn't used in this project yet: when a task fits it, check the page in your own tab and say so in one line.\n";
    }
    if !left.is_empty() {
        out += &format!(
            "\nNot yet tried in this project: {}. When a task fits one and you haven't used it here, offer it once in your reply: one line on what you'd check with it yourself, and a card with Try it / Not now. On Not now, run `brigadier offer <tool> no`. Computer use is off until the user turns it on: on its Try it, run `brigadier offer computer try`, which opens Settings at its switch.\n",
            left.join(", ")
        );
    }
    (!out.is_empty()).then_some(out)
}
