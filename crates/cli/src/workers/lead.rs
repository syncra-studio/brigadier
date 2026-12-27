//! What a worker or reviewer reads of `brigadier help`: no worker or review of its own, as only
//! its lead starts those.

/// A worker's or reviewer's `start`, refused, and its `help start`.
pub(crate) const LEAD_ONLY: &str = "Only the lead starts workers. Do the work yourself, or use your own subagents. Only if the user asks you for a review of your work: `brigadier start --reviewing session`.";

/// Its `help reviews`: the user's ask, and what a review asks of it.
const REVIEWS: &str = "Never start a review by yourself. Only if the user asks you for one, commit your work and run `brigadier start --reviewing session`. With Settings › Routing's Adversarial review on, your job may be reviewed when it ends. A review's findings come to you for one fix turn: check each before changing code, fix the ones that hold and answer each by id: `Fixed <id>`, `Rejected <id>: <why it's wrong>` or `Accepted <id>: <why it stays>`.";

/// Session `me`'s help on `id` (`help <id>`) or on `cmd` (`<cmd> --help`), the whole list for
/// none: None for a lead's, or a topic it reads as a lead does.
pub(crate) fn help(
    data: &std::path::Path,
    me: &str,
    id: Option<&str>,
    cmd: &str,
) -> Option<String> {
    super::link(data, me)?;
    Some(match id.or((cmd != "help").then_some(cmd)) {
        Some("start") => LEAD_ONLY.into(),
        Some("reviews") => REVIEWS.into(),
        Some(_) => return None,
        None => whole(&crate::agent::list::text(data)),
    })
}

/// The list without `start` or `stop`, its lead's, and its own closing line in place of the
/// lead's on whom to start.
fn whole(help: &str) -> String {
    let lines = (help.lines())
        .filter(|l| !brigadier_core::agent::lead_only(l))
        .take_while(|l| !l.starts_with("A change in a file"));
    let out = lines.collect::<Vec<_>>().join("\n");
    out.replace("your own session and workers,", "your own session,")
        + "\nOnly your lead starts workers: do your task yourself, with your own subagents where they help."
}
