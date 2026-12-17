//! The try-it offer's record [archived-bench D34; D9]: a tool a session ran is tried for its
//! project, and the user's Try it / Not now on its card is kept here, no agent step needed. The
//! line itself is in the lead's launch text (`brigadier_core::offer`).

use crate::routing::asked;
use brigadier_core::offer::{file, read};
use serde_json::Value;
use std::path::Path;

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

/// A lead's `brigadier browser` verbs that drive a page rather than look at it [D22].
const DRIVES: [&str; 5] = ["click", "type", "press", "hover", "eval"];

/// An agent's `brigadier browser|sim …`, its use kept by `used`.
pub fn run(
    data: &Path,
    me: &str,
    args: &[String],
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Value {
    let reply = match args[0].as_str() {
        // Driving a page goes to a worker; a look stays the lead's, no card [D22, archived-bench D95].
        "browser" => {
            let page = ("Driving a page", &["browser", "computer"][..]);
            // Its own on a tab the user handed back, or one it opened on a local address.
            let drives = |v: &str| DRIVES.contains(&v) && !crate::browser::drivable(me, args);
            match asked::lead(data, me, page, args, &drives) {
                Ok(args) => crate::browser::agent(data, me, &args, here),
                Err(no) => no,
            }
        }
        _ => crate::sim::agent(data, me, args, rows, here),
    };
    used(data, me, args, reply)
}

/// The user's answer to a lead's Try it / Not now card (`asked`, its question), once the agent took
/// it (`out`, its delivery), kept for the tool it names: Not now counts toward its two, and Try it
/// on computer use opens Settings at its switch, as computer use waits on it [archived-bench D61].
pub fn heard(data: &Path, me: &str, asked: &Value, answers: Option<&[Value]>, out: Value) -> Value {
    if out["result"] == "refused" {
        return out;
    }
    let answers = answers.unwrap_or_default();
    let items = asked["items"].as_array().into_iter().flatten();
    for (item, said) in items.zip(answers) {
        let labels = item["options"].as_array().into_iter().flatten();
        let labels: Vec<&str> = labels.filter_map(|o| o["label"].as_str()).collect();
        if !labels.contains(&"Try it") || !labels.contains(&"Not now") {
            continue;
        }
        let text = item["text"].as_str().unwrap_or("").to_lowercase();
        let sim = ["simulator", "emulator", "sim "]
            .iter()
            .any(|w| text.contains(w));
        let tool = match text.contains("computer") {
            true => "computer",
            false if sim => "sim",
            false => continue,
        };
        match (said.as_str(), file(data, me)) {
            (Some("Not now"), Some(path)) => {
                change(&path, tool, |n| (n.as_u64().unwrap_or(0) + 1).into())
            }
            (Some("Try it"), _) if tool == "computer" => {
                crate::browser::settings("computerUse");
            }
            (Some("Try it"), _) => {
                crate::browser::settings("simulators");
            }
            _ => {}
        }
    }
    out
}
