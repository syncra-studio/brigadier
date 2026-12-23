//! The `@` menu's search for the composer that steps into its sections: `part` "paths" (files and folders) or
//! "rest" (all else), so a slow listing of files never holds back the others. Each section with its best rows.

use super::{Found, chat, ended, note, note_rank, path, title};
use brigadier_core::git::files;
use serde_json::{Value, json};
use std::path::Path;

/// The rows of a section stepped into; `total` says how many there are.
const PART_ROWS: usize = 100;
/// The active workers that come before the user's own picks among the likely ones.
const LIKELY_WORKERS: usize = 3;

type Listed = (u8, String, bool);

/// The files and folders: `listed`, all there are, `found`, the ones that match.
pub(super) fn paths(q: &str, listed: &[Listed], found: &[Listed]) -> Value {
    let section = |id, title, folder: bool| {
        let rows = found.iter().filter(|f| f.2 == folder);
        let rows: Found = rows.map(|f| (f.0, f.1.len(), path(f))).collect();
        (
            id,
            title,
            listed.iter().filter(|f| f.2 == folder).count(),
            rows,
        )
    };
    let sections = vec![
        section("file", "Files", false),
        section("folder", "Folders", true),
    ];
    json!({"ok": true, "query": q, "groups": parted(sections, &q.to_lowercase())})
}

/// The notes, chats, workers and tabs; with nothing typed, also what is `likely`.
pub(super) fn rest(
    data: &Path,
    q: &str,
    workers: &[&Value],
    chats: &[&Value],
    notes: &[Value],
    tabs: &[Value],
) -> Value {
    let query = q.to_lowercase();
    // What each worker does or was asked, and how it stands: the ones that need the user first, the finished last.
    let mut stand: Vec<(usize, u64, Value)> = (workers.iter())
        .map(|r| {
            let w = &r["worker"];
            let (at, part) = match w["kind"].as_str().unwrap_or("") {
                "needsYou" => (0, "Needs an answer"),
                "working" => (1, "Working"),
                _ if !ended(r) => (2, "Paused"),
                _ => (3, "Finished"),
            };
            let line = (w["now"]["description"].as_str()).or(w["brief"].as_str());
            let line: String = (line.unwrap_or("").trim().lines().next().unwrap_or(""))
                .chars()
                .take(120)
                .collect();
            // Its word where the time doesn't say it.
            let hint = match (w["kind"].as_str(), &w["word"]) {
                (Some("needsYou"), _) => Some(json!(part)),
                (Some("merged" | "doneNotMerged" | "done"), _) => None,
                (_, word) => Some(word.clone()).filter(|word| word != "Working"),
            };
            let time = if at == 3 { &w["ended"] } else { &w["started"] };
            let newest = u64::MAX - time.as_u64().unwrap_or(0);
            (
                at,
                if at == 3 { newest } else { 0 },
                json!({"id": r["id"], "type": "worker", "label": title(r),
                "detail": line, "hint": hint, "at": time, "part": part}),
            )
        })
        .collect();
    stand.sort_by_key(|(at, newest, _)| (*at, *newest));
    let staff: Vec<Value> = stand.into_iter().map(|(.., row)| row).collect();
    let active = staff.iter().filter(|r| r["part"] != "Finished");
    let direct = (active.clone().cloned()).map(|mut row| {
        row["type"] = "direct".into();
        row["part"] = "Your next message goes only to".into();
        row
    });
    let noted: Found = (notes.iter())
        .filter_map(|n| Some((note_rank(n, &query)?, 0, note(n))))
        .collect();
    let chats: Vec<Value> = chats.iter().map(|r| chat(r)).collect();
    let named = |rows: &[Value]| -> Found {
        (rows.iter())
            .filter_map(|r| Some((files::rank(r["label"].as_str()?, &query)?, 0, r.clone())))
            .collect()
    };
    let direct: Vec<Value> = direct.collect();
    let mut reply = json!({"ok": true, "query": q, "groups": parted(vec![
        ("note", "Notes", notes.len(), noted),
        ("chat", "Chats", chats.len(), named(&chats)),
        ("worker", "Workers", staff.len(), named(&staff)),
        ("direct", "Message directly", direct.len(), named(&direct)),
        ("tab", "Browser tabs", tabs.len(), named(tabs)),
    ], &query)});
    if q.is_empty() {
        // The user's latest picks after the first few active workers; a command's is the `/` list's to draw.
        let busy = active.clone().filter(|r| r["part"] != "Paused");
        let known = |pick: &String| {
            let (kind, id) = pick.split_once(':').unwrap_or(("", pick));
            let is = |r: &&Value| r["id"] == id;
            match kind {
                "chat" => chats.iter().find(is).cloned(),
                "note" => notes.iter().find(is).map(note),
                "tab" => tabs.iter().find(is).cloned(),
                "worker" => busy.clone().find(is).cloned(),
                _ => Some(json!({"id": pick, "type": "command"})),
            }
        };
        let picks = crate::commands::picks(data);
        let likely: Vec<Value> = (busy.clone().take(LIKELY_WORKERS).cloned())
            .chain(picks.iter().filter_map(known))
            .chain(busy.clone().skip(LIKELY_WORKERS).cloned())
            .collect();
        reply["likely"] = likely.into();
    }
    reply
}

/// A parted reply's groups from (id, title, rows it holds, matches): its own order, the best matches first,
/// letters only in order left out while a row holds the query as typed. `rank`: -1 the whole name, 0 its start,
/// 1 inside it, 2 letters only in order.
fn parted(sections: Vec<(&str, &str, usize, Found)>, query: &str) -> Value {
    let loose = !sections.iter().flat_map(|s| &s.3).any(|f| f.0 % 3 < 2);
    (sections.into_iter())
        .map(|(id, title, of, mut found)| {
            found.retain(|f| loose || f.0 % 3 < 2);
            if !query.is_empty() {
                found.sort_by_key(|f| (f.0, f.1));
            }
            let total = found.len();
            let mut items: Vec<Value> = (found.into_iter().take(PART_ROWS))
                .map(|(rank, _, mut row)| {
                    let whole = [&row["name"], &row["label"]]
                        .into_iter()
                        .any(|n| n.as_str().is_some_and(|n| n.to_lowercase() == query));
                    row["rank"] = if whole { -1 } else { i64::from(rank % 3) }.into();
                    row
                })
                .collect();
            items.sort_by_key(|row| row["rank"] != -1);
            json!({"id": id, "title": title, "items": items, "total": total, "of": of})
        })
        .collect()
}
