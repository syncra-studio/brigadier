//! What Brigadier's own reviews are told, whatever agent runs them.

/// Every review's stance, in plain factual words: hunt for what breaks it, without assuming it's
/// wrong, which rewards invented findings [D13]; "Try to break it" went, as OpenAI's filter refused
/// Codex reviewers on such words (research/review §2).
pub const ADVERSE: &str = "Look for the inputs, states and paths that make it fail, and for what it breaks elsewhere. Report only what you confirmed in the code, not from memory.";
