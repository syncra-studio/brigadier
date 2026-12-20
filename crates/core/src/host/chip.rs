//! The sidebar's PR chip from the session's kept PRs (`prs.json`) [D1011, D1018].

use super::chat::{listed, pr_key};
use super::prs::kept;
use crate::{folder, git};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::fs;
use std::io;
use std::path::Path;
use std::sync::atomic::AtomicBool;

/// The session's Merged chip shows but its branch has moved on (a new local commit): its next read
/// is due now, so the chip clears without waiting for the host's pace [D1018].
pub fn moved_on(data: &Path, id: &str) -> bool {
    let (seen_dir, prs_dir, allow_legacy_own) = match git::Target::session(id) {
        git::Target::Session(sid) => {
            let dir = crate::session_dir(data, sid);
            (dir.clone(), dir, true)
        }
        git::Target::Repo(sid, repo) => {
            let Ok(rec) = folder::record_of(data, sid, repo) else {
                return false;
            };
            (crate::session_dir(data, sid), rec, false)
        }
        git::Target::Project(_) => return false,
    };
    let was = kept(&prs_dir);
    let Some(head) = was["head"].as_str().filter(|h| !h.is_empty()) else {
        return false;
    };
    if chip_for(&seen_dir, &was, allow_legacy_own)["chip"] != "merged" {
        return false;
    }
    let Ok(folder) = git::folder(data, &git::Target::session(id)) else {
        return false;
    };
    let Ok(out) = git::read(&folder, &["rev-parse", "HEAD"], &AtomicBool::new(false)) else {
        return false;
    };
    let current = String::from_utf8_lossy(&out).trim().to_string();
    if current.is_empty() || head == current.as_str() {
        return false;
    }
    // Refresh the saved local HEAD independently of the host read: if the host is rate-limited
    // (or the branch is no longer published), the Merged chip still clears and the watch honors
    // its polling backoff instead of spinning on the same stale HEAD.
    let one = super::Pr {
        dir: prs_dir.clone(),
        ..super::write::page(data)
    }
    .one();
    let _held = match one.try_lock() {
        Ok(guard) => guard,
        Err(std::sync::TryLockError::Poisoned(guard)) => guard.into_inner(),
        Err(std::sync::TryLockError::WouldBlock) => return false,
    };
    let mut fresh = kept(&prs_dir);
    if fresh["head"].as_str() != Some(head) {
        return false;
    }
    fresh["head"] = current.into();
    let path = prs_dir.join("prs.json");
    if let Err(e) = crate::write_atomic(&path, fresh.to_string().as_bytes()) {
        eprintln!("brigadier: keeping {}: {e}", path.display());
        return false;
    }
    true
}

/// Seen merged PRs from `pr-seen`: canonical lower-case refs plus legacy bare PR numbers.
struct Seen {
    refs: BTreeSet<String>,
    legacy: BTreeSet<u64>,
}

fn seen_merged(dir: &Path) -> Seen {
    let text = fs::read_to_string(dir.join("pr-seen")).unwrap_or_default();
    let mut seen = Seen {
        refs: BTreeSet::new(),
        legacy: BTreeSet::new(),
    };
    for token in text.split_whitespace() {
        if let Ok(n) = token.parse::<u64>() {
            seen.legacy.insert(n);
        } else {
            seen.refs.insert(token.to_ascii_lowercase());
        }
    }
    seen
}

/// Whether `p` is marked seen: by canonical PR identity, or a legacy bare number only for the
/// session's own repository (`repo: null`) so unrelated repos' same-numbered PRs are never hidden.
fn is_seen(seen: &Seen, p: &Value, allow_legacy_own: bool) -> bool {
    if pr_key(p).is_some_and(|k| seen.refs.contains(&k)) {
        return true;
    }
    allow_legacy_own
        && p["repo"].is_null()
        && p["number"]
            .as_u64()
            .is_some_and(|n| seen.legacy.contains(&n))
}

/// The session was opened: its merged PRs (including claimed repos') are seen, so their Merged chip clears [D1018].
pub fn opened(dir: &Path) -> io::Result<()> {
    let kept = listed(dir);
    let merged: Vec<(&Value, String)> = (kept["prs"].as_array().into_iter().flatten())
        .filter(|p| p["state"] == "merged")
        .filter_map(|p| Some((p, pr_key(p)?)))
        .collect();
    if merged.is_empty() {
        return Ok(());
    }
    let seen = seen_merged(dir);
    if merged.iter().all(|(p, _)| is_seen(&seen, p, true)) {
        return Ok(());
    }
    // Upgrade legacy bare numbers that match a current own-repo merged PR; keep any others for compatibility.
    let upgraded: BTreeSet<u64> = merged
        .iter()
        .filter_map(|(p, _)| p["repo"].is_null().then(|| p["number"].as_u64()).flatten())
        .collect();
    let mut all: BTreeSet<String> = seen.refs;
    for n in seen.legacy {
        if !upgraded.contains(&n) {
            all.insert(n.to_string());
        }
    }
    for (_, key) in merged {
        all.insert(key);
    }
    let body: Vec<&str> = all.iter().map(String::as_str).collect();
    crate::write_atomic(&dir.join("pr-seen"), body.join(" ").as_bytes())
}

