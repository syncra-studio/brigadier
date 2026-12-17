//! A notes folder's list, as the notes column shows it [D913]: pinned first, then the newest, each
//! with its first line under its name; with words typed, the notes holding every one of them
//! anywhere in their text, with the line around the first [D921].

use super::{check_id, images, moved, named, plain, short, split, title};
use crate::remove;
use brigadier_core as core;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

/// Proposed: how much of a matched line the list shows on each side of the match.
const AROUND: usize = 40;
/// Cap on cached searchable text per note (larger notes read from disk only when searching).
const MAX_CACHED_TEXT: u64 = 256 * 1024;
/// Cap on total cached note metadata entries across all directories.
const CACHE_CAP: usize = 2000;

#[derive(Clone)]
struct CachedNote {
    mtime: Option<SystemTime>,
    len: u64,
    at: u64,
    title: String,
    from: String,
    whole: String,
    head: String,
    preview: String,
    searchable: Option<String>,
}

static CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedNote>>> = OnceLock::new();

fn cache() -> &'static Mutex<HashMap<PathBuf, CachedNote>> {
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Drops any cached metadata for `path` after a write, rename or delete.
pub(super) fn invalidate(path: &Path) {
    if let Ok(mut map) = cache().lock() {
        map.remove(path);
    }
}

fn load_cached(path: &Path) -> Option<CachedNote> {
    let meta = fs::metadata(path).ok()?;
    let mtime = meta.modified().ok();
    let len = meta.len();
    if mtime.is_some()
        && let Ok(map) = cache().lock()
        && let Some(hit) = map.get(path)
        && hit.mtime == mtime
        && hit.len == len
    {
        return Some(hit.clone());
    }
    let text = fs::read_to_string(path).unwrap_or_default();
    let at = mtime
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64);
    let whole = title(&text);
    let name = short(&text);
    let shown = preview(&text, &whole);
    let head = split(&text).0.to_string();
    let from = match named(&head).is_empty() && name != whole {
        true => name.trim_end_matches('…').to_string(),
        false => whole.clone(),
    };
    let searchable = (len <= MAX_CACHED_TEXT).then(|| images::words(&text, true));
    let entry = CachedNote {
        mtime,
        len,
        at,
        title: name,
        from,
        whole,
        head,
        preview: shown,
        searchable,
    };
    if let Ok(mut map) = cache().lock() {
        if map.len() >= CACHE_CAP && !map.contains_key(path) {
            map.retain(|p, _| p.exists());
            if map.len() >= CACHE_CAP {
                map.clear();
            }
        }
        map.insert(path.to_path_buf(), entry.clone());
    }
    Some(entry)
}

/// The folder's pinned notes, one id a line in `.pins`.
pub(super) fn pins(dir: &Path) -> Vec<String> {
    (fs::read_to_string(dir.join(".pins"))
        .unwrap_or_default()
        .lines())
    .filter(|id| check_id(id).is_ok())
    .map(String::from)
    .collect()
}

/// Pins or unpins a note.
pub(super) fn pin(dir: &Path, note: &str, on: bool) -> io::Result<Value> {
    let mut all = pins(dir);
    all.retain(|id| id != note);
    if on {
        all.push(note.into());
    }
    match all.is_empty() {
        true => remove(&dir.join(".pins"))?,
        false => core::write_atomic(&dir.join(".pins"), all.join("\n").as_bytes())?,
    }
    Ok(json!({"ok": true}))
}

/// The line under a note's name: its first line of text after the one that names it.
fn preview(text: &str, name: &str) -> String {
    let (head, body) = split(text);
    let body = images::words(body, false);
    let mut lines = body.lines().map(plain).filter(|l| !l.is_empty());
    let first = lines.next().unwrap_or("");
    // An unnamed note is named by its first line: the line after it shows.
    match named(head).is_empty() && first == name {
        true => lines.next().unwrap_or(""),
        false => first,
    }
    .into()
}

