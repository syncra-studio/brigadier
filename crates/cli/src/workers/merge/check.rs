//! Post-merge checks: after a worker's branch merges into its lead's checkout, runs the checks
//! that the lead or its workers saw pass with `brigadier check` (`crate::check::broke`) once on
//! the merged tree, off the merge queue lock so later merges never wait or fail. A failed check is
//! reported to the lead on the worker-note channel (`asks::write`) and never rolled back.

use super::{Link, into};
use brigadier_core as core;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

/// Keeps each failure report under `result::into::LONG` (4,000 B) so mid-turn delivery sends it
/// whole instead of truncating with a `brigadier read <wid>` pointer.
const MAX_OUTPUT: usize = 2_800;

/// One repository checkout whose HEAD moved to a new merge commit.
pub(super) struct Merged {
    pub to: String,
    pub repo: String,
    pub commit: String,
}

struct Entry {
    wid: String,
    commit: String,
    link: Link,
}

struct Pending {
    running: bool,
    data: PathBuf,
    lead: String,
    to: String,
    repo: String,
    merges: Vec<Entry>,
}

/// Per-checkout queue: at most one check thread runs in a checkout at a time; new merges append
/// without waiting.
static QUEUE: Mutex<Option<HashMap<PathBuf, Pending>>> = Mutex::new(None);

fn queue() -> MutexGuard<'static, Option<HashMap<PathBuf, Pending>>> {
    QUEUE.lock().unwrap_or_else(|e| e.into_inner())
}

struct Guard {
    key: PathBuf,
    active: bool,
}

impl Drop for Guard {
    fn drop(&mut self) {
        if !self.active {
            return;
        }
        let mut q = queue();
        if let Some(map) = q.as_mut()
            && let Some(p) = map.get_mut(&self.key)
        {
            if p.merges.is_empty() {
                map.remove(&self.key);
            } else {
                p.running = false;
            }
        }
    }
}

/// Schedules a post-merge check for each repo whose HEAD moved during `wid`'s merge. Returns at
/// once; never holds `merge.lock` or `worktree.lock`.
pub(super) fn after(data: &Path, l: &Link, wid: &str, moved: Vec<Merged>) {
    for m in moved {
        let key = brigadier_frames::canonical(&m.to).unwrap_or_else(|_| PathBuf::from(&m.to));
        let spawn = {
            let mut q = queue();
            let map = q.get_or_insert_with(HashMap::new);
            let p = map.entry(key.clone()).or_insert_with(|| Pending {
                running: false,
                data: data.to_path_buf(),
                lead: l.parent.clone(),
                to: m.to.clone(),
                repo: m.repo.clone(),
                merges: vec![],
            });
            p.data = data.to_path_buf();
            p.lead = l.parent.clone();
            p.to = m.to;
            p.repo = m.repo;
            p.merges.push(Entry {
                wid: wid.into(),
                commit: m.commit,
                link: l.clone(),
            });
            if !p.running {
                p.running = true;
                true
            } else {
                false
            }
        };
        if spawn {
            std::thread::spawn(move || run(key));
        }
    }
}

