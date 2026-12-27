//! Where everything else is [repo-merge D85; §2.7]: every conversation of the session, the user's
//! every message, search, and any record whole, each one `brigadier` command away.

use super::Past;
use super::records::key;
use super::text::{clock, span};

/// Every record, the answers too, oldest first: `past()` keeps them apart from the entries.
fn all(p: &Past) -> Vec<&str> {
    let mut all: Vec<&str> = (p.entries.iter().map(|e| e.at.as_str()))
        .chain(p.answers.iter().map(|a| a.0.as_str()))
        .collect();
    all.sort_by_key(|at| key(at));
    all
}

/// Each conversation's start and how it began, as the section numbers them.
pub(super) fn conversations(p: &Past) -> Vec<(String, String)> {
    let mut starts = p.starts.clone();
    if let Some(&first) = all(p).first()
        && starts.first().is_none_or(|s| key(&s.0) > key(first))
    {
        starts.insert(0, (first.into(), "the first".into()));
    }
    starts.extend(p.compactions.iter().cloned());
    starts.sort_by_key(|s| key(&s.0));
    starts
}

/// When the last to-do list was written and in which conversation: a stale list reads as stale.
pub(super) fn written(p: &Past) -> String {
    p.plan.as_ref().map_or(String::new(), |(at, ts)| {
        let all = conversations(p);
        let n = (all.iter()).filter(|s| key(&s.0) <= key(at)).count();
        let (when, ago) = (clock(*ts, p.end), span(p.end.saturating_sub(*ts)));
        let of = format!("conversation {} of {}", n.max(1), all.len());
        format!(" at {when}, in {of}, {ago} before the old conversation ended")
    })
}

/// The user's own words, their answers too, as `--user` reads them, oldest first.
pub(super) fn user(p: &Past) -> Vec<&str> {
    let mut user: Vec<&str> = (p.entries.iter().filter(|e| e.from == "user"))
        .map(|e| e.at.as_str())
        .chain((p.answers.iter().filter(|a| a.2.is_empty())).map(|a| a.0.as_str()))
        .collect();
    user.sort_by_key(|at| key(at));
    user
}

/// `listed`: the conversations named one by one; older ones share a range line.
pub(super) fn section(id: &str, p: &Past, listed: usize) -> String {
    let all = all(p);
    let (Some(&first), Some(&end)) = (all.first(), all.last()) else {
        return String::new();
    };
    let read = |a: &str, b: &str| format!("`brigadier read {id}#{a} --to {b}`");
    let starts = conversations(p);
    // Each conversation runs from its start to the last entry before the next one's.
    let last_before = |at: &str, next: Option<&(String, String)>| {
        let next = next.map(|n| key(&n.0));
        (all.iter().rev())
            .find(|e| next.is_none_or(|n| key(e) < n) && key(e) >= key(at))
            .map_or(at.to_string(), |e| e.to_string())
    };
    let lines: Vec<String> = (starts.iter().enumerate())
        .filter_map(|(k, (at, how))| {
            let next = starts.get(k + 1);
            // Its first record: a compaction's own frame is none, so no read opens it.
            let from = (all.iter())
                .find(|e| key(e) >= key(at) && next.is_none_or(|n| key(e) < key(&n.0)))?;
            let just = if next.is_none() {
                ", the one that just ended"
            } else {
                ""
            };
            let to = last_before(at, next);
            let read = read(from, &to);
            Some(format!("- conversation {}{just}, {how}: {read}\n", k + 1))
        })
        .collect();
    let older = lines.len().saturating_sub(listed);
    let mut out = String::from("\n## Where everything else is\n");
    if older > 0 {
        let to = last_before(first, starts.get(older));
        let label = if older == 1 {
            "conversation 1".into()
        } else {
            format!("conversations 1–{older}")
        };
        out += &format!("- {label}: {}\n", read(first, &to));
    }
    out += &lines[older..].concat();
    let user = user(p);
    if let (Some(a), Some(b)) = (user.first(), user.last()) {
        out += &format!(
            "- every message of the user's, whole: `brigadier read {id}#{a} --to {b} --user`\n"
        );
    }
    out += &format!(
        "- everything from {id}#{first} to {id}#{end}: `brigadier search \"<words>\" --in {id}` finds it\n- any record whole, a step's input or output uncut: `brigadier read {id}#<n> --raw` writes it to a file\n"
    );
    out
}
