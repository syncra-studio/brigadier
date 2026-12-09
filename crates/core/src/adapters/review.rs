//! Each CLI's own code review of the commits `base..head`: the command's name and its words, as
//! the user's own `/review` runs it [D47]; None: it has none. Brigadier's reviewers take its own
//! brief, with this stance.

/// Every review's stance, in plain factual words: hunt for what breaks it, without assuming it's
/// wrong, which rewards invented findings [D13]; "Try to break it" went, as OpenAI's filter refused
/// Codex reviewers on such words (research/review §2).
pub const ADVERSE: &str = "Look for the inputs, states and paths that make it fail, and for what it breaks elsewhere. Report only what you confirmed in the code, not from memory.";

/// For the agent named `agent`, at `effort`; `facts` (the task) go where the command takes free text.
pub fn command(
    agent: &str,
    base: &str,
    head: &str,
    effort: Option<&str>,
    facts: &str,
) -> Option<(&'static str, String)> {
    match agent {
        // Its bundled `/code-review` on a revision range; never `max`, which its own guide keeps for
        // an explicit ask. The stance follows the range as its words.
        "claude" => {
            let level = effort.filter(|e| ["low", "medium", "high", "xhigh"].contains(e));
            Some((
                "code-review",
                format!("{} {base}..{head} {ADVERSE}", level.unwrap_or("high")),
            ))
        }
        // Its own `/review` with custom instructions, which its mapped call runs as `review/start`.
        "codex" => Some((
            "review",
            format!(
                "Review the code changes in the commits {base}..{head} (`git diff {base} {head}`); this checkout is at {head}. Report only problems these commits introduced. {ADVERSE}\n\n{facts}"
            ),
        )),
        // Its server's own `review` command on the range (research/opencode §built-ins).
        "opencode" => Some(("review", format!("{base}..{head} {ADVERSE}"))),
        _ => None,
    }
}
