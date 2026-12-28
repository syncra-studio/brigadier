//! Wakes a session when a PR it was asked to watch comes to need it: `host <id> watch on` keeps
//! `pr-watch.json` in its folder, and without that, or once off, nothing here wakes it [D1027].
//! Only a change since the last look counts, so what a PR already had when the watch began doesn't.

use crate::Shared;
use brigadier_core::{host, session_dir, write_atomic};
use serde_json::{Value, json};
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// Proposed: a session is woken at most this often.
const COOLDOWN_MS: u64 = 5 * 60 * 1000;
/// Proposed: how many wakes are remembered, so one that comes and goes isn't told twice.
const WOKEN: usize = 200;
const CONFIG: &str = "pr-watch.json";
/// What each watched PR said at the last look (`prs`, by name, these fields of its row), when the
/// session was last woken (`at`, ms) and for what (`woken`).
const LOOKED: &str = "pr-watch-looked.json";
const FACTS: [&str; 7] = [
    "head",
    "mergeable",
    "mergeState",
    "failed",
    "review",
    "unresolved",
    "reviewRequested",
];

/// Whether the user asked for `owner_id` to be woken.
pub(super) fn watch_enabled(data: &Path, owner_id: &str) -> bool {
    std::fs::read(session_dir(data, owner_id).join(CONFIG))
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .is_some_and(|v| v["enabled"] == true)
}

/// Clears any stale PR-watch baseline once the watch is off, without a host read.
pub(crate) fn clear_watch(data: &Path, state: &Shared, id: &str) {
    let owner = id.split_once('@').map_or(id, |(s, _)| s);
    if !owner.is_empty()
        && session_dir(data, owner).join(LOOKED).exists()
        && !watch_enabled(data, owner)
    {
        check(data, state, owner, &Value::Null);
    }
}

/// What a PR's row says it needs.
struct Look {
    head: String,
    conflicts: bool,
    failed: u64,
    behind: bool,
    changes: bool,
    unresolved: Option<u64>,
    asked: bool,
}

impl Look {
    fn of(row: &Value) -> Look {
        Look {
            head: row["head"].as_str().unwrap_or("").into(),
            conflicts: row["mergeable"] == false || row["mergeState"] == "dirty",
            failed: row["failed"].as_u64().unwrap_or(0),
            behind: row["mergeState"] == "behind",
            changes: row["review"] == "changes_requested",
            unresolved: row["unresolved"].as_u64(),
            asked: row["reviewRequested"] == true,
        }
    }

    /// What it needs now that it didn't at `was`: the event, what tells it from another of its kind
    /// on the same commit, and the words for it.
    fn since(&self, was: &Look) -> Vec<(&'static str, String, String)> {
        let mut news = vec![];
        let mut add = |event, which: &str, words: &str| {
            news.push((event, which.to_string(), words.to_string()));
        };
        if self.conflicts && !was.conflicts {
            add("conflicts", "", "has conflicts with its base branch");
        }
        if self.failed > 0 && (was.failed == 0 || was.head != self.head) {
            let words = format!("has failed checks ({})", self.failed);
            add("checks_failed", "", &words);
        }
        if self.behind && !was.behind {
            add("behind", "", "is behind its base branch");
        }
        if self.changes && !was.changes {
            add("review_requested", "changes", "has changes requested");
        }
        if let (Some(now), Some(then)) = (self.unresolved, was.unresolved)
            && now > then
        {
            let words = format!("has new review comments to answer ({now} open)");
            add("review_requested", &format!("open{now}"), &words);
        }
        if self.asked && !was.asked {
            add("review_requested", "asked", "has a review requested");
        }
        news
    }
}

