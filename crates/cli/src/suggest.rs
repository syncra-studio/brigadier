//! `brigadier suggest`: up to three short replies the user can send with one press, under the answer
//! the running turn ends on.

use brigadier_core::{self as core, draw::line};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

pub(super) const HELP: &str = "brigadier suggest \"<reply>\" [\"<reply>\"] [\"<reply>\"]\n\nPuts up to three short replies under the answer this turn ends on; one press sends one as the user's message. Run it just before your last reply, and don't mention it there. Again in the same turn, it takes the place of the first.\n\nMost answers need none. Suggest only a next step the user likely wants and gains from now, in their own words, as they would type it (\"Fix the other two as well\"). Never to push a feature or more work, never \"Thanks\" or \"Tell me more\", and never what a question or a form in this chat already asks. Workers, scheduled runs and Overnight can't.";
const MOST: usize = 3;
const MOST_CHARS: usize = 80;

pub(super) fn agent(data: &Path, id: &str, args: &[String]) -> Value {
    let said = args.iter().filter(|a| *a != "--json");
    if args.iter().any(|a| a == "--help") {
        return json!({"ok": true, "text": HELP});
    }
    if said.clone().next().is_none() {
        let why = crate::agent::form::taught("Give one to three replies.", HELP, &["suggest"]);
        return json!({"ok": false, "error": why});
    }
    match suggest(data, id, said) {
        Ok(text) => json!({"ok": true, "text": text}),
        Err(e) => json!({"ok": false, "error": e.to_string()}),
    }
}

fn suggest<'a>(
    data: &Path,
    id: &str,
    said: impl Iterator<Item = &'a String>,
) -> io::Result<&'static str> {
    let wrong = |why: &str| Err(io::Error::other(why.to_string()));
    let mut replies: Vec<String> = vec![];
    for reply in said {
        // One past the most, so a longer one is refused, never cut.
        let reply = line(reply, MOST_CHARS + 1);
        if reply.chars().count() > MOST_CHARS {
            return wrong("Each reply is one short sentence, 80 characters at most.");
        }
        // A press sends words, never a command.
        if reply.is_empty() || reply.starts_with(['-', '/', '!']) {
            return wrong("Each reply is plain words, as the user would type them.");
        }
        if !replies.contains(&reply) {
            replies.push(reply);
        }
    }
    if replies.len() > MOST {
        return wrong("Three replies at most: keep the most useful.");
    }
    let spec = core::load(data, id)?;
    if spec.naked || spec.opts.contains_key("schedule") || core::overnight::load(&spec.dir).on() {
        return wrong("Workers, scheduled runs and Overnight suggest no replies. Go on without.");
    }
    super::draw::note(data, &spec, "suggest", |thread| {
        let turn = super::draw::turn(thread)
            .map_err(|_| io::Error::other("Suggested replies need a running turn."))?;
        Ok(Some(json!({"turn": turn, "replies": replies})))
    })?;
    Ok("They show under your answer once this turn ends. Don't mention them.")
}
