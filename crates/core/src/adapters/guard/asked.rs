//! An agent's `--asked`: the user's own words, quoted, for what Brigadier keeps for the user to ask
//! [D21]. The one check of it and the one text on it, for every refusal: a flag of a `brigadier`
//! command, or a comment at the end of any other. Brigadier can't judge intent; the refusal says
//! when to use it.

use crate::archive::{each, plain};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// How `--asked` goes in: a shell command's, a `brigadier` command's, an MCP tool's.
pub const SHELL: &str = "end the command with `# --asked`";
pub const FLAG: &str = "add `--asked`";
pub const TOOL: &str = "do it in the shell instead, ending the command with `# --asked`";
/// The start of a refusal whose `--asked` quoted something else.
pub const NOT_QUOTED: &str = "What `--asked` quotes isn't three or more words the user wrote in this chat, or in the chat you're a worker of, nor all of a two-word message, sentence or line of theirs that names something. For a sentence after a full stop, quote the word before it too. ";

/// The way through a refusal of `what`: `--asked`, which goes in as `add` says.
pub fn way(what: &str, add: &str) -> String {
    format!(
        "Only if the user asked for {what}, {add} and, in quotes, three or more words in a row copied from their message, or all of a two-word message, sentence or line (a worker's lead's chat counts too), or from a question card they said yes to. On a card, name that option \"Yes, …\": another name doesn't count as a yes."
    )
}

/// `why` and the way through it; None where one of `quotes` is the user's, in session `dir`.
pub fn unless(why: &str, quotes: &[String], add: &str, dir: Option<&Path>) -> Option<String> {
    if dir.is_some_and(|d| quotes.iter().any(|q| user_asked(d, q))) {
        return None;
    }
    let wrong = if quotes.is_empty() { "" } else { NOT_QUOTED };
    Some(format!("{wrong}{why} {}", way("this", add)))
}

/// What a shell line quotes after each `--asked`, up to its closing quote, as a wrapper may follow
/// it (Claude's `eval '…' < /dev/null && …`); its quotes back from a quoted wrapper's own.
pub fn quotes(line: &str) -> Vec<String> {
    let line = (line.replace(r"'\''", "'"))
        .replace("'\"'\"'", "'")
        .replace("\\\"", "\"");
    (line.split("--asked").skip(1))
        .map(|q| {
            let q = q.lines().next().unwrap_or("");
            let q = q.trim_start_matches([' ', '=']);
            let ends = [('"', '"'), ('\'', '\''), ('\u{201c}', '\u{201d}')];
            let inside =
                (ends.iter()).find_map(|(open, end)| q.strip_prefix(*open)?.split(*end).next());
            inside.unwrap_or(q).into()
        })
        .collect()
}

/// Whether `quote` is the user's own (`quoted`) in session `dir`, or of a question card they said yes
/// to; in a worker's, in the chats it works under too. What the lead wrote its worker isn't the user's.
pub fn user_asked(dir: &Path, quote: &str) -> bool {
    let over = |d: &PathBuf| {
        let link = std::fs::read(d.join("worker.json")).ok()?;
        let link: Value = serde_json::from_slice(&link).ok()?;
        Some(d.with_file_name(link["parent"].as_str()?))
    };
    (std::iter::successors(Some(dir.to_path_buf()), over).take(8))
        .any(|d| quoted(&[said(&d, false), confirmed_questions(&d)].concat(), quote))
}

/// Words that name nothing, so a two-word quote with one of them ("do it", "yes sure") is no ask.
const BARE: &str = "yes yeah yep yup no not dont sure ok okay go ahead on do did it its this that \
    thats them these those one all sounds looks good great nice fine perfect cool right correct thanks \
    thank you continue proceed confirm confirmed approve approved agree agreed now again next keep going \
    carry and so then just";
/// Words that ask but name nothing: the other word must ("try playwright", never "please try").
const ASKING: [&str; 2] = ["try", "please"];

/// Whether `quote` is three or more words in a row of one of `said`, case, punctuation and
/// apostrophes aside: "drive it yourself" in "Drive it, yourself!"; or the two words that are all of
/// one, or of a line or sentence of it, and name something: "kill chrome" in "Kill Chrome.", never in
/// "don't kill chrome", nor after a full stop on its line, which may be an abbreviation's ("e.g.").
/// shortcut: `BARE` is English; upgrade if another language's "yes, sure" is ever quoted as an ask.
pub fn quoted(said: &[String], quote: &str) -> bool {
    let words = |t: &str| -> Vec<String> {
        let t = t.to_lowercase().replace(['\'', '\u{2019}', '\u{2018}'], "");
        (t.split(|c: char| !c.is_alphanumeric()))
            .filter(|w| !w.is_empty())
            .map(String::from)
            .collect()
    };
    let q = words(quote);
    match q.len() {
        0 | 1 => false,
        2 if q.iter().any(|w| BARE.split(' ').any(|b| b == w))
            || q.iter().all(|w| ASKING.contains(&w.as_str())) =>
        {
            false
        }
        2 => (said.iter().flat_map(|t| t.lines())).any(|line| {
            // A sentence ends at its mark and a space: the dot in `app.rs` ends none.
            (line.split("! ").flat_map(|p| p.split("? ")))
                .any(|p| p.split(". ").next().is_some_and(|first| words(first) == q))
        }),
        n => said.iter().any(|t| words(t).windows(n).any(|w| w == q)),
    }
}

