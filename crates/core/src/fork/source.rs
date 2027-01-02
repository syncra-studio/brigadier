//! What a fork keeps of its source: the items that stood at the end of the answer, those the
//! source kept of the chat it was forked from itself first. Nothing later is there to read.

use super::record;
use crate::fold::Fold;
use crate::{archive, write_atomic};
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;
use std::{fs, io};

/// The source's past, normalised items, one per line. The fork's rows never show it.
const KEPT: &str = "past.jsonl";
/// The same in older versions' forks, which show it as rows of their own [D35].
const COPY: &str = "inherited.jsonl";

/// A fork's past, oldest first, each item with its line: the `n` in the reference `i<n>`.
pub fn before(dir: &Path) -> io::Result<Vec<(u64, Value)>> {
    let kept = dir.join(KEPT);
    let text = match kept.exists() {
        true => fs::read_to_string(kept)?,
        false => fs::read_to_string(dir.join(COPY)).unwrap_or_default(),
    };
    Ok((text.lines().enumerate())
        .filter_map(|(n, l)| Some((n as u64, serde_json::from_str(l).ok()?)))
        .collect())
}

/// Whether its rows hold its source's, as an older version's fork's do.
pub fn copied(dir: &Path) -> bool {
    dir.join(COPY).exists()
}

/// An older version's inherited copy, the rows it shows; empty for any other session.
pub fn inherited(dir: &Path) -> Vec<Value> {
    if !copied(dir) {
        return vec![];
    }
    let past = before(dir).unwrap_or_default();
    past.into_iter().map(|(_, item)| item).collect()
}

/// How many of `items` turn `at`'s answer ends after, and the messages still waiting then. A turn
/// its agent started is named by its item's count in its own log, so each item counts as it did
/// there, and each log starts over.
fn end(items: &[Value], at: &str) -> Option<(usize, Vec<String>)> {
    let (mut f, mut found) = (Fold::default(), None);
    for (i, item) in items.iter().enumerate() {
        // It may stand before where it was logged, and starts or ends no turn.
        if item["event"] == "overnight" {
            continue;
        }
        if let Some(n) = item["n"].as_u64() {
            if n < f.items {
                f = Fold::default();
            }
            f.items = n;
        }
        let had = f.boundaries.len();
        f.push(item);
        let mut new = f.boundaries.iter().skip(had);
        if new.any(|b| b.cid == at && b.origin != "fork") {
            // The next message may be what ended it, and that comes after the answer.
            let to = i + usize::from(item["kind"] != "input");
            found = Some((to, f.turns().filter_map(|t| t.cid.clone()).collect()));
        }
    }
    found
}

/// Keeps session `src`'s past up to turn `at`'s answer in the fork's folder, and returns it. No end
/// found is an error, never the whole chat.
pub(super) fn keep(src: &Path, fork: &Path, at: &str) -> io::Result<Vec<Value>> {
    let mut past: Vec<Value> = before(src)?.into_iter().map(|(_, item)| item).collect();
    let held = past.len();
    let mut own = vec![];
    crate::rewind::read_active(src, |item| own.push(item.clone()))?;
    let waiting = if let Some((to, waiting)) = end(&own, at) {
        let frame = |i: &Value| i["f"].as_u64().unwrap_or(0);
        let place = |i: &Value| archive::place(i, &archive::at(i)).1;
        // A night's decision made by then may be logged later: it goes in its place [§8].
        let late = own.split_off(to);
        let last = own.last().map_or(0, frame);
        own.extend((late.into_iter()).filter(|i| place(i) < frame(i) && place(i) <= last));
        own.sort_by_key(place);
        past.append(&mut own);
        waiting
    } else if record(src).is_some_and(|r| r["at"] == at) {
        // The answer `src` was forked at itself: all it kept.
        vec![]
    } else {
        let (to, waiting) = end(&past, at)
            .ok_or_else(|| io::Error::other("the end of this answer isn't in the chat's record"))?;
        past.truncate(to);
        waiting
    };
    // One that waited for the turn's end is the next turn's.
    let waits = |i: &Value| i["kind"] == "input" && waiting.iter().any(|c| i["cid"] == c.as_str());
    let (ats, mut past): (Vec<String>, Vec<Value>) = (past.into_iter().enumerate())
        .filter(|(_, item)| !waits(item))
        .map(|(n, item)| match n < held {
            true => (format!("i{n}"), item),
            false => (archive::at(&item), item),
        })
        .unzip();
    // A kept line's message is named by its copy here, which outlives the source.
    let id = |dir: &Path| {
        dir.file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned()
    };
    let (from, to) = (format!("{}#", id(src)), id(fork));
    let inputs: HashMap<String, usize> = (ats.into_iter().enumerate())
        .filter(|(n, _)| past[*n]["kind"] == "input")
        .map(|(n, at)| (at, n))
        .collect();
    for item in past.iter_mut().filter(|i| i["event"] == "kept") {
        let at = item["from"].as_str().and_then(|r| r.strip_prefix(&from));
        if let Some(at) = at {
            let here = inputs.get(at).map(|n| format!("{to}#i{n}"));
            item["from"] = here.into();
        }
    }
    let lines: String = past.iter().map(|item| format!("{item}\n")).collect();
    write_atomic(&fork.join(KEPT), lines.as_bytes())?;
    Ok(past)
}
