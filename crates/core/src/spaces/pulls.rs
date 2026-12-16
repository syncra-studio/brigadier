//! What each pull requests folder lists: its filter, whether drafts show, and the PRs the user
//! dismissed from it. Kept by the folder's id, or by the space's for the folder that shows by itself,
//! so the desktop and the phone show the same list.

use super::{INBOX, Live, Saved, check_id, err};
use crate::host;
use brigadier_frames::log::now_ms;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io;

/// Proposed: a folder keeps this many dismissed PRs, the oldest dropped first.
const DISMISSED: usize = 200;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Default, Debug)]
#[serde(rename_all = "lowercase")]
pub enum PullFilter {
    /// Its review waits on you or your team.
    Review,
    /// You opened it.
    Authored,
    /// You opened it, were asked, named or wrote on it.
    #[default]
    Involved,
    /// Every open one.
    All,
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
    /// By the PR's whole name, `host/owner/name#n`.
    pub dismissed: BTreeMap<String, DismissedPr>,
}

impl Default for PullFolderPrefs {
    fn default() -> Self {
        Self {
            filter: PullFilter::Involved,
            include_drafts: true,
            dismissed: BTreeMap::new(),
        }
    }
}

impl PullFolderPrefs {
    /// The search the folder lists, before its `repo:` words.
    pub fn query(&self) -> String {
        let of = match self.filter {
            PullFilter::Review => "is:open review-requested:@me",
            PullFilter::Authored => "is:open author:@me",
            PullFilter::Involved => "is:open involves:@me",
            PullFilter::All => "is:open",
        };
        let drafts = if self.include_drafts {
            ""
        } else {
            " draft:false"
        };
        format!("{of}{drafts}")
    }
}

const USAGE: &str = "usage: folder pulls <space or folder id> filter review|authored|involved|all, drafts on|off, dismiss <ref> [--head <sha>] [--failed <n>] [--conflicts] [--unresolved <n>], or restore <ref>|all";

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
