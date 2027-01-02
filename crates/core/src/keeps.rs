//! The agent's kept lines, `brigadier keep` [D87; rev 2 §4.3]: goal changes and decisions it keeps
//! whole for good. Each op is a `kept` NOTE in the log; the list is their replay, a fork's inherited
//! ones first, so a line keeps its id through forks and drops with the turns a rewind takes.

use crate::handoff::estimate::tokens;
use serde_json::Value;
use std::path::Path;

/// The most a line, and the whole list, may hold, in estimated tokens. Past them a new line is
/// refused with the usage, never dropped silently.
pub const LINE: usize = 100;
pub const ALL: usize = 6_000;

/// One kept line: its immutable id, its words, when they were written (ms; 0 unknown), and the
/// user's newest message then (`<session>#<n>`; empty on an old line).
pub struct Line {
    pub id: String,
    pub text: String,
    pub ts: u64,
    pub from: String,
}

fn apply(list: &mut Vec<Line>, item: &Value) {
    if item["kind"] != "note" || item["event"] != "kept" {
        return;
    }
    let (id, text, ts, from) = (
        item["id"].as_str().unwrap_or(""),
        item["text"].as_str().unwrap_or(""),
        item["ts"].as_u64().unwrap_or(0),
        item["from"].as_str().unwrap_or(""),
    );
    match item["op"].as_str() {
        Some("add") => list.push(Line {
            id: id.into(),
            text: text.into(),
            ts,
            from: from.into(),
        }),
        Some("replace") => {
            if let Some(l) = list.iter_mut().find(|l| l.id == id) {
                (l.text, l.ts, l.from) = (text.into(), ts, from.into());
            }
        }
        Some("drop") => list.retain(|l| l.id != id),
        _ => {}
    }
}

/// The list as it stands: a fork's past's ops first, then what still stands of the log.
pub fn list(dir: &Path) -> Vec<Line> {
    let mut list = vec![];
    for (_, item) in crate::fork::before(dir).unwrap_or_default() {
        apply(&mut list, &item);
    }
    let _ = crate::rewind::read_said(dir, |item| apply(&mut list, item));
    list
}

/// The user's newest message in session `me`, an answer to a card included, as `<session>#<n>`.
pub fn newest(dir: &Path, me: &str) -> Option<String> {
    let withdrawn = crate::handoff::records::withdrawn(dir).ok()?;
    let mut found = None;
    let _ = crate::archive::each(dir, |item, at| {
        if item["kind"] == "input"
            && !withdrawn.ats.contains(&at)
            && let Some(e) = crate::archive::entry(dir, item, at)
            && e.from == "user"
            && e.who.is_empty()
        {
            found = Some(format!("{me}#{}", e.at));
        }
    });
    found
}

/// Why `text` can't go in as a new line, or in place of line `replacing`: past a limit.
pub fn refused(list: &[Line], replacing: Option<&str>, text: &str) -> Option<String> {
    if text.trim().is_empty() {
        return Some("a kept line can't be empty".into());
    }
    let n = tokens(text);
    if n > LINE {
        return Some(format!(
            "a kept line holds at most {LINE} estimated tokens; this one is {n}: shorten it"
        ));
    }
    let others = list.iter().filter(|l| Some(l.id.as_str()) != replacing);
    let sum: usize = others.map(|l| tokens(&l.text)).sum();
    (sum + n > ALL).then(|| {
        format!("the kept list would pass its token limit ({sum}/{ALL} in use; this line adds {n}): drop or shorten a line first")
    })
}
