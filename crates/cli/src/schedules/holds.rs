//! What a schedule's chats hold on the computer, and their delete with it.

use super::Schedule;
use super::runs::Run;
use crate::{sessions, workers};
use brigadier_core::session::Chosen;
use brigadier_core::{self as core, worktrees};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::io;
use std::path::Path;
use std::time::{Duration, Instant};

/// How long the chats' bytes are counted: past it, the count so far stands.
const COUNT_FOR: Duration = Duration::from_secs(5);

/// The chats its runs made, newest first; never the one that set it up.
fn chats(data: &Path, s: &Schedule) -> Vec<String> {
    let mut seen = BTreeSet::new();
    (s.runs.iter().filter_map(Run::chat))
        .filter(|id| seen.insert(id.clone()))
        .filter(|id| core::session_dir(data, id).join("session.json").exists())
        .collect()
}

/// It and its workers.
fn family(data: &Path, id: &str) -> Vec<String> {
    let below = workers::below_ids(data, id);
    [id.to_string()].into_iter().chain(below).collect()
}

/// Those of a chat and its workers with work not saved and merged; one git can't tell of counts.
pub(super) fn unmerged(data: &Path, id: &str) -> Vec<String> {
    let mut all = family(data, id);
    all.retain(|id| !matches!(worktrees::unlanded(&core::session_dir(data, id)), Ok(None)));
    all
}

/// Files its branch and its folder change; none where git can't say.
fn files(dir: &Path) -> usize {
    let Ok(Some(lands)) = worktrees::lands(dir) else {
        return 0;
    };
    let mut files = BTreeSet::new();
    if let Some(branch) = &lands.branch {
        let range = format!("{}...{branch}", lands.base_commit);
        let out = workers::git(
            &lands.repo.to_string_lossy(),
            &["diff", "--name-only", &range],
        );
        files.extend(out.unwrap_or_default().lines().map(String::from));
    }
    if let Some(at) = worktrees::folder(dir).filter(|at| at.exists()) {
        let edited: [&[&str]; 2] = [
            &["diff", "--name-only", "HEAD"],
            &["ls-files", "--others", "--exclude-standard", "--full-name"],
        ];
        for args in edited {
            let out = workers::git(&at.to_string_lossy(), args);
            files.extend(out.unwrap_or_default().lines().map(String::from));
        }
    }
    files.remove("");
    files.len()
}

/// `holds <id>`: each of its chats' bytes, and the name and files of its unmerged work.
pub(super) fn holds(data: &Path, s: &Schedule) -> Vec<Value> {
    let by = Instant::now() + COUNT_FOR;
    core::at_once(&chats(data, s), |id| {
        let bytes: u64 = (family(data, id).iter())
            .map(|id| sessions::size(&core::session_dir(data, id), by).0)
            .sum();
        let unmerged = unmerged(data, id);
        let mut held = json!({"chat": id, "bytes": bytes});
        if !unmerged.is_empty() {
            let name = core::load(data, id).map_or(String::new(), |s| core::share::title(&s));
            let files: usize = (unmerged.iter())
                .map(|id| files(&core::session_dir(data, id)))
                .sum();
            held["unmerged"] = json!({"name": name, "files": files});
        }
        held
    })
}

/// `delete <id> --chats`: its runs' chats go. One with unmerged work stays, an ordinary chat then,
/// unless an `--unmerged` names it.
pub(super) fn delete_chats(data: &Path, s: &Schedule, args: &[String]) -> io::Result<()> {
    let too = |id: &String| (args.windows(2)).any(|w| w[0] == "--unmerged" && w[1] == *id);
    let failed: Vec<String> = core::at_once(&chats(data, s), |id| {
        let all = too(id);
        if !all && !unmerged(data, id).is_empty() {
            return None;
        }
        // Even so, work that came meanwhile keeps its branch.
        match workers::delete(data, id, &Chosen::All(all)) {
            Ok(r) if r["ok"] == false => Some(r["left"][0].as_str().unwrap_or(id).to_string()),
            Ok(_) => None,
            Err(e) => Some(e.to_string()),
        }
    })
    .into_iter()
    .flatten()
    .collect();
    crate::tabs::terminal::sweep(data);
    match failed.is_empty() {
        true => Ok(()),
        false => Err(io::Error::other(format!(
            "Not all of its chats could be deleted: {}",
            failed.join("; ")
        ))),
    }
}
