//! The one place that says which `brigadier` commands run something else, for every adapter's own
//! rules. A new one that does goes here.

use super::COMMANDS;

/// What a plain `brigadier` agent command runs besides Brigadier itself.
#[derive(Clone, Copy, PartialEq)]
pub enum Runs {
    /// Nothing: it reads, or asks the daemon, which raises its own cards.
    Nothing,
    /// What Brigadier starts for it: a skill's worker at the caller's level, or a page's build by
    /// the project's own config. Only Ask asks.
    Ours,
    /// The command line it names: it asks when that would [D3023].
    Line,
    /// A server's tool, or the server itself, likewise.
    Tool,
}

/// What the words after `brigadier` run; None when they're no agent command.
pub fn verb(words: &[String]) -> Option<Runs> {
    let (verb, args) = words.split_first()?;
    let any = |of: &[&str]| args.iter().any(|a| of.contains(&a.trim()));
    let only = |of: &[&str]| args.iter().all(|a| of.contains(&a.as_str()));
    let action = args.iter().find(|w| !w.starts_with("--"));
    // PowerShell reads curly quotes as quotes: a word with one may be another.
    let odd = cfg!(windows) && !args.iter().all(|a| a.is_ascii());
    Some(match verb.as_str() {
        "check" if only(&["--list", "--help"]) => Runs::Nothing,
        "check" => Runs::Line,
        // Only these start it; the rest name, stop or list one.
        "preview" if odd || any(&["--", "--restart"]) => Runs::Line,
        // `mcp tools` starts the server. Only the bare list is free: the daemon takes `--asked` and
        // its words out, so `--asked list call …` is a call.
        "mcp" if !only(&["list", "--json", "--help"]) => Runs::Tool,
        "skill" if odd || action.is_some_and(|a| a == "run") => Runs::Ours,
        // At any place: its options may come first.
        "mockup" if odd || any(&["look", "show"]) => Runs::Ours,
        v if v == "preview" || v == "--help" || COMMANDS.contains(&v) => Runs::Nothing,
        _ => return None,
    })
}
