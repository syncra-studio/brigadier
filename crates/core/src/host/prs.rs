//! PR discovery and check aggregation through the unmodified host CLI [D1030, D1187], one GraphQL
//! read for all the session's PRs [D207], kept in the session's `prs.json` by every read: the
//! watch's, `info`'s and a merge's [D1009, D1017].
//! `prs.json` (proposed) is `{okAt, error, authIssue, repo, branch, head, prs}`: when the last whole read answered,
//! why the last one didn't (null when it did) and what the user can do about it (`cache::auth_issue`), the repository scope, the branch and its local head then, and each PR's row.
//! Its PRs are every one the session touched [D175]: each of its branches' open PR (kept once seen
//! open, `live`, whichever branch it's on now and once closed or merged; never a branch's old closed
//! one) [D256, D426], and those its own commands looked at in detail, in any repository on its
//! server [D213]; open ones first, then by recency. A folder chat's own are only those it looked at (`chat`).

mod keep;
mod state;

use self::keep::{
    clear_dir_caches, is_recent_closed, note_closed_state, record_started, take_started,
};
use self::state::{dedup_key, scope_key};
pub(super) use self::state::{key_for_repo, row_key_for_repo, row_ref, same_scope, scoped_key};
use super::cache::waits;
pub(super) use super::row::checks_of;
use super::touched::touched;
use super::{Gh, Kind, Pr, Repo, gh};
use crate::{git, worktrees};
use brigadier_frames::log::now_ms;
use serde_json::Value;
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

/// One read and keep at a time per session (the watch and the app's reads both run in the
/// daemon), so an older read never overwrites a newer one.
static BUSY: Mutex<BTreeMap<PathBuf, Arc<Mutex<()>>>> = Mutex::new(BTreeMap::new());

/// What a read gave: the PRs and, when one PR's checks couldn't be read, why; or why none could be.
type Read = Result<(Vec<Value>, Option<String>), String>;

/// What every PR read asks the host for: the list's row and the head commit's checks, read in one
/// snapshot, so a PR's head and its checks always agree.
// shortcut: a head's first 100 checks and a PR's first 50 threads only, until one has more.
pub(super) const FIELDS: &str = "number url title state isDraft mergeable mergeStateStatus reviewDecision openThreads: reviewThreads(first: 50) { nodes { isResolved isOutdated } } asked: reviewRequests(first: 1) { totalCount } createdAt author { login } commented: comments { totalCount } headRefName headRefOid baseRefName mergedAt updatedAt headRepository { nameWithOwner url } mergeCommit { oid } commits(last: 1) { nodes { commit { oid statusCheckRollup { contexts(first: 100) { pageInfo { hasNextPage } nodes { __typename ... on CheckRun { name status conclusion startedAt completedAt detailsUrl checkSuite { workflowRun { event workflow { name } } } } ... on StatusContext { context state targetUrl createdAt } } } } } } }";

impl Pr {
    /// The watch's read of a published branch (or one with open, attached, or touched PRs) [D1009, D1192]:
    /// what `prs.json` now holds, or None when nothing needs watching or its host isn't supported.
    pub fn watch(&self) -> Option<Value> {
        let repo = self.repo.as_ref().filter(|r| r.supports_prs())?;
        let one = self.one();
        let _held = one.lock().unwrap_or_else(|e| e.into_inner());
        if waits(repo, self.account.as_deref()) {
            return None;
        }
        let was = kept(&self.dir);
        let found = self.touched();
        let attached = super::create::resolved_attached(&self.dir, &was);
        if !self.has_watch_work(&was, repo, &found, &attached) && !self.is_published() {
            return self.sync_moved_head(&was, repo);
        }
        let started = now_ms();
        if repo.kind == Kind::GitHub
            && let Some(gh) = gh(repo, self.account.as_deref())
            && let Some(rows) = self.unchanged(&gh, repo, &was, &found, &attached)
        {
            return Some(self.keep_at(Ok((rows, None)), started, true));
        }
        let read = match repo.kind {
            Kind::GitHub => match gh(repo, self.account.as_deref()) {
                Some(gh) => self.read_inner(&gh, found.clone(), false),
                None => Err(super::no_gh(repo, self.account.as_deref())),
            },
            _ => self.read_for(repo, found.clone()),
        };
        if let Ok((ref rows, None)) = read {
            self.note_unresolved(repo, &found, &attached, rows);
        }
        Some(self.keep_at(read, started, false))
    }

