//! What the worker that draws a set does now, for its row and card.

use super::pages::alike;
use brigadier_core::board::Board;
use brigadier_core::fold::Fold;
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::path::Path;
use std::{fs, time::UNIX_EPOCH};

/// No call for this long, and its worker is past reading.
const THOUGHT: u64 = 15_000;

/// A design's file name, as the guide has it: "Waiting for you" is `waiting-for-you`.
pub(super) fn slug(name: &str) -> String {
    let words = name.split(|c: char| !c.is_alphanumeric());
    let words: Vec<String> = words
        .filter(|w| !w.is_empty())
        .map(str::to_lowercase)
        .collect();
    words.join("-")
}

/// What worker `wid`, folded as `f`, does now on the round it draws: `reading`, `drawing`,
/// `changing` (an earlier design), `improving` (one that can be seen) or `checking`, and which
/// design where that's known. From its calls and files, never its words, so it stays true while it
/// thinks or writes with no call at work.
pub(crate) fn step(b: &Board, wid: &str, f: &Fold) -> Option<Value> {
    let b = b.having(wid)?;
    let r = b.going()?;
    let its = || b.round_designs(r.round).filter(|f| f.state == "drawing");
    let looks = f.calls.iter().rev().find_map(|c| {
        let said = format!("{}{}", c["command"], c["input"]);
        ["mockup look", "mockup show"]
            .iter()
            .any(|v| said.contains(v))
            .then_some(said)
    });
    let last = newest(Path::new(&b.folder)).filter(|(at, _)| *at > r.at);
    let seen = || its().filter(|f| f.seen());
    let unseen = |n: &&String| !n.is_empty() && !seen().any(|f| alike(&f.name, n));
    let next = its().map(|f| &f.name).find(unseen);
    // Its last file is a design's that no look has passed as it is now.
    let looked = seen().map(|f| f.at).max().unwrap_or(0);
    let open = last.as_ref().filter(|(at, _)| *at > looked);
    let known = || its().chain(b.designs()).map(|f| &f.name);
    let at_work = open.and_then(|(_, stem)| known().find(|n| slug(n) == *stem));
    let quiet = (f.turn.as_ref()).is_some_and(|t| {
        t.tools.is_empty() && t.tools_since > 0 && now_ms() > t.tools_since + THOUGHT
    });
    let left = its().any(|f| !f.seen());
    let (kind, name) = if let Some(said) = looks {
        let named = known().filter(|n| said.contains(&format!("{}.html", slug(n))));
        let named = named.max_by_key(|n| n.len());
        ("checking", named.or(at_work))
    } else if last.is_none() && !quiet && !b.folder.is_empty() {
        ("reading", None)
    } else if at_work.is_none() && open.is_none() && !left {
        ("checking", None)
    } else if at_work.is_some_and(|n| seen().any(|f| alike(&f.name, n))) {
        ("improving", at_work)
    } else if at_work.is_none() && !left {
        ("improving", None)
    } else {
        let name = at_work.or(next);
        let from = |n: &String| its().any(|f| f.from.is_some() && alike(&f.name, n));
        let again = name.is_some_and(from);
        (if again { "changing" } else { "drawing" }, name)
    };
    Some(json!({"kind": kind, "name": name}))
}

/// The newest thing in the folder a set is drawn in: when it changed (ms), and its name without
/// its extension.
fn newest(folder: &Path) -> Option<(u64, String)> {
    let at = |e: fs::DirEntry| {
        let at = e.metadata().ok()?.modified().ok()?;
        let at = at.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64;
        Some((at, e.path().file_stem()?.to_str()?.to_lowercase()))
    };
    fs::read_dir(folder).ok()?.flatten().filter_map(at).max()
}
