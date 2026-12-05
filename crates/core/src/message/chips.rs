//! What a message's command chips ask: a Brigadier tool's line, another agent's command run
//! there, or the agent's own command in its own form [D164, D2009, D54].

use crate::Spec;
use serde_json::Value;
use std::io;

/// What a tool chip asks of the agent, by its id in app/ui/src/components/composer/tools.tsx.
pub(super) fn tool(id: &str) -> &'static str {
    match id {
        "computer" => {
            "Use computer use (`brigadier computer`) for this, and have your workers use it too."
        }
        "browser" => {
            "Use Brigadier's browser (`brigadier browser`) for this, and have your workers use it too."
        }
        "mockup" => "Draw me a mockup first (`brigadier mockup`), before building it.",
        "image" => "Make or edit the images this needs with your image tool.",
        "research" => "Research this on the web, and give me your sources.",
        "workers" => "Split this job across workers (`brigadier start`) that run in parallel.",
        _ => "",
    }
}

/// A chip from another agent's list (`run:<agent>:<name>`, "From <agent> · runs there"): what
/// asks this agent to run it there, so it shows as its `brigadier skill run` row [D54, D60].
pub(super) fn elsewhere(part: &Value) -> Option<String> {
    let rest = part["id"].as_str()?.strip_prefix("run:")?;
    let (on, name) = rest.split_once(':')?;
    Some(format!(
        "[{name} is {on}'s /{name}: run `brigadier skill run {name} --on {on}`, the words after it as its arguments, and answer with its result]"
    ))
}

/// One of the agent's own: a command, skill or prompt its list gave.
pub(super) fn native(part: &Value) -> bool {
    let own = matches!(part["type"].as_str(), Some("command" | "skill" | "prompt"));
    own && part["kind"] == "command" && elsewhere(part).is_none()
}

/// Each command chip the message sends natively, as its agent last listed it, so its adapter can
/// send it in the agent's own form: the first, then any later skill (one command a message) [D54];
/// one not listed keeps its name, kind and file (a `skill run` child's, listed later) [D60].
/// `to`: the agent a send names, over the one picked for the next turn.
pub(super) fn commands(spec: &Spec, parts: &Value, to: Option<&str>) -> io::Result<Vec<Value>> {
    let chips: Vec<&Value> = (parts["parts"].as_array().into_iter().flatten())
        .filter(|p| native(p))
        .enumerate()
        .filter(|(at, p)| *at == 0 || p["type"] == "skill")
        .map(|(_, p)| p)
        .collect();
    if chips.is_empty() {
        return Ok(vec![]);
    }
    let f = crate::fold(&spec.dir, true)?.fold;
    let backend = to.unwrap_or(crate::rebirth::next(spec, &f));
    let listed = f.commands.get(backend).and_then(Value::as_array);
    Ok((chips.iter())
        .map(|c| {
            let id = c["id"].as_str().unwrap_or("");
            let (kind, name) = id.split_once(':').unwrap_or(("command", id));
            let found = listed
                .into_iter()
                .flatten()
                .find(|l| l["name"] == name && l["kind"] == kind);
            found.cloned().unwrap_or_else(
                || serde_json::json!({"name": name, "kind": kind, "path": c["path"]}),
            )
        })
        .collect())
}