    pub(super) fn read_for(&self, repo: &Repo, found: Vec<Key>) -> Read {
        record_started(&self.dir, now_ms());
        match repo.kind {
            Kind::GitHub => match gh(repo, self.account.as_deref()) {
                Some(gh) => self.read_inner(&gh, found, false),
                None => Err(super::no_gh(repo, self.account.as_deref())),
            },
            Kind::GitLab => super::gitlab::read_branch_and_touched(self, repo, found),
            Kind::Bitbucket => super::bitbucket::read_branch_and_touched(self, repo, found),
            _ => Err("This remote's host isn't supported yet.".into()),
        }
    }

    /// Those its own commands looked at: a bare number is its own repository's.
    fn touched(&self) -> Vec<Key> {
        (self.repo.iter())
            .flat_map(|repo| touched(&self.dir, repo, &|_| Some(None)))
            .collect()
    }

    /// A folder chat's: no branch or repository of its own, each PR's named.
    fn chat(&self) -> bool {
        self.branch.is_empty()
    }

    pub(super) fn one(&self) -> Arc<Mutex<()>> {
        let mut busy = BUSY.lock().unwrap_or_else(|e| e.into_inner());
        busy.entry(self.dir.clone()).or_default().clone()
    }

    /// The branch's live PR and every other one the session touched [D175, D256], in any repository on its
    /// server [D213], in one GraphQL read [D207].
    pub(super) fn read(&self, gh: &Gh, found: Vec<Key>) -> Read {
        self.read_inner(gh, found, true)
    }

