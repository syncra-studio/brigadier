//! Each agent's pages on the web: its docs, linked from its onboarding card [D616], and its release notes, the update
//! menu's "What's new".

/// First-run card copy from each provider's adapter: its plain name for newcomers, its requirement
/// line under the card title, and an optional note shown beneath the cards once connected.
#[derive(Default)]
pub struct Onboarding {
    pub plain_label: Option<&'static str>,
    pub requirement: Option<&'static str>,
    pub connected_note: Option<&'static str>,
}

pub fn docs(agent: &str) -> Option<&'static str> {
    match agent {
        "claude" => Some("https://code.claude.com/docs/en/quickstart"),
        "codex" => Some("https://developers.openai.com/codex/cli"),
        "opencode" => Some("https://opencode.ai/docs"),
        "antigravity" => Some("https://antigravity.google/docs/cli/reference"),
        _ => None,
    }
}

pub fn changelog(agent: &str) -> Option<&'static str> {
    match agent {
        "claude" => Some("https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md"),
        "codex" => Some("https://github.com/openai/codex/releases"),
        "opencode" => Some("https://github.com/sst/opencode/releases"),
        "antigravity" => Some("https://antigravity.google/docs/changelog"),
        _ => None,
    }
}