/// `item`'s answer to a card, if the user gave it themselves: not the night, a parent or a reviewer.
fn answer(item: &Value) -> Option<&Value> {
    let theirs = item["kind"] == "input" && item["origin"] == "user" || item["kind"] == "resolved";
    let c = &item["control"];
    (theirs && c["kind"] == "answer" && c["by"].is_null()).then_some(c)
}

/// The words of each question card that the user themselves said yes to in session `dir`.
pub fn confirmed_questions(dir: &Path) -> Vec<String> {
    let mut cards = HashMap::<String, Vec<String>>::new();
    let mut confirmed = vec![];
    let _ = each(dir, |i, _| {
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
        } else if let Some(c) = answer(i)
            && let Some(prompts) = c["request"].as_str().and_then(|r| cards.get(r))
        {
            if let Some(reply) = c["reply"].as_str() {
                if affirmative(reply) {
                    confirmed.extend(prompts.iter().cloned());
                }
            } else if let Some(answers) = c["answers"].as_array() {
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

/// `said` with their picks, as `plain` text.
pub fn user_said(dir: &Path) -> Vec<String> {
    said(dir, true).iter().map(|t| plain(t)).collect()
}

/// What the user wrote themselves in session `dir`, line by line as they did: their messages and the
/// answers they typed, never one given for them (`control.by`). With `picks`, the card options they
/// picked too: what they chose, in an agent's words.
pub fn said(dir: &Path, picks: bool) -> Vec<String> {
    let key = |t: &str| {
        let t = t.to_lowercase().replace("(recommended)", "");
        (t.split(|c: char| !c.is_alphanumeric()))
            .filter(|w| !w.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    };
    let mut labels = HashMap::<String, Vec<String>>::new();
    let mut all = vec![];
    let _ = each(dir, |i, _| {
        if i["kind"] == "question"
            && let Some(id) = i["id"].as_str()
        {
            let opts = (i["request"]["items"].as_array().into_iter().flatten())
                .flat_map(|q| q["options"].as_array().into_iter().flatten())
                .filter_map(|o| o["label"].as_str().map(key));
            labels.insert(id.into(), opts.collect());
        } else if let Some(c) = answer(i) {
            // One with files names them and what it quotes: only its draft's typed words count.
            let whole = (c["answers"].as_array().into_iter().flatten().enumerate())
                .filter(|(at, _)| c["files"][*at].is_null())
                .map(|(_, a)| a)
                .chain(i["parts"].is_null().then_some(&c["reply"]));
            let given =
                (whole.filter_map(Value::as_str).map(String::from)).chain(typed(&i["parts"]));
            let picked = labels.get(c["request"].as_str().unwrap_or(""));
            all.extend(
                given
                    // Several picked on one card come joined with ", ".
                    .filter(|t| {
                        picks
                            || !picked.is_some_and(|p| {
                                p.contains(&key(t)) || t.split(", ").all(|o| p.contains(&key(o)))
                            })
                    }),
            );
        } else if i["kind"] == "input" && i["origin"] == "user" && i["control"]["by"].is_null() {
            all.extend(message(i).iter().map(|t| {
                // A line they quote is another's.
                let own = t.lines().filter(|l| !l.trim_start().starts_with("> "));
                own.collect::<Vec<_>>().join("\n")
            }));
        }
    });
    all
}

/// The words the user typed in a message: none for one Brigadier or an agent wrote for them (a
/// shell line's output, a hand-off, a drawing's answer, an agent's schedule, a late one's notice).
fn message(item: &Value) -> Vec<String> {
    let parts = &item["parts"];
    let made = parts["shell"].is_string()
        || parts["handoff"] == true
        || parts["by"] == "agent"
        || crate::answer::is(parts)
        || (item["cid"].as_str()).is_some_and(|c| c.starts_with("late"));
    match parts["parts"].is_array() {
        _ if made => vec![],
        true => typed(parts),
        false => vec![item["text"].as_str().unwrap_or("").into()],
    }
}

/// A draft's typed words, a command or skill they picked in their place, and those on its picks and
/// design comments: no quote's, paste's, file's or chat title's.
fn typed(draft: &Value) -> Vec<String> {
    let mut all = vec![String::new()];
    for p in draft["parts"].as_array().into_iter().flatten() {
        let own = match p["kind"].as_str() {
            None => p.as_str(),
            Some("command") => p["label"].as_str(),
            Some(kind) => {
                let own = &p[if kind == "pick" { "note" } else { "text" }];
                let own = own.as_str().filter(|_| matches!(kind, "pick" | "design"));
                all.extend([own.unwrap_or("").into(), String::new()]);
                continue;
            }
        };
        if let Some(last) = all.last_mut() {
            last.push_str(own.unwrap_or(""));
        }
    }
    all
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