    fn read_inner(&self, gh: &Gh, found: Vec<Key>, force: bool) -> Read {
        let Some(repo) = self.repo.as_ref() else {
            return Err("This remote's host isn't one Brigadier knows.".into());
        };
        let scope = scope_key(repo, self.chat());
        // The session's other PRs [D175]: those kept from its other branches and repositories on
        // this host, read again until merged (or recently checked closed), and those touched/attached.
        let old_kept = kept(&self.dir);
        let old: Vec<(Key, &Value)> = if same_scope(&old_kept, repo, self.chat()) {
            old_kept["prs"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|p| row_key_for_repo(p, repo, self.chat()).map(|k| (k, p)))
                .collect()
        } else {
            Vec::new()
        };
        let numbers: BTreeSet<Key> = old
            .iter()
            .filter(|(_, p)| p["live"] == true || p["state"] == "open" || !p["repo"].is_null())
            .map(|(k, _)| k.clone())
            .chain(
                found
                    .into_iter()
                    .filter_map(|k| scoped_key(k, repo, self.chat())),
            )
            .chain(super::create::attached_for(
                &self.dir,
                repo,
                self.chat(),
                &old_kept,
            ))
            .collect();
        let now = now_ms();
        let reusable = |k: &Key| -> Option<&Value> {
            old.iter().find_map(|(ok, p)| {
                if ok != k {
                    return None;
                }
                if p["state"] == "merged" {
                    return Some(*p);
                }
                if !force
                    && p["state"] == "closed"
                    && is_recent_closed(&self.dir, &scope, k, &old_kept, now)
                {
                    return Some(*p);
                }
                None
            })
        };
        // Each repository's PRs under its own alias: the session's in its own block.
        let (mut own, mut others) = (String::new(), BTreeMap::<&str, String>::new());
        for (r, n) in numbers.iter().filter(|k| reusable(k).is_none()) {
            let ask = format!(" p{n}: pullRequest(number: {n}) {{ ...F }}");
            match r {
                None => own.push_str(&ask),
                // GitHub GraphQL only accepts `owner/name` (two segments).
                Some(r) if r.matches('/').count() == 1 => {
                    others.entry(r.as_str()).or_default().push_str(&ask);
                }
                Some(_) => {}
            }
        }
        let alias: BTreeMap<&str, usize> =
            others.keys().enumerate().map(|(i, r)| (*r, i)).collect();
        // Each `owner/name` is checked to be a valid two-segment slug, so it goes into the query as is.
        let elsewhere: String = (others.iter().enumerate())
            .filter_map(|(i, (r, asks))| {
                let (owner, name) = r.split_once('/')?;
                Some(format!(
                    " r{i}: repository(owner: \"{owner}\", name: \"{name}\") {{{asks} }}"
                ))
            })
            .collect();
        // Query OPEN separately from recent MERGED so >10 historical closed/merged PRs never crowd
        // out an open PR, and MERGED omits checks/threads.
        let query = match self.chat() {
            true if elsewhere.is_empty() => None,
            true => Some(format!(
                "query($owner: String!, $name: String!) {{ repository(owner: $owner, name: $name) {{ id }}{elsewhere} }} fragment F on PullRequest {{ {FIELDS} }}"
            )),
            false => Some(format!(
                "query($owner: String!, $name: String!, $branch: String!) {{ repository(owner: $owner, name: $name) {{ branchOpen: pullRequests(headRefName: $branch, first: 10, states: [OPEN], orderBy: {{ field: UPDATED_AT, direction: DESC }}) {{ nodes {{ ...F }} }} branchMerged: pullRequests(headRefName: $branch, first: 5, states: [MERGED], orderBy: {{ field: UPDATED_AT, direction: DESC }}) {{ nodes {{ headRefName headRefOid baseRefName headRepository {{ nameWithOwner }} mergeCommit {{ oid }} }} }}{own} }}{elsewhere} }} fragment F on PullRequest {{ {FIELDS} }}"
            )),
        };
        let vars: &[(&str, &str)] = match self.chat() {
            true => &[],
            false => &[("branch", &self.branch)],
        };
        let (data, partial) = match query {
            Some(query) => super::graphql(gh, repo, &query, vars)?,
            None => Default::default(),
        };
        let found_repo = &data["repository"];
        let none = Vec::new();
        let open_list = match self.chat() {
            true => &none,
            false => found_repo["branchOpen"]["nodes"]
                .as_array()
                .ok_or_else(|| {
                    partial
                        .clone()
                        .unwrap_or_else(|| "The host didn't list this branch's PRs.".into())
                })?,
        };
        let merged_list = found_repo["branchMerged"]["nodes"]
            .as_array()
            .unwrap_or(&none);
        let local_head = (!self.chat()).then(|| self.local_head()).flatten();
        let mine_open: Vec<&Value> = open_list
            .iter()
            .filter(|p| belongs(p, repo, &self.branch, local_head.as_deref()))
            .collect();
        // The open one into the base, else any open one (preferring same-repo/same-commit over forks) [D1287].
        let exact = |p: &&&Value| {
            p["headRepository"]["nameWithOwner"]
                .as_str()
                .is_some_and(|h| h.eq_ignore_ascii_case(&repo.path))
                || local_head
                    .as_deref()
                    .filter(|oid| !oid.is_empty())
                    .is_some_and(|oid| p["headRefOid"].as_str() == Some(oid))
        };
        let open: Option<&Value> = mine_open
            .iter()
            .filter(exact)
            .find(|p| p["baseRefName"] == self.base)
            .or_else(|| mine_open.iter().find(|p| p["baseRefName"] == self.base))
            .or_else(|| mine_open.iter().find(exact))
            .or_else(|| mine_open.first())
            .copied();
        if !self.chat() {
            super::note_open(
                &self.id,
                &self.branch,
                open.and_then(|p| p["number"].as_u64()),
            );
        }
        for p in merged_list
            .iter()
            .filter(|p| belongs(p, repo, &self.branch, local_head.as_deref()))
        {
            if local_head
                .as_deref()
                .is_some_and(|oid| p["headRefOid"].as_str() == Some(oid))
            {
                self.record_merge(p);
            }
        }
        // A folder chat has no repository of its own: each of its rows names its own.
        let home = match self.chat() {
            true => repo.at(""),
            false => repo.clone(),
        };
        // Of the branch's own, only its open PR; a closed one only once touched [D256, D426].
        let mut rows: Vec<Value> = Vec::new();
        if let Some(p) = open {
            rows.push(mark(super::row::row(p), &home));
        }
        let mut missed = None;
        for k in numbers.iter().rev() {
            let (r, n) = k;
            if r.is_none() && open.is_some_and(|p| p["number"].as_u64() == Some(*n)) {
                continue;
            }
            if let Some(was) = reusable(k) {
                rows.push(was.clone());
                continue;
            }
            let was = old.iter().find(|(ok, _)| ok == k).map(|(_, p)| *p);
            let got = match r {
                None => &found_repo[format!("p{n}")],
                Some(r) => {
                    &data[format!("r{}", alias.get(r.as_str()).copied().unwrap_or(usize::MAX))]
                        [format!("p{n}")]
                }
            };
            match (got, was) {
                (p, _) if p.is_object() => {
                    let row = mark(super::row::row(p), &home);
                    note_closed_state(&self.dir, &scope, k, row["state"] == "closed");
                    rows.push(row);
                }
                // One read before keeps its last row with why; one never read (no PR there) waits.
                (_, Some(was)) => {
                    rows.push(was.clone());
                    missed.get_or_insert_with(|| {
                        partial.clone().unwrap_or_else(|| {
                            format!("{}#{n} couldn't be read.", r.as_deref().unwrap_or(""))
                        })
                    });
                }
                (_, None) => missed = missed.or_else(|| super::chat::refused(partial.as_deref()?)),
            }
        }
        // Seen open by this session: its branch's live PR then, so kept once closed or merged [D426].
        for p in &mut rows {
            let pk = row_key_for_repo(p, repo, self.chat());
            let was = pk
                .as_ref()
                .and_then(|pk| old.iter().find(|(ok, _)| ok == pk).map(|(_, o)| *o));
            if p["state"] == "open"
                || was.is_some_and(|o| o["live"] == true || o["state"] == "open")
            {
                p["live"] = true.into();
            }
        }
        sort(&mut rows);
        Ok((rows, missed))
    }