/// The line around the first word's match, cut to a few words each side; None: a word is missing.
fn matched(text: &str, words: &[String]) -> Option<String> {
    let lower = text.to_lowercase();
    if !words.iter().all(|w| lower.contains(w.as_str())) {
        return None;
    }
    let first = words.first()?;
    let line = plain(
        text.lines()
            .find(|l| l.to_lowercase().contains(first.as_str()))?,
    );
    let chars: Vec<char> = line.chars().collect();
    // Counted in the lowercased line, never cut from `line` by its byte: lowercasing can add chars.
    let lower = line.to_lowercase();
    let at = lower[..lower.find(first.as_str()).unwrap_or(0)]
        .chars()
        .count()
        .min(chars.len());
    let (from, to) = (
        at.saturating_sub(AROUND),
        (at + first.chars().count() + AROUND).min(chars.len()),
    );
    let cut: String = chars[from..to].iter().collect();
    Some(format!(
        "{}{}{}",
        if from > 0 { "…" } else { "" },
        cut,
        if to < chars.len() { "…" } else { "" }
    ))
}

/// `list [--q <words>]`: the notes of `dir`, and those still waiting to move into it.
/// `waiting`: with the notes still waiting to move into `dir`, as they are anywhere but a phone's.
pub(super) fn run(data: &Path, dir: &Path, q: Option<&str>, waiting: bool) -> Value {
    let words: Vec<String> = q
        .unwrap_or("")
        .to_lowercase()
        .split_whitespace()
        .map(String::from)
        .collect();
    let pinned = pins(dir);
    let paths: Vec<PathBuf> = (fs::read_dir(dir).into_iter().flatten().flatten())
        .map(|e| e.path())
        .collect();
    let live: HashSet<&PathBuf> = paths.iter().collect();
    if let Ok(mut map) = cache().lock() {
        map.retain(|p, _| p.parent() != Some(dir) || live.contains(&p));
    }
    let mut notes: Vec<(bool, u64, Value)> = vec![];
    let waits = waiting.then(|| moved::waiting_into(data, dir));
    for path in paths.iter().cloned().chain(waits.into_iter().flatten()) {
        let Some(note) = note_of(&path) else { continue };
        let Some(meta) = load_cached(&path) else {
            continue;
        };
        let hit = match words.is_empty() {
            true => None,
            false => {
                let hay;
                let text = match &meta.searchable {
                    Some(s) => s.as_str(),
                    None => {
                        hay = images::words(&fs::read_to_string(&path).unwrap_or_default(), true);
                        hay.as_str()
                    }
                };
                match matched(text, &words) {
                    Some(hit) => Some(hit),
                    None => continue,
                }
            }
        };
        let pin = pinned.contains(&note);
        // A match already in sight, in the name or the line under it, isn't shown again.
        let hit = hit.filter(|h| {
            let (name_lower, shown_lower, h_lower) = (
                meta.title.to_lowercase(),
                meta.preview.to_lowercase(),
                h.trim_matches('…').to_lowercase(),
            );
            !name_lower.contains(&h_lower)
                && !words.iter().all(|w| name_lower.contains(w))
                && !shown_lower.contains(&h_lower)
        });
        notes.push((pin, meta.at, json!({"id": note, "title": meta.title, "name": meta.from, "whole": meta.whole, "head": meta.head, "preview": meta.preview, "at": meta.at, "pinned": pin, "match": hit})));
    }
    notes.sort_by_key(|n| (!n.0, std::cmp::Reverse(n.1)));
    json!({"ok": true, "notes": notes.into_iter().map(|(.., n)| n).collect::<Vec<_>>()})
}

/// A note's id, from its file's path; None for anything else in the folder.
fn note_of(path: &Path) -> Option<String> {
    let note = path.file_stem()?.to_str()?;
    (path.extension().is_some_and(|e| e == "md") && check_id(note).is_ok()).then(|| note.into())
}
