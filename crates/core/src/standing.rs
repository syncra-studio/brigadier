//! The standing text each agent gets at launch [D527, D529], its parts' bytes held by `scripts/limits`.

use crate::Spec;
use crate::agent::LINE;

/// The standing text's parts, each one where its rule can't live in a tool, a check or the
/// renderer, their bytes held by `scripts/limits` [D527, D529]: the commit style [D1029], and a
/// session's lead prompt [D58]: the brigadier CLI always there, for anything [D33], how the work
/// splits [D143], and questions through the question tool [D36].
pub const COMMITS: &str = include_str!("standing/commits.txt");
pub const LEAD: &str = include_str!("standing/lead.txt");
/// A worker's own text [D59]: its one task, its result, its questions to its lead, the brigadier CLI
/// always there [D33], the rule files through `brigadier instructions` [D58], diagrams [D53].
const WORKER: &str = include_str!("standing/worker.txt");
pub const HELP: &str = include_str!("standing/help.txt");
const A2UI: &str = include_str!("standing/a2ui.txt");

/// The standing text an adapter passes at launch: the commit style (as Settings › Git has it), the
/// line, a folder chat's repos [D494], then the lead's prompt or a worker's. Every launch is naked;
/// the text is chosen by role [D58].
pub fn standing(spec: &Spec) -> String {
    // A run with no tools (the message writer, the queue's judge) gets the commit style alone: the
    // rest is about tools it hasn't, and would only end it (proposed) [D771].
    if spec.opts.contains_key("no_tools") {
        return crate::writer::style(COMMITS);
    }
    // A summary turn keeps its session's text, so its conversation's prompt cache holds.
    let head = format!("{} {}", crate::writer::style(COMMITS), LINE.trim());
    let repos = crate::folder::standing(spec).map_or(String::new(), |r| format!("{r}\n\n"));
    let own = if spec.naked { WORKER } else { LEAD };
    // Existing widgets can still be used when creation is disabled. The command checks the live setting.
    format!("{head} {}\n\n{repos}{own}", A2UI.trim_end())
}