/// Looks at what a read of `id`'s PRs just kept, and wakes it once for all that's new.
pub(super) fn check(data: &Path, state: &Shared, id: &str, read: &Value) {
    let dir = session_dir(data, id);
    let path = dir.join(LOOKED);
    if !dir.join(CONFIG).exists() && !path.exists() {
        return;
    }
    // Serialize the chat and its claimed repos with watch changes from the CLI.
    let Ok(_lock) = brigadier_core::projects::lock(&dir, "pr-watch.lock") else {
        return;
    };
    let config = read_json(&dir.join(CONFIG));
    if config["enabled"] != true {
        // Turned on again later, it starts from how the PRs are then.
        let _ = std::fs::remove_file(path);
        return;
    }
    let has = |list: &Value, word: &str| {
        (list.as_array()).is_some_and(|list| list.iter().any(|each| each == word))
    };
    let was = read_json(&path);
    let now_ms = (SystemTime::now().duration_since(UNIX_EPOCH)).map_or(0, |d| d.as_millis() as u64);
    let free = was["at"].as_u64().unwrap_or(0) + COOLDOWN_MS <= now_ms && wakeable(state, id);
    let mut prs = was["prs"].as_object().cloned().unwrap_or_default();
    let (mut lines, mut keys) = (vec![], vec![]);
    for row in read["prs"].as_array().into_iter().flatten() {
        let Some(name) = row["url"].as_str().and_then(host::ref_of) else {
            continue;
        };
        // None named: every one the session lists.
        let all = config["prs"].as_array().is_none_or(Vec::is_empty);
        if row["state"] != "open" || !(all || has(&config["prs"], &name)) {
            prs.remove(&name);
            continue;
        }
        let mut facts: Value = (FACTS.iter())
            .map(|of| (of.to_string(), row[*of].clone()))
            .collect();
        if let Some(before) = prs.get(&name) {
            // The host is still working these out, or wasn't asked: as they were, so that an old
            // conflict or comment isn't new at the next look.
            for of in ["mergeable", "mergeState", "unresolved"] {
                if facts[of].is_null() || facts[of] == "unknown" {
                    facts[of] = before[of].clone();
                }
            }
            // A previous commit's failures must never wake the session for a new commit.
            if facts["failed"].is_null()
                && facts["head"].as_str().is_some_and(|head| !head.is_empty())
                && facts["head"] == before["head"]
            {
                facts["failed"] = before["failed"].clone();
            }
            let now = Look::of(&facts);
            let news: Vec<(String, String)> = (now.since(&Look::of(before)).into_iter())
                .filter(|(event, ..)| has(&config["on"], event))
                .map(|(event, which, words)| {
                    (format!("{name} {event} {which} {}", now.head), words)
                })
                .filter(|(key, _)| !has(&was["woken"], key))
                .collect();
            // Can't be woken yet: the last look stays, so this is still new at the next.
            if !news.is_empty() && !free {
                continue;
            }
            for (key, words) in news {
                lines.push(format!("- {name} {words}."));
                keys.push(key);
            }
        }
        prs.insert(name, facts);
    }
    let mut hash = DefaultHasher::new();
    keys.hash(&mut hash);
    let at = if keys.is_empty() {
        was["at"].clone()
    } else {
        now_ms.into()
    };
    let woken = was["woken"].as_array().cloned().unwrap_or_default();
    let mut woken: Vec<Value> = (woken.into_iter())
        .chain(keys.into_iter().map(Value::String))
        .collect();
    woken.drain(..woken.len().saturating_sub(WOKEN));
    // Kept before it's told: unkept, the next look would tell it again.
    let looked = json!({"at": at, "prs": prs, "woken": woken});
    if looked != was
        && let Err(e) = write_atomic(&path, looked.to_string().as_bytes())
    {
        eprintln!("brigadierd: {id}'s PR watch: {e}");
        return;
    }
    if !lines.is_empty() {
        let text = format!(
            "[Brigadier] The user asked to have you woken when a pull request of this session needs you. New since the last look:\n{}\nRead it on its host, then do what it needs within what the user has allowed.",
            lines.join("\n")
        );
        let cid = format!("pr-watch-{:016x}", hash.finish());
        brigadier::control::tell(data, id, &cid, &text, true);
    }
}

/// Whether a word now would reach it: not put away, and not stopped for something only the user can give.
fn wakeable(state: &Shared, id: &str) -> bool {
    let s = state.lock().unwrap_or_else(|e| e.into_inner());
    s.rows.get(id).is_some_and(|row| {
        row["archived"].is_null()
            && row["lifecycle"].is_null()
            && !matches!(
                row["state"].as_str(),
                Some("waiting_answer" | "sign_in" | "limited" | "out_of_credits" | "unresumable")
            )
    })
}

/// Null when it isn't there or can't be read.
fn read_json(path: &Path) -> Value {
    (std::fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}
