//! A thread's turns as they go to a view: of the files the fold says a turn made, those still on disk,
//! each as an answer's file refs are (`mention::paths`), and its site while something answers there.

use crate::sessions::servers::{addresses, answers, origin};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// The results of a page's `turns` made live, in place; a turn left with none has no `results`.
pub fn live(data: &Path, owner: &str, page: &mut Value) {
    let Some(turns) = page.get_mut("turns").and_then(Value::as_array_mut) else {
        return;
    };
    let asked: BTreeSet<&str> = (turns.iter())
        .flat_map(|t| t["results"].as_array().into_iter().flatten())
        .filter_map(|r| r["path"].as_str())
        .collect();
    let found = match asked.is_empty() {
        true => Value::Null,
        false => crate::mention::paths(data, &json!({"owner": owner, "paths": asked})),
    };
    let mut up: HashMap<String, bool> = HashMap::new();
    for turn in turns.iter_mut().filter(|t| t["results"].is_array()) {
        let ended = turn["endedAt"].as_u64().unwrap_or(u64::MAX);
        let mut seen = BTreeSet::new();
        let mut kept = vec![];
        for result in turn["results"].as_array().into_iter().flatten() {
            if let Some(url) = result["url"].as_str().and_then(|u| addresses(u).pop()) {
                let at = origin(&url).to_string();
                if *up.entry(at).or_insert_with_key(|at| answers(at)) {
                    kept.push(json!({"url": url}));
                }
                continue;
            }
            let hit = &found["found"][result["path"].as_str().unwrap_or("")];
            let Some(at) = hit["at"].as_str().filter(|_| hit["folder"] != true) else {
                continue;
            };
            let Ok(meta) = std::fs::metadata(at) else {
                continue;
            };
            // One the reply only names is its work if it was made or last written during the turn.
            let since = result["since"].as_u64().unwrap_or(0);
            let within = |t: SystemTime| {
                let at = t
                    .duration_since(UNIX_EPOCH)
                    .map_or(0, |d| d.as_millis() as u64);
                (since..=ended).contains(&at)
            };
            let own = || {
                [meta.created(), meta.modified()]
                    .into_iter()
                    .flatten()
                    .any(within)
            };
            if meta.is_file() && (result["made"] == true || own()) && seen.insert(at) {
                let mut hit = hit.clone();
                if result["shown"] == true {
                    hit["shown"] = true.into();
                }
                kept.push(hit);
            }
        }
        match kept.is_empty() {
            true => drop(turn.as_object_mut().map(|t| t.remove("results"))),
            false => turn["results"] = kept.into(),
        }
    }
}
