//! The standing text each agent gets at launch [D527, D529], its parts' bytes held by `scripts/limits`.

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
const A2UI: &str = include_str!("standing/a2ui.txt");
/// The lead's brief in its folder, given with its first `brigadier start --brief` [D72, D14].
pub const BRIEF: &str = "brief.md";

/// The standing text an adapter passes at launch: the commit style (as Settings › Git has it), the
/// line, a folder chat's repos [D494], the command list and the rule files its CLI doesn't load
/// (`rules`, the adapter's) [D11], then the lead's prompt or a worker's, last. Every launch is
/// naked; the text is chosen by role [D58].
pub fn standing(spec: &Spec, rules: &str) -> String {
    // A run with no tools (the message writer, the queue's judge) gets the commit style alone: the
    // rest is about tools it hasn't, and would only end it (proposed) [D771].
    // A connector's helper too: its call's answer is its tool's own output, and the lead's or a
    // worker's text only sends it to tools it hasn't (proposed).
    if spec.opts.contains_key("no_tools") || spec.opts.contains_key("connector") {
        return crate::writer::style(COMMITS);
    }
    // A summary turn keeps its session's text, so its conversation's prompt cache holds.
    let head = format!("{} {}", agent_style(), LINE.trim());
    let repos = crate::folder::standing(spec).map_or(String::new(), |r| format!("{r}\n\n"));
    // A scheduled chat's agent changes its schedule when the user asks.
    let repos = match spec.opts.get("schedule") {
        Some(id) => format!(
            "{repos}This chat runs on the user's schedule {id}: `brigadier schedule` shows its name and timing. Change it only when they ask (`brigadier schedule --help`).\n\n"
        ),
        None => repos,
    };
    let own = if spec.naked { WORKER } else { LEAD };
    let list = (HELP.lines())
        .filter(|l| l.starts_with("  brigadier ") && (!spec.naked || !lead_only(l)))
        .collect::<Vec<_>>()
        .join("\n");
    // A lead's try-it offer, while its project has a tool left to try [D9].
    let offer = (!spec.naked)
        .then(|| crate::offer::line(&spec.dir))
        .flatten();
    let offer = offer.unwrap_or_default();
    // Startable routing jobs so leads discover custom and default jobs without running `models`.
    let jobs = if !spec.naked && !spec.jobs.is_empty() {
        let lines: Vec<String> = (spec.jobs.iter())
            .map(|(name, desc)| match desc.is_empty() {
                true => format!("  {name}"),
                false => format!("  {name}: {desc}"),
            })
            .collect();
        format!(
            "\n\nJobs (`brigadier start --job \"<name>\" [--effort low|medium|high|max]` — pick effort by task difficulty; user-pinned models override it):\n{}",
            lines.join("\n")
        )
    } else {
        String::new()
    };
    // The user's rules, the models and efforts among them also held by every launch's check.
    let ruled = if !spec.naked && !spec.rule_lines.is_empty() {
        format!(
            "\n\nThe user's rules from Settings › Routing. Follow each one:\n  {}",
            spec.rule_lines.join("\n  ")
        )
    } else {
        String::new()
    };
    // Existing widgets can still be used when creation is disabled. The command checks the live setting.
    let widgets = if !spec.naked {
        format!("\n\n{}", A2UI.trim_end())
    } else {
        String::new()
    };
    format!(
        "{head}\n\n{repos}The `brigadier` commands:\n{list}{rules}{offer}{jobs}{ruled}{widgets}\n\n{own}"
    )
}

/// A line of `brigadier help` only a lead may use: a worker's list leaves it out.
pub fn lead_only(line: &str) -> bool {
    ["  brigadier start ", "  brigadier stop "]
        .iter()
        .any(|s| line.starts_with(s))
}

/// The style an agent starts with: `writer::style`'s while "Commit and pull request rules" is on;
/// off, only the no-attribution sentence while co-author lines are left out [D26].
fn agent_style() -> String {
    use crate::writer::{NO_ATTRIBUTION, omit_coauthors, style, switch};
    match switch("commit_rules") {
        true => style(COMMITS),
        false => (if omit_coauthors() {
            NO_ATTRIBUTION.trim()
        } else {
            ""
        })
        .into(),
    }
}