fn run(key: PathBuf) {
    let mut guard = Guard {
        key: key.clone(),
        active: true,
    };
    let mut suspects: Vec<Entry> = vec![];
    loop {
        let (data, lead, to, repo) = {
            let mut q = queue();
            let Some(map) = q.as_mut() else {
                guard.active = false;
                return;
            };
            let Some(p) = map.get_mut(&key) else {
                guard.active = false;
                return;
            };
            suspects.extend(std::mem::take(&mut p.merges));
            if suspects.is_empty() {
                map.remove(&key);
                guard.active = false;
                return;
            }
            (p.data.clone(), p.lead.clone(), p.to.clone(), p.repo.clone())
        };
        let lead_dir = core::session_dir(&data, &lead);
        if core::session::retired(&lead_dir).is_some() || super::super::closing(&data, &lead) {
            suspects.clear();
            continue;
        }
        let target = suspects[suspects.len() - 1].commit.clone();
        let Some(head_before) = into::git(&to, &["rev-parse", "HEAD"]) else {
            suspects.clear();
            continue;
        };
        if head_before != target {
            // Another merge may have just fast-forwarded `to` and not yet pushed into `QUEUE`.
            let mut arrived = false;
            for _ in 0..4 {
                std::thread::sleep(Duration::from_millis(50));
                if queue()
                    .as_ref()
                    .and_then(|m| m.get(&key))
                    .is_some_and(|p| !p.merges.is_empty())
                {
                    arrived = true;
                    break;
                }
            }
            if !arrived {
                suspects.clear();
            }
            continue;
        }
        let mut by: Vec<String> = super::super::below(&data, &lead)
            .into_iter()
            .map(|r| r.wid)
            .collect();
        by.push(lead);
        let failed = crate::check::broke(Path::new(&to), &by, &lead_dir);
        // If HEAD moved while the check ran (e.g. another merge landed mid-check), discard the
        // potentially torn result and keep `suspects` so the next iteration checks the new HEAD.
        if into::git(&to, &["rev-parse", "HEAD"]).as_deref() != Some(target.as_str()) {
            continue;
        }
        if !failed.is_empty() {
            report(&data, &to, &repo, &target, &suspects, &failed);
        }
        suspects.clear();
    }
}

/// Sends one failure note to the lead naming which merge(s) broke which check(s).
fn report(
    data: &Path,
    to: &str,
    repo: &str,
    commit: &str,
    suspects: &[Entry],
    failed: &[(String, String)],
) {
    let Some(last) = suspects.last() else {
        return;
    };
    let short = &commit[..commit.len().min(10)];
    let in_repo = match repo.is_empty() {
        true => String::new(),
        false => format!(" in {repo}"),
    };
    let mut seen = HashSet::new();
    let unique: Vec<&Entry> = suspects
        .iter()
        .filter(|e| seen.insert(e.wid.as_str()))
        .collect();
    let mut text = match unique.as_slice() {
        [one] => format!(
            "Post-merge check failed after merging {} ({}) into your branch{in_repo} (commit {short}):\n",
            one.link.title, one.wid
        ),
        many => {
            let names = many
                .iter()
                .map(|e| format!("{} ({})", e.link.title, e.wid))
                .collect::<Vec<_>>()
                .join(", ");
            format!(
                "Post-merge check failed at commit {short}{in_repo} after merging {names} (latest: {} ({})):\n",
                last.link.title, last.wid
            )
        }
    };
    let each = (MAX_OUTPUT / failed.len().max(1)).max(160);
    for (name, end) in failed {
        let tail = trim_tail(end.trim(), each);
        text += &format!("- {name} failed:\n{tail}\n");
    }
    let dirty = match into::git(to, &["status", "--porcelain"]).is_some_and(|s| !s.is_empty()) {
        true => " (Your checkout also has uncommitted changes.)",
        false => "",
    };
    let (what, how) = match unique.len() {
        1 => (
            "The merge was kept",
            format!("`git show {short}` or `brigadier read {}`", last.wid),
        ),
        _ => (
            "The merges were kept",
            format!("`git log --oneline` or `brigadier read {}`", last.wid),
        ),
    };
    text += &format!(
        "\n{what}, not rolled back.{dirty} Inspect with {how}, then fix it on your branch."
    );
    let prefix = match repo.is_empty() {
        true => String::new(),
        false => format!("{repo}-"),
    };
    let key = format!("post-merge-{prefix}{short}");
    if super::super::asks::write(data, &last.link, &last.wid, (&key, "", "written"), text, "")
        .is_ok()
    {
        crate::queue::wake::now();
    }
}

/// Keeps the last `max` bytes of `s` on a line boundary when possible.
fn trim_tail(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut start = s.len().saturating_sub(max);
    while start < s.len() && !s.is_char_boundary(start) {
        start += 1;
    }
    let cut = s[start..]
        .find('\n')
        .map_or(start, |i| start + i + 1);
    format!("…\n{}", &s[cut.min(s.len())..])
}