    pub(super) fn local_head(&self) -> Option<String> {
        git::read(
            &self.checkout.root,
            &["rev-parse", "HEAD"],
            &AtomicBool::new(false),
        )
        .ok()
        .map(|out| String::from_utf8_lossy(&out).trim().to_string())
    }

    /// One PR's row, from a read of the PR alone (its tab's), kept in `prs.json` beside the others,
    /// so the card and the list never show older facts than its tab. Only the branch's own is added:
    /// another the tab lists opens without joining the card [D283].
    pub(super) fn keep_row(&self, pr: &Value, mine: bool, started_ms: u64) {
        self.keep_row_value(
            super::row::row(pr),
            pr["headRefOid"].clone(),
            mine,
            started_ms,
        );
    }

    pub(super) fn keep_row_value(&self, raw_row: Value, head: Value, mine: bool, started_ms: u64) {
        self.keep_row_value_inner(raw_row, head, mine, started_ms, None);
    }

    pub(super) fn keep_row_value_with_checks_at(
        &self,
        raw_row: Value,
        head: Value,
        mine: bool,
        started_ms: u64,
        checks_started_ms: u64,
    ) {
        self.keep_row_value_inner(raw_row, head, mine, started_ms, Some(checks_started_ms));
    }

    /// Keeps a read in `prs.json` [D1009]: written only when error/branch/head/prs changed or
    /// `okAt` is missing / older than 10 minutes, avoiding idle rewrite broadcasts.
    pub(super) fn keep(&self, read: Read) -> Value {
        let started = take_started(&self.dir).unwrap_or_else(now_ms);
        self.keep_at(read, started, false)
    }

