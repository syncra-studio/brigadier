//! What each pull requests folder lists: its filter, states, search query, project, account,
//! whether drafts show, and the PRs the user dismissed from it. Kept by the folder's id, or by the
//! space's for the folder that shows by itself, so the desktop and the phone show the same list.

use super::{INBOX, Live, Saved, check_id, err};
use crate::host;
use brigadier_frames::log::now_ms;
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::BTreeMap;
use std::io;

/// Proposed: a folder keeps this many dismissed PRs, the oldest dropped first.
const DISMISSED: usize = 200;
const QUERY_MAX: usize = 500;
const ACCOUNT_MAX: usize = 120;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Default, Debug)]
#[serde(rename_all = "lowercase")]
pub enum PullFilter {
    /// Its review waits on you or your team.
    Review,
    /// You opened it.
    Authored,
    /// You opened it, were asked, named or wrote on it.
    #[default]
    Involved,
    /// Every pull request in scope.
    All,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
#[serde(rename_all = "lowercase")]
pub enum PullState {
    Open,
    Closed,
    Merged,
}

fn default_states() -> Vec<PullState> {
    vec![PullState::Open]
}

fn is_default_states(states: &[PullState]) -> bool {
    states == [PullState::Open]
}

fn normalize_states(states: &[PullState]) -> Vec<PullState> {
    let mut out = Vec::new();
    for state in [PullState::Open, PullState::Closed, PullState::Merged] {
        if states.contains(&state) {
            out.push(state);
        }
    }
    if out.is_empty() {
        out.push(PullState::Open);
    }
    out
}

/// How a PR stood when it was dismissed: it shows again once something here is worse or new.
#[derive(Serialize, Deserialize, Clone, PartialEq, Default, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct DismissedPr {
    pub at_ms: u64,
    pub head: Option<String>,
    pub failed: u64,
    pub conflicts: bool,
    pub unresolved: u64,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct PullFolderPrefs {
    pub filter: PullFilter,
    pub include_drafts: bool,
    /// Which states to show; omitted in older saved files, which load as `[Open]`.
    #[serde(default = "default_states", skip_serializing_if = "is_default_states")]
    pub states: Vec<PullState>,
    /// Free search text and host qualifiers kept for this folder.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub query: String,
    /// Project scope: None = this space's projects, Some("all") = all repositories, Some(id) = one project.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    /// Signed-in host account login, or None for all accounts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    /// By the PR's whole name, `host/owner/name#n`.
    pub dismissed: BTreeMap<String, DismissedPr>,
}

impl Default for PullFolderPrefs {
    fn default() -> Self {
        Self {
            filter: PullFilter::Involved,
            include_drafts: true,
            states: default_states(),
            query: String::new(),
            project: None,
            account: None,
            dismissed: BTreeMap::new(),
        }
    }
}

impl PullFolderPrefs {
    /// Normalizes and validates every field before saving.
    pub fn clean(&mut self) -> io::Result<()> {
        self.states = normalize_states(&self.states);
        self.query = self.query.trim().to_string();
        if self.query.len() > QUERY_MAX || self.query.chars().any(char::is_control) {
            return err("Search query is too long or invalid.");
        }
        if let Some(project) = self.project.take() {
            let trimmed = project.trim();
            if !trimmed.is_empty() && trimmed != "space" {
                if trimmed != "all" {
                    check_id(trimmed)?;
                }
                self.project = Some(trimmed.into());
            }
        }
        if let Some(account) = self.account.take() {
            let trimmed = account.trim();
            if !trimmed.is_empty() && trimmed != "all" {
                if trimmed.len() > ACCOUNT_MAX
                    || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
                {
                    return err("Invalid account name.");
                }
                self.account = Some(trimmed.into());
            }
        }
        Ok(())
    }

    /// The searches the folder lists for `repos` (one per selected state), matching `pullsQueries`
    /// in `app/shared/live-folders.ts`.
    pub fn queries_with(&self, repos: &[String], allow_unscoped: bool) -> Vec<String> {
        let extra = self.query.trim();
        let mut unique_repos: Vec<&str> = Vec::with_capacity(repos.len());
        for repo in repos {
            if !unique_repos
                .iter()
                .any(|seen| seen.eq_ignore_ascii_case(repo))
            {
                unique_repos.push(repo.as_str());
            }
        }
        if unique_repos.is_empty()
            && !(allow_unscoped && (self.filter != PullFilter::All || !extra.is_empty()))
        {
            return Vec::new();
        }
        let role = match self.filter {
            PullFilter::Review => "review-requested:@me",
            PullFilter::Authored => "author:@me",
            PullFilter::Involved => "involves:@me",
            PullFilter::All => "",
        };
        normalize_states(&self.states)
            .into_iter()
            .filter_map(|each| {
                let state = match each {
                    PullState::Open => "is:open",
                    PullState::Closed => "is:closed is:unmerged",
                    PullState::Merged => "is:merged",
                };
                let drafts = if !self.include_drafts && each != PullState::Merged {
                    "draft:false"
                } else {
                    ""
                };
                let mut parts: Vec<String> = Vec::new();
                parts.push(state.into());
                if !role.is_empty() {
                    parts.push(role.into());
                }
                if !drafts.is_empty() {
                    parts.push(drafts.into());
                }
                for repo in &unique_repos {
                    parts.push(format!("repo:{repo}"));
                }
                if !extra.is_empty() {
                    parts.push(extra.into());
                }
                (!parts.is_empty()).then(|| parts.join(" "))
            })
            .collect()
    }

