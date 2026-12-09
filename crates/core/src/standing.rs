//! The standing text each agent gets at launch [D527, D529], its parts' bytes held by `scripts/limits`.

pub mod reply;
pub mod rules;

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

/// The standing text an adapter passes at launch: the commit style (as Settings › Git has it), the
/// line, a folder chat's repos [D494], the command list and the rule files its CLI doesn't load
/// (`rules`, the adapter's) [D11], then the lead's prompt or a worker's, last. Every launch is
/// naked; the text is chosen by role [D58].
pub fn standing(spec: &Spec, rules: &str) -> String {
    // A run with no tools (the message writer, the queue's judge) gets the commit style alone: the
    // rest is about tools it hasn't, and would only end it (proposed) [D771].
    if spec.opts.contains_key("no_tools") {
        return crate::writer::style(COMMITS);
    }
    // A summary turn keeps its session's text, so its conversation's prompt cache holds.
    let head = format!("{} {}", crate::writer::style(COMMITS), LINE.trim());
    let repos = crate::folder::standing(spec).map_or(String::new(), |r| format!("{r}\n\n"));
    let own = if spec.naked { WORKER } else { LEAD };
    let list = (HELP.lines())
        .filter(|l| l.starts_with("  brigadier ") && (!spec.naked || !lead_only(l)))
        .collect::<Vec<_>>()
        .join("\n");
    let lead = match spec.naked {
        true => String::new(),
        false => check(spec) + &crate::offer::line(&spec.dir).unwrap_or_default(),
    };
    format!("{head}\n\n{repos}The `brigadier` commands:\n{list}{rules}{lead}\n\n{own}")
}

/// A lead's brief before its workers start [archived-bench D72] and its check before it reports
/// [D55], as lead.txt has no bytes left (O17).
fn check(spec: &Spec) -> String {
    let id = spec.dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
    format!(
        "\n\nBefore you tell the user where something stands (a worker, a review, a card, the work, a decision), check what you report on now: `brigadier read {id} --note`, `brigadier sessions` or git, whichever shows it; memory and old notes go stale.\nBefore your first `brigadier start` for a task, write its brief with `brigadier brief \"…\"`: the goal, the rules that bind it, the riskiest part and how each ask will be checked, a line each. Then hold your report to it: a thing passes or works only where a Checks line, a review line or a run of your own shows it."
    )
}

/// A line of `brigadier help` only a lead may use: a worker's list leaves it out.
pub fn lead_only(line: &str) -> bool {
    ["  brigadier start ", "  brigadier stop "]
        .iter()
        .any(|s| line.starts_with(s))
}
