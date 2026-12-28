//! Codex's TUI commands that Brigadier maps to its app-server's calls, as `/` rows [D54, D60]:
//! `review` → `review/start`, `goal` → `thread/goal/*`, `init` → its init prompt as a turn. Their
//! descriptions are its TUI's (codex-rs/tui/src/slash_command.rs).

use crate::adapters::{Delivery, Retune};
use crate::{Run, Spec};
use brigadier_frames::system::uuid;
use serde_json::{Value, json};

/// Codex's own `/init` prompt (codex-rs/tui/assets/prompt_for_init_command.md, Apache-2.0).
const INIT: &str = "Generate a file named AGENTS.md that serves as a contributor guide for this repository.
Before writing, check whether AGENTS.md already exists in the current working directory. If it does, do not overwrite or modify it.
Your goal is to produce a clear, concise, and well-structured document with descriptive headings and actionable explanations for each section.
Follow the outline below, but adapt as needed — add sections if relevant, and omit those that do not apply to this project.

Document Requirements

- Title the document \"Repository Guidelines\".
- Use Markdown headings (#, ##, etc.) for structure.
- Keep the document concise. 200-400 words is optimal.
- Keep explanations short, direct, and specific to this repository.
- Provide examples where helpful (commands, directory paths, naming patterns).
- Maintain a professional, instructional tone.

Recommended Sections

Project Structure & Module Organization

- Outline the project structure, including where the source code, tests, and assets are located.

Build, Test, and Development Commands

- List key commands for building, testing, and running locally (e.g., npm test, make build).
- Briefly explain what each command does.

Coding Style & Naming Conventions

- Specify indentation rules, language-specific style preferences, and naming patterns.
- Include any formatting or linting tools used.

Testing Guidelines

- Identify testing frameworks and coverage requirements.
- State test naming conventions and how to run tests.

Commit & Pull Request Guidelines

- Summarize commit message conventions found in the project’s Git history.
- Outline pull request requirements (descriptions, linked issues, screenshots, etc.).

(Optional) Add other sections if relevant, such as Security & Configuration Tips, Architecture Overview, or Agent-Specific Instructions.";

/// Its mapped commands as its `/` list has them.
pub fn rows() -> Vec<Value> {
    [
        ("review", "Review my current changes and find issues", "[instructions]"),
        ("goal", "Set or view the goal for a long-running task", "[objective|pause|resume|clear]"),
        ("init", "Create an AGENTS.md file with instructions for Codex", ""),
    ]
    .map(|(name, description, hint)| {
        json!({"name": name, "description": description, "hint": hint, "kind": "command", "path": null, "instant": false})
    })
    .into()
}

/// A call in a turn's place takes no turn's level, model or effort, as the thread's own: one
/// changed since its last turn starts the child again, whose `open` applies them (the per-turn
/// level, standing.md) [D54]; an effort back to none restarts too, since `turn/start` without one
/// keeps the last turn's, and a model with another window, as only `open` sets its compaction
/// ceiling. Else they ride on the next `turn/start` [D222].
pub fn retune(last: &Spec, next: &Run) -> Retune {
    let unset = last.effort != next.effort && next.effort.is_none();
    let window =
        |s: &Spec| crate::rebirth::window(s, "codex", s.model.as_deref().unwrap_or_default());
    let resized = last.model != next.model && window(last) != window(next);
    let setup = |s: &Spec| (s.level.clone(), s.model.clone(), s.effort.clone());
    match unset || resized || (of(next, "").1.is_some() && setup(last) != setup(next)) {
        true => Retune::Restart,
        false => Retune::InMessage,
    }
}

/// A new model or effort for the turn that runs, from its next step on: `turn/settings/update`,
/// which takes no level. One `retune` starts the child again for waits.
pub fn live(last: &Spec, next: &Run) -> Retune {
    let retune = retune(last, next);
    if last.level != next.level || !matches!(retune, Retune::InMessage) {
        return retune;
    }
    let id = format!("brigadier-{}", uuid());
    let line = json!({"id": id, "settings": {"model": next.model, "effort": next.effort}});
    Retune::Confirm(Delivery::Stdin(format!("{line}\n")), vec![id])
}

/// A message whose chip names one: its text (init's, its prompt), and the call that takes its
/// turn's place, as the key of the helper's line (`review`, a target; `goal`, its change).
pub fn of(spec: &Run, text: &str) -> (String, Option<(&'static str, Value)>) {
    let chip = (spec.commands.iter()).find(|c| c["kind"] == "command" && c["instant"] != true);
    let name = chip.and_then(|c| c["name"].as_str()).unwrap_or("");
    let Some(name) = ["review", "goal", "init"].into_iter().find(|n| *n == name) else {
        return (text.into(), None);
    };
    let rest = text.replacen(&format!("/{name}"), "", 1).trim().to_string();
    let call = match (name, rest.as_str()) {
        ("init", _) => return (format!("{INIT}\n\n{rest}").trim_end().into(), None),
        ("review", "") => ("review", json!({"type": "uncommittedChanges"})),
        ("review", _) => ("review", json!({"type": "custom", "instructions": rest})),
        (_, "clear") => ("goal", json!({"clear": true})),
        (_, "pause") => ("goal", json!({"status": "paused"})),
        (_, "" | "resume") => ("goal", json!({"status": "active"})),
        _ => ("goal", json!({"objective": rest, "status": "active"})),
    };
    (text.into(), Some(call))
}
