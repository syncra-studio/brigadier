//! What a fork keeps of its source: the source's own log, cut off at the answer, so nothing later
//! is there to read, and what that source kept of the chat it was forked from itself.

use super::{RECORD, record};
use crate::archive;
use crate::fold::Fold;
use brigadier_frames::log::Reader;
use serde_json::Value;
use std::path::Path;
use std::{fs, io};

/// The source's thread up to the answer, normalised items, one per line [D35]: older versions'
/// forks hold it, and show it as rows of their own.
const COPY: &str = "inherited.jsonl";
/// The folder of what a fork keeps of its source.
const KEPT: &str = "source";

type Item = ((u8, u64), Value);

fn copy(dir: &Path) -> impl Iterator<Item = (u64, Value)> {
    let text = fs::read_to_string(dir.join(COPY)).unwrap_or_default();
    let lines: Vec<_> = (text.lines().enumerate())
        .filter_map(|(n, l)| Some((n as u64, serde_json::from_str(l).ok()?)))
        .collect();
    lines.into_iter()
}

/// An older version's inherited copy, the rows it shows; empty for any other session.
pub fn inherited(dir: &Path) -> Vec<Value> {
    copy(dir).map(|(_, item)| item).collect()
}

/// Whether its rows hold its source's, as an older version's fork's do.
pub fn copied(dir: &Path) -> bool {
    dir.join(COPY).exists()
}

/// Everything that stands in session `dir`, each at its place, oldest first.
fn all(dir: &Path) -> io::Result<Vec<Item>> {
    let mut all = vec![];
    archive::each(dir, |item, at| {
        all.push((archive::place(item, &at), item.clone()))
    })?;
    all.sort_by_key(|i| i.0);
    Ok(all)
}

/// A fork's past, the source's items up to the answer, oldest first, each with its `n` in the
/// reference `i<n>`: a source's own inherited ones keep theirs, its own frames count on after them.
pub fn before(dir: &Path) -> io::Result<Vec<(u64, Value)>> {
    let Some(to) = record(dir).and_then(|r| r["to"].as_str().map(String::from)) else {
        return Ok(copy(dir).collect());
    };
    let mut items = all(&dir.join(KEPT))?;
    let to = archive::place(&Value::Null, &to);
    items.retain(|i| i.0 <= to);
    let theirs = items.iter().rev().find(|i| i.0.0 == 0);
    let from = theirs.map_or(0, |i| i.0.1 + 1);
    let n = |(own, n): (u8, u64)| if own == 0 { n } else { from + n };
    Ok(items.into_iter().map(|(at, i)| (n(at), i)).collect())
}

/// Where turn `at`'s answer ends in `items`: the item that ended its turn.
fn end(items: &[Item], at: &str) -> Option<(u8, u64)> {
    let (mut f, mut last) = (Fold::default(), None);
    for (place, item) in items {
        let had = f.boundaries.len();
        f.push(item);
        let mut new = f.boundaries.iter().skip(had);
        if new.any(|b| b.cid == at && b.origin != "fork") {
            // The next message may be what ended it, and that comes after the answer.
            return Some(*place).filter(|_| item["kind"] != "input").or(last);
        }
        last = Some(*place);
    }
    None
}

/// Puts session `src`'s past up to turn `at`'s answer in the fork's folder; the reference it ends
/// at, for the fork's record, and its items. No end found is an error, never the whole chat.
pub(super) fn keep(src: &Path, fork: &Path, at: &str) -> io::Result<(String, Vec<Value>)> {
    let mut items = all(src)?;
    let to = end(&items, at)
        .ok_or_else(|| io::Error::other("the end of this answer isn't in the chat's record"))?;
    items.retain(|i| i.0 <= to);
    let kept = fork.join(KEPT);
    fs::create_dir_all(&kept)?;
    // A decision made in that turn may be logged after it: the log goes on to that frame.
    let own = items.iter().filter(|i| i.0.0 == 1);
    let log = kept.join("log");
    match own.filter_map(|i| i.1["f"].as_u64()).max() {
        Some(last) => {
            fs::copy(src.join("log"), &log)?;
            let mut reader = Reader::open(&log, 0, 0)?;
            while reader.seq <= last && reader.next_with(|_| false)?.is_some() {}
            fs::OpenOptions::new()
                .write(true)
                .open(&log)?
                .set_len(reader.pos)?;
        }
        None => fs::write(&log, b"")?,
    }
    // What the source kept of its own source, all the way back.
    let (mut from, mut into) = (src.to_path_buf(), kept);
    loop {
        for name in [RECORD, COPY, "log"] {
            if from.join(name).exists() && !into.join(name).exists() {
                fs::copy(from.join(name), into.join(name))?;
            }
        }
        (from, into) = (from.join(KEPT), into.join(KEPT));
        if !from.exists() {
            break;
        }
        fs::create_dir_all(&into)?;
    }
    let to = match to {
        (0, n) => format!("i{n}"),
        (_, n) => n.to_string(),
    };
    Ok((to, items.into_iter().map(|i| i.1).collect()))
}
