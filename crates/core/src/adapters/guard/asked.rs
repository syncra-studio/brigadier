//! An agent's `--asked`: the user's own words, quoted, for what Brigadier keeps for the user to ask
//! [D21]. Brigadier can't judge intent; each refusal says when to use it, in these words.

use crate::archive::{quoted, user_said};
use std::path::Path;

/// What an `--asked` quotes, as every refusal that takes one says it.
pub const QUOTE: &str = "in quotes, three or more words in a row copied from their message, or from a question card they said yes to";
/// The start of a refusal whose `--asked` quoted something else.
pub const NOT_QUOTED: &str = "Those aren't three or more words the user wrote in this session. ";

/// Whether `quote` is three or more words in a row the user wrote in session `dir`, or of a
/// question card they said yes to.
pub fn user_asked(dir: &Path, quote: &str) -> bool {
    quoted(&[user_said(dir), confirmed_questions(dir)].concat(), quote)
}

/// Question card prompt texts that the human user affirmatively answered in session `dir`
/// (excluding Overnight, parent, or reviewer auto-answers).
pub fn confirmed_questions(dir: &Path) -> Vec<String> {
    let mut cards = std::collections::HashMap::<String, Vec<String>>::new();
    let mut confirmed = vec![];
    let _ = crate::rewind::read_active(dir, |i| {
        if i["kind"] == "question"
            && let Some(id) = i["id"].as_str()
        {
            let mut texts: Vec<String> = (i["request"]["items"].as_array().into_iter().flatten())
                .filter_map(|q| q["text"].as_str().map(str::to_lowercase))
                .collect();
            if texts.is_empty() {
                let t = i["text"].as_str().unwrap_or("");
                if !t.is_empty() {
                    texts.push(t.to_lowercase());
                }
            }
            cards.insert(id.into(), texts);
        } else if i["kind"] == "input"
            && i["origin"] == "user"
            && i["control"]["kind"] == "answer"
            && i["control"]["by"].is_null()
            && let Some(req) = i["control"]["request"].as_str()
            && let Some(prompts) = cards.get(req)
        {
            if let Some(reply) = i["control"]["reply"].as_str() {
                if affirmative(reply) {
                    confirmed.extend(prompts.iter().cloned());
                }
            } else if let Some(answers) = i["control"]["answers"].as_array() {
                for (prompt, ans) in prompts.iter().zip(answers.iter()) {
                    if ans.as_str().is_some_and(affirmative) {
                        confirmed.push(prompt.clone());
                    }
                }
            }
        }
    });
    confirmed
}

/// Whether a user's answer to a question card clearly approves the proposed action.
fn affirmative(answer: &str) -> bool {
    let toks: Vec<String> = (answer.split(|c: char| !c.is_alphanumeric()))
        .filter(|t| !t.is_empty())
        .map(str::to_lowercase)
        .collect();
    let first = toks.first().map(String::as_str).unwrap_or("");
    let second = toks.get(1).map(String::as_str).unwrap_or("");
    matches!(
        first,
        "yes"
            | "yeah"
            | "yep"
            | "yup"
            | "sure"
            | "ok"
            | "okay"
            | "confirm"
            | "confirmed"
            | "approved"
            | "approve"
            | "allow"
            | "proceed"
            | "agreed"
            | "agree"
    ) || matches!(
        (first, second),
        ("go", "ahead") | ("do", "it") | ("sounds", "good") | ("please", "do") | ("go", "for")
    )
}