    /// The search the folder lists, before its `repo:` words.
    #[allow(dead_code)]
    pub fn query(&self) -> String {
        self.queries_with(&[], true)
            .into_iter()
            .next()
            .unwrap_or_default()
    }
}

const USAGE: &str = "usage: folder pulls <space or folder id> filter review|authored|involved|all, drafts on|off, states open|closed|merged..., query <text>, project space|all|<id>, account all|<login>, set <json>, dismiss <ref> [--head <sha>] [--failed <n>] [--conflicts] [--unresolved <n>], or restore <ref>|all";

fn some_option<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

#[derive(Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct PrefsPatch {
    filter: Option<PullFilter>,
    include_drafts: Option<bool>,
    states: Option<Vec<PullState>>,
    query: Option<String>,
    #[serde(default, deserialize_with = "some_option")]
    project: Option<Option<String>>,
    #[serde(default, deserialize_with = "some_option")]
    account: Option<Option<String>>,
}

impl Default for PrefsPatch {
    fn default() -> Self {
        Self {
            filter: None,
            include_drafts: None,
            states: None,
            query: None,
            project: None,
            account: None,
        }
    }
}

impl Saved {
    /// Whether `id` can keep these: a space, the Inbox, or a kept pull requests folder.
    fn has_pulls(&self, id: &str) -> bool {
        id == INBOX
            || self.spaces.iter().any(|s| s.id == id)
            || (self.folders.iter()).any(|f| f.id == id && f.live == Some(Live::Pulls))
    }

    /// `folder pulls <id> …`: the change `words` ask for.
    pub fn set_pulls(&mut self, id: &str, words: &[String]) -> io::Result<()> {
        check_id(id)?;
        if !self.has_pulls(id) {
            return err(format!("no space or pull requests folder {id:?}"));
        }
        let mut prefs = self.pull_prefs.get(id).cloned().unwrap_or_default();
        let words: Vec<&str> = words.iter().map(String::as_str).collect();
        match words[..] {
            ["filter", filter] => {
                prefs.filter = match filter {
                    "review" => PullFilter::Review,
                    "authored" => PullFilter::Authored,
                    "involved" => PullFilter::Involved,
                    "all" => PullFilter::All,
                    _ => return err(USAGE),
                }
            }
            ["drafts", on @ ("on" | "off")] => prefs.include_drafts = on == "on",
            ["states", ref list @ ..] if !list.is_empty() => {
                let mut parsed = Vec::with_capacity(list.len());
                for item in list {
                    parsed.push(match *item {
                        "open" => PullState::Open,
                        "closed" => PullState::Closed,
                        "merged" => PullState::Merged,
                        _ => return err(USAGE),
                    });
                }
                prefs.states = parsed;
            }
            ["query"] => prefs.query.clear(),
            ["query", text] => prefs.query = text.into(),
            ["project", project] => prefs.project = Some(project.into()),
            ["account", account] => prefs.account = Some(account.into()),
            ["set", raw] => {
                let patch: PrefsPatch = serde_json::from_str(raw)
                    .map_err(|e| io::Error::other(format!("bad prefs: {e}")))?;
                if let Some(filter) = patch.filter {
                    prefs.filter = filter;
                }
                if let Some(drafts) = patch.include_drafts {
                    prefs.include_drafts = drafts;
                }
                if let Some(states) = patch.states {
                    prefs.states = states;
                }
                if let Some(query) = patch.query {
                    prefs.query = query;
                }
                if let Some(project) = patch.project {
                    prefs.project = project;
                }
                if let Some(account) = patch.account {
                    prefs.account = account;
                }
            }
            ["dismiss", name, ref flags @ ..] => {
                if host::qualified(name).is_none() {
                    return err("Name the pull request whole: host/owner/name#number.");
                }
                prefs.dismissed.insert(name.into(), dismissed(flags)?);
                while prefs.dismissed.len() > DISMISSED {
                    let oldest = prefs.dismissed.iter().min_by_key(|(_, d)| d.at_ms);
                    let oldest = oldest.map(|(name, _)| name.clone());
                    prefs.dismissed.remove(&oldest.unwrap_or_default());
                }
            }
            ["restore", "all"] => prefs.dismissed.clear(),
            ["restore", name] => drop(prefs.dismissed.remove(name)),
            _ => return err(USAGE),
        }
        prefs.clean()?;
        if prefs == PullFolderPrefs::default() {
            self.pull_prefs.remove(id);
        } else {
            self.pull_prefs.insert(id.into(), prefs);
        }
        Ok(())
    }

    /// The settings of folders and spaces that are gone go too.
    pub(super) fn tidy_pulls(&mut self) {
        let mut prefs = std::mem::take(&mut self.pull_prefs);
        prefs.retain(|id, _| self.has_pulls(id));
        self.pull_prefs = prefs;
    }
}

fn dismissed(flags: &[&str]) -> io::Result<DismissedPr> {
    let mut pr = DismissedPr {
        at_ms: now_ms(),
        ..Default::default()
    };
    let count = |n: Option<&&str>| match n.and_then(|n| n.parse().ok()) {
        Some(n) => Ok(n),
        None => err(USAGE),
    };
    let mut rest = flags.iter();
    while let Some(flag) = rest.next() {
        match *flag {
            "--head" => {
                let sha = (rest.next()).filter(|h| h.bytes().all(|b| b.is_ascii_hexdigit()));
                let Some(sha) = sha else { return err(USAGE) };
                pr.head = Some(sha.to_string());
            }
            "--failed" => pr.failed = count(rest.next())?,
            "--unresolved" => pr.unresolved = count(rest.next())?,
            "--conflicts" => pr.conflicts = true,
            _ => return err(USAGE),
        }
    }
    Ok(pr)
}