/// `(canonical_pr_key, head_sha)` for each claimed repo's own merged PRs still at its kept `HEAD`.
fn claim_at_head(dir: &Path) -> BTreeSet<(String, String)> {
    let mut out = BTreeSet::new();
    for (_, rec) in folder::claims(dir) {
        let claim = kept(&rec);
        let Some(head) = claim["head"].as_str().filter(|h| !h.is_empty()) else {
            continue;
        };
        for p in claim["prs"].as_array().into_iter().flatten() {
            if p["state"] == "merged"
                && p["repo"].is_null()
                && p["head"].as_str() == Some(head)
                && let Some(k) = pr_key(p)
            {
                out.insert((k, head.to_string()));
            }
        }
    }
    out
}

/// The sidebar's PR chip from every PR the session keeps [D1011, D1018, D1231] (the words are
/// proposed): the one that needs you most, Checks failed over Conflict (with its base, from the
/// host) over Changes asked over Ready; else Merged, while the merge isn't seen and the branch
/// still ends at the merged head. Null when no PR needs a word.
pub fn chip(dir: &Path, kept: &Value) -> Value {
    chip_for(dir, kept, true)
}

fn chip_for(dir: &Path, kept: &Value, allow_legacy_own: bool) -> Value {
    let rows: Vec<&Value> = kept["prs"].as_array().into_iter().flatten().collect();
    let checks_ok = |p: &Value| {
        p["failed"].as_u64() == Some(0)
            && p["running"].as_u64() == Some(0)
            && p.get("checks").is_none_or(|c| c["mark"] == "pass")
    };
    let mark = |p: &Value| match (p["state"].as_str(), p["health"].as_str()) {
        (Some("merged"), _) => "merged",
        (Some("closed"), _) => "closed",
        (Some("open"), Some("failed")) => "checks_failed",
        (Some("open"), Some("conflicts")) => "conflict",
        (Some("open"), Some("changes")) => "changes_asked",
        (Some("open"), Some("running")) => "running",
        // Ready to merge: not a draft, not waiting on a review, checks known passing, and the host says it merges [D1018].
        (Some("open"), Some("ready")) if p["draft"] == true => "draft",
        (Some("open"), Some("ready"))
            if p["approved"] == false
                || p["mergeable"] != true
                || p["mergeState"] == "unknown"
                || !checks_ok(p) =>
        {
            "open"
        }
        (Some("open"), Some("ready")) => "ready",
        _ => "open",
    };
    let seen = std::cell::OnceCell::new();
    let claim_heads = std::cell::OnceCell::new();
    let kept_head = kept["head"].as_str().filter(|h| !h.is_empty());
    let at_head = |p: &Value| {
        let Some(head) = p["head"].as_str().filter(|h| !h.is_empty()) else {
            return false;
        };
        match kept_head {
            Some(h) => p["repo"].is_null() && head == h,
            None => pr_key(p).is_some_and(|k| {
                claim_heads
                    .get_or_init(|| claim_at_head(dir))
                    .contains(&(k, head.to_string()))
            }),
        }
    };
    let unseen = |p: &&Value| {
        mark(p) == "merged"
            && at_head(p)
            && !is_seen(seen.get_or_init(|| seen_merged(dir)), p, allow_legacy_own)
    };
    let chip = (["checks_failed", "conflict", "changes_asked", "ready"].into_iter())
        .find(|chip| rows.iter().any(|p| mark(p) == *chip))
        .or_else(|| rows.iter().any(unseen).then_some("merged"));
    chip.map_or(Value::Null, |chip| {
        // The PR the chip is about goes first: a click opens the first whose mark is the chip's.
        let first = (rows.iter()).position(|p| match chip {
            "merged" => unseen(p),
            _ => mark(p) == chip,
        });
        let mut rows = rows.clone();
        if let Some(i) = first {
            let p = rows.remove(i);
            rows.insert(0, p);
        }
        let prs: Vec<Value> = (rows.iter())
            .map(|p| json!({"number": p["number"], "mark": mark(p)}))
            .collect();
        json!({"chip": chip, "prs": prs})
    })
}