    pub fn list(&self) -> Option<Value> {
        let repo = self.repo.as_ref().filter(|r| r.supports_prs())?;
        let one = self.one();
        let _held = one.lock().unwrap_or_else(|e| e.into_inner());
        clear_dir_caches(&self.dir);
        let started = now_ms();
        let read = match repo.kind {
            Kind::GitHub => match gh(repo, self.account.as_deref()) {
                Some(gh) => self.read_inner(&gh, self.touched(), true),
                None => Err(super::no_gh(repo, self.account.as_deref())),
            },
            _ => self.read_for(repo, self.touched()),
        };
        if read.is_err() {
            let _ = super::create::resolved_attached(&self.dir, &kept(&self.dir));
        }
        let listed = read.is_ok();
        let kept = self.keep_at(read, started, false);
        listed.then(|| kept["prs"].clone())
    }

    fn record_merge(&self, pr: &Value) {
        let (Some(head), Some(commit), Some(base)) = (
            pr["headRefOid"].as_str(),
            pr["mergeCommit"]["oid"].as_str(),
            pr["baseRefName"].as_str(),
        ) else {
            return;
        };
        self.record_merge_oid(head, commit, base);
    }

    pub(super) fn record_merge_oid(&self, head: &str, commit: &str, base: &str) {
        if base != self.base || head.is_empty() || commit.is_empty() {
            return;
        }
        let Some(dir) = self.record.as_deref() else {
            return;
        };
        // Check worktree record before taking locks or spawning git on every poll.
        match worktrees::lands(dir) {
            Ok(Some(known))
                if known.branch.as_deref() == Some(self.branch.as_str())
                    && known.base == self.base_ref
                    && !known
                        .landing
                        .as_ref()
                        .is_some_and(|l| l.head == head && l.commit == commit) => {}
            _ => return,
        }
        // The session's lock before the checkout's, as a turn start and the one button take them.
        let Ok(_one) = worktrees::lock(dir) else {
            return;
        };
        let never = AtomicBool::new(false);
        let Ok(_held) = git::lock(&self.checkout, true, &never) else {
            return;
        };
        // Failure is uncertain, never permission to discard the branch [D181, D1049].
        let _ = worktrees::external_landing(dir, &self.branch, &self.base_ref, head, commit);
    }
}

/// A kept row's PR: its repository's `owner/name` (lower case) when it isn't the session's own,
/// and its number.
pub(super) type Key = (Option<String>, u64);

/// Open first, then the latest, each once by canonical full ref [D256]: the card shows the first few, the PR tab them all.
pub(super) fn sort(rows: &mut Vec<Value>) {
    let mut seen = BTreeSet::new();
    rows.retain(|p| seen.insert(dedup_key(p)));
    rows.sort_by_key(|p| (p["state"] != "open", Reverse(p["updatedAtMs"].as_i64())));
}

/// A row from a repository other than the session's names it from its PR/MR URL [D213].
pub(super) fn mark(mut row: Value, repo: &Repo) -> Value {
    if let Some((host, path, _)) = row["url"].as_str().and_then(super::split_pr_url) {
        if !host.eq_ignore_ascii_case(&repo.host) {
            row["repo"] = format!("{host}/{path}").into();
        } else if !path.eq_ignore_ascii_case(&repo.path) {
            row["repo"] = path.into();
        }
    }
    row
}

pub(super) fn belongs(pr: &Value, repo: &Repo, branch: &str, head_oid: Option<&str>) -> bool {
    if pr["headRefName"] != branch {
        return false;
    }
    if pr["headRepository"]["nameWithOwner"]
        .as_str()
        .is_some_and(|h| h.eq_ignore_ascii_case(&repo.path))
        || head_oid
            .filter(|oid| !oid.is_empty())
            .is_some_and(|oid| pr["headRefOid"].as_str() == Some(oid))
    {
        return true;
    }
    // Fork PR (headRepository differs or was deleted): match on non-default branches.
    !matches!(branch, "" | "main" | "master")
}

/// A session's kept PRs (`prs.json`), or null before any read.
pub fn kept(dir: &Path) -> Value {
    (fs::read(dir.join("prs.json")).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or(Value::Null)
}
