//! A mockup's start [D2066]: its variants' workers, all at once, their first `mockup.json`, wherever
//! their own threads have got to, and their tab group in the lead's strip.

use super::{LETTERS, WRITING, brief, file, state};
use crate::{owner, workers};
use brigadier_frames::procs;
use serde_json::{Value, json};
use std::io;
use std::path::Path;
use std::sync::Mutex;

/// A mockup worker's first `mockup.json`: round 1, nothing drawn yet.
fn fresh(title: &str, count: u64) -> Value {
    json!({"title": title, "count": count, "round": 1, "drawn": false, "picked": null, "real": null})
}

/// Each variant's letter and the mockup's workers, set by `start` before its worker's own thread
/// made its folder; `begin` takes them in.
static EARLY: Mutex<Vec<(String, Value)>> = Mutex::new(Vec::new());

/// What `start` set for a worker whose `mockup.json` isn't written yet.
pub(super) fn early(wid: &str) -> Option<Value> {
    let early = EARLY.lock().unwrap();
    early.iter().find(|(w, _)| w == wid).map(|(_, m)| m.clone())
}

/// A worker's first `mockup.json`, written on its own thread once its folder is made.
pub(crate) fn begin(dir: &Path, title: &str, count: u64) -> io::Result<()> {
    let _one = WRITING.lock().unwrap();
    let at = dir.join("mockup.json");
    let wid = dir.file_name().and_then(|n| n.to_str()).unwrap_or_default();
    let mut m = fresh(title, count);
    let mut early = EARLY.lock().unwrap();
    if let Some(i) = early.iter().position(|(w, _)| w == wid) {
        for (k, v) in early.swap_remove(i).1.as_object().into_iter().flatten() {
            m[k] = v.clone();
        }
    }
    workers::write_json(&at, &m)
}

/// The mockup's workers, one per variant, all at once, each on the user's "Write code" job [D555]
/// at the parent's level [D313], counted as any worker [D196]; their tab group opens in front, as
/// the user's Yes asked to watch them draw [D2066].
pub(super) fn start(data: &Path, me: &str, what: &str, title: &str, count: usize) -> String {
    let all = procs::all();
    let running = |id: &str| crate::sessions::working(data, id, &all);
    let mut wids = Vec::new();
    let mut why = String::new();
    for (at, letter) in LETTERS[..count].iter().enumerate() {
        let named = match count {
            1 => title.to_string(),
            _ => format!("{title} {letter}"),
        };
        let flags = |k: &str| match k {
            "--job" => Some("Write code".to_string()),
            "--title" => Some(named.clone()),
            "--mockup" => Some(count.to_string()),
            _ => None,
        };
        let r = workers::start(data, me, &brief(what, at, count), &flags, &running);
        match r["id"].as_str().filter(|_| r["ok"] == true) {
            Some(wid) => wids.push((wid.to_string(), *letter)),
            None => {
                why = r["error"]
                    .as_str()
                    .or(r["message"].as_str())
                    .unwrap_or("")
                    .into()
            }
        }
    }
    if wids.is_empty() {
        return format!(
            "The user wants a mockup first, but its workers couldn't start: {why} Tell the user."
        );
    }
    let ids: Vec<String> = wids.iter().map(|(w, _)| w.clone()).collect();
    {
        let _one = WRITING.lock().unwrap();
        for (wid, letter) in &wids {
            let mine = json!({"title": title, "letter": letter, "workers": ids});
            match state(data, wid) {
                Some(mut m) => {
                    (m["title"], m["letter"], m["workers"]) =
                        (title.into(), (*letter).into(), json!(ids));
                    let _ = workers::write_json(&file(data, wid), &m);
                }
                // Its own thread hasn't written it yet.
                None => EARLY.lock().unwrap().push((wid.clone(), mine)),
            }
        }
    }
    open(data, me, &ids, true);
    let note = json!({"event": "mockup", "phase": "started", "id": ids[0], "workers": ids, "count": ids.len()});
    let _ = owner::call(data, me, json!({"op": "note", "data": note}));
    let short = if wids.len() < count {
        format!(" Only {} of the {count} started: {why}", wids.len())
    } else {
        String::new()
    };
    let list: Vec<String> = wids.iter().map(|(w, l)| format!("{l} ({w})")).collect();
    format!(
        "The user wants a mockup first: {title}, drawn by one worker per variant, {}, each live in its own tab of the mockup's tab group, from the repo's components.{short} Don't build the change yourself: the user's pick (Use) has that variant's worker wire it in, and its result comes to you then. End your turn.",
        list.join(", ")
    )
}

/// The mockup's tab group in `owner`'s strip, one tab per variant's worker; in front only when the
/// user asked to watch it.
pub(crate) fn open(data: &Path, owner: &str, wids: &[String], front: bool) {
    let Some(group) = wids.first() else {
        return;
    };
    // A deleted variant's worker gets no tab again.
    let tabs: Vec<(String, Option<String>)> = (wids.iter())
        .filter_map(|w| {
            let m = state(data, w).or_else(|| early(w))?;
            Some((w.clone(), m["url"].as_str().map(String::from)))
        })
        .collect();
    if let Err(e) = crate::tabs::mockup::open(data, owner, group, &tabs, front) {
        eprintln!("brigadierd: the mockup's tabs in {owner}: {e}");
    }
}
