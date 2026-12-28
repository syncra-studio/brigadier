//! Host-agnostic PR/MR write dispatcher [D161, D164–D166, D1030]: each on a PR named
//! `host/owner/name#n` [D159], routing to GitHub, GitLab, or Bitbucket by repository host.

use super::{Kind, Pr, Repo, bitbucket_write, err, github, github_write, gitlab_write, pr_ref};
use crate::git::{self, Checkout, Target};
use crate::projects::Project;
use std::io;
use std::path::Path;

/// The Code Review page's owner [D159]: no session, project or checkout, PRs named whole.
pub const REVIEW: &str = "@";

/// A PR as the Code Review page and every write name it [D159]: `host/owner/name` and its number;
/// None for a bare `n` or `owner/name#n`, which a write refuses.
pub fn qualified(target: &str) -> Option<(String, u64)> {
    let (repo, n) = pr_ref(target)?;
    repo.filter(|r| super::hosted_slug(r)).map(|r| (r, n))
}

/// The name `qualified` takes, from a PR's own page on its host.
pub fn ref_of(url: &str) -> Option<String> {
    let (_, page) = url.split_once("://")?;
    let (at, n) = ["/-/merge_requests/", "/pull-requests/", "/pull/"]
        .iter()
        .find_map(|cut| page.split_once(cut))?;
    let (at, n) = qualified(&format!("{at}#{}", n.split(['/', '?', '#']).next()?))?;
    Some(format!("{at}#{n}"))
}

/// The Code Review page's Pr: no session, project or checkout.
pub(super) fn page(data: &Path) -> Pr {
    let dir = super::dir(data, REVIEW);
    Pr {
        id: REVIEW.into(),
        checkout: Checkout {
            root: dir.clone(),
            git_dir: dir.clone(),
            worktree: false,
        },
        branch: String::new(),
        remote: String::new(),
        base_ref: String::new(),
        base: String::new(),
        repo: None,
        scope: Vec::new(),
        record: None,
        dir,
        data: data.to_path_buf(),
        avatars: data.join("avatars"),
        account: None,
        project: None,
    }
}

/// What a review says when it's sent [D166].
pub enum Verdict {
    Approve,
    Comment,
    Changes,
}

/// A PR in `at` (`host/owner/name`) as `id`'s own tab names it whole, needing no checkout: read
/// and written as its project's account where `at` is the project's, or its card lists a PR of
/// it [D631]; else, as on the page, as any that can read it.
pub fn named(data: &Path, id: &str, at: &str) -> io::Result<Pr> {
    let page = page(data);
    if id == REVIEW {
        return Ok(page);
    }
    let dir = super::dir(data, id);
    let project = match crate::projects::get(data, id) {
        Ok(p) => Some(p),
        Err(_) => {
            let (Target::Session(sid) | Target::Repo(sid, _) | Target::Project(sid)) =
                Target::session(id);
            let project = crate::load(data, sid)?.project;
            project.and_then(|p| crate::projects::get(data, &p).ok())
        }
    };
    let account = project.as_ref().and_then(|p| account(data, p, &dir, at));
    Ok(Pr {
        id: id.into(),
        dir,
        account,
        project: project.map(|p| p.id),
        ..page
    })
}

/// CI for a named PR, including the inbox: its repository's account and separate kept reads.
pub fn actions_for(data: &Path, id: &str, target: &str) -> io::Result<Pr> {
    let (at, _) =
        qualified(target).ok_or_else(|| io::Error::other("A PR is named host/owner/name#n."))?;
    let mut pr = named(data, id, &at)?;
    pr.repo = Some(
        super::repo(&format!("https://{at}"))
            .ok_or_else(|| io::Error::other("Unknown repository host."))?,
    );
    pr.dir = pr
        .dir
        .join("ci")
        .join(brigadier_frames::system::encode(&at));
    Ok(pr)
}

fn account(data: &Path, p: &Project, dir: &Path, at: &str) -> Option<String> {
    crate::projects::account(data, p).ok()??;
    let repo = super::repo(&format!("https://{at}"))?;
    let same = |r: &Repo| r.host == repo.host && r.path.eq_ignore_ascii_case(&repo.path);
    let homes: Vec<Repo> = match p.kind == crate::folder::KIND {
        true => github::homes(data, p).into_iter().map(|(_, r)| r).collect(),
        false => (git::checkout(data, &Target::Project(&p.id)).ok())
            .and_then(github::hosted)
            .map(|(_, r)| r)
            .into_iter()
            .collect(),
    };
    let listed = || {
        let prs = super::listed(dir);
        (prs["prs"].as_array().into_iter().flatten()).any(|row| {
            row["url"]
                .as_str()
                .and_then(super::split_pr_url)
                .is_some_and(|(host, path, _)| {
                    host.eq_ignore_ascii_case(&repo.host) && path.eq_ignore_ascii_case(&repo.path)
                })
        })
    };
    (homes.iter().any(same) || listed())
        .then(|| github::picked(data, &p.id, Some(&repo)))
        .flatten()
        .filter(|_| homes.iter().any(|r| r.host == repo.host))
}

impl Pr {
    fn noted(&self, res: io::Result<()>) -> io::Result<()> {
        if res.is_ok() {
            super::search::note_write(&self.data);
        }
        res
    }

    fn resolve_named(&self, at: &str) -> io::Result<Repo> {
        if !super::hosted_slug(at) {
            return err("A PR is named host/owner/name#n.");
        }
        self.resolve_repo(Some(at))
    }

    pub fn comment(&self, at: &str, number: u64, body: &str) -> io::Result<()> {
        let repo = self.resolve_named(at)?;
        self.noted(match repo.kind {
            Kind::GitHub => github_write::comment(self, at, number, body),
            Kind::GitLab => gitlab_write::comment(&repo, number, body),
            Kind::Bitbucket => bitbucket_write::comment(self, &repo, number, body),
            _ => err("Comments aren't supported on this host yet."),
        })
    }

    pub fn comment_edit(&self, at: &str, number: u64, id: &str, body: &str) -> io::Result<()> {
        let repo = self.resolve_named(at)?;
        self.noted(match repo.kind {
            Kind::GitHub => github_write::comment_edit(self, at, id, body),
            Kind::GitLab => gitlab_write::comment_edit(&repo, number, id, body),
            Kind::Bitbucket => bitbucket_write::comment_edit(self, &repo, number, id, body),
            _ => err("Editing comments isn't supported on this host yet."),
        })
    }

    pub fn comment_delete(&self, at: &str, number: u64, id: &str) -> io::Result<()> {
        let repo = self.resolve_named(at)?;
        self.noted(match repo.kind {
            Kind::GitHub => github_write::comment_delete(self, at, id),
            Kind::GitLab => gitlab_write::comment_delete(&repo, number, id),
            Kind::Bitbucket => bitbucket_write::comment_delete(self, &repo, number, id),
            _ => err("Deleting comments isn't supported on this host yet."),
        })
    }

    pub fn react(
        &self,
        at: &str,
        number: u64,
        subject: &str,
        content: &str,
        on: bool,
    ) -> io::Result<()> {
        let repo = self.resolve_named(at)?;
        self.noted(match repo.kind {
            Kind::GitHub => github_write::react(self, at, subject, content, on),
            Kind::GitLab => gitlab_write::react(&repo, number, subject, content, on),
            Kind::Bitbucket => bitbucket_write::react(),
            _ => err("Reactions aren't supported on this host yet."),
        })
    }

    pub fn edit(
        &self,
        at: &str,
        number: u64,
        title: Option<&str>,
        body: Option<&str>,
    ) -> io::Result<()> {
        let repo = self.resolve_named(at)?;
        self.noted(match repo.kind {
            Kind::GitHub => github_write::edit(self, at, number, title, body),
            Kind::GitLab => gitlab_write::edit(&repo, number, title, body),
            Kind::Bitbucket => bitbucket_write::edit(self, &repo, number, title, body),
            _ => err("Editing pull requests isn't supported on this host yet."),
        })
    }

    pub fn reply(&self, at: &str, number: u64, thread: &str, body: &str) -> io::Result<()> {
        let repo = self.resolve_named(at)?;
        self.noted(match repo.kind {
            Kind::GitHub => github_write::reply(self, at, number, thread, body),
            Kind::GitLab => gitlab_write::reply(&repo, number, thread, body),
            Kind::Bitbucket => bitbucket_write::reply(self, &repo, number, thread, body),
            _ => err("Replying isn't supported on this host yet."),
        })
    }

    pub fn resolve(&self, at: &str, number: u64, thread: &str, resolved: bool) -> io::Result<()> {
        let repo = self.resolve_named(at)?;
        self.noted(match repo.kind {
            Kind::GitHub => github_write::resolve(self, at, thread, resolved),
            Kind::GitLab => gitlab_write::resolve(&repo, number, thread, resolved),
            Kind::Bitbucket => bitbucket_write::resolve(self, &repo, number, thread, resolved),
            _ => err("Resolving threads isn't supported on this host yet."),
        })
    }

    pub fn viewed(&self, at: &str, number: u64, path: &str, viewed: bool) -> io::Result<()> {
        let repo = self.resolve_named(at)?;
        match repo.kind {
            Kind::GitHub => github_write::viewed(self, at, number, path, viewed),
            Kind::GitLab => gitlab_write::viewed(),
            Kind::Bitbucket => bitbucket_write::viewed(),
            _ => Ok(()),
        }
    }

    pub fn pending(
        &self,
        at: &str,
        number: u64,
        path: &str,
        lines: (u64, Option<u64>),
        side: &str,
        body: &str,
    ) -> io::Result<()> {
        let repo = self.resolve_named(at)?;
        self.noted(match repo.kind {
            Kind::GitHub => github_write::pending(self, at, number, path, lines, side, body),
            Kind::GitLab => gitlab_write::pending(&repo, number, path, lines, side, body),
            Kind::Bitbucket => {
                bitbucket_write::pending(self, &repo, number, path, lines, side, body)
            }
            _ => err("Inline comments aren't supported on this host yet."),
        })
    }

    pub fn review(&self, at: &str, number: u64, verdict: Verdict, body: &str) -> io::Result<()> {
        let repo = self.resolve_named(at)?;
        self.noted(match repo.kind {
            Kind::GitHub => github_write::review(self, at, number, verdict, body),
            Kind::GitLab => gitlab_write::review(&repo, number, verdict, body),
            Kind::Bitbucket => bitbucket_write::review(self, &repo, number, verdict, body),
            _ => err("Reviews aren't supported on this host yet."),
        })
    }

    pub fn review_discard(&self, at: &str, number: u64) -> io::Result<()> {
        let repo = self.resolve_named(at)?;
        self.noted(match repo.kind {
            Kind::GitHub => github_write::review_discard(self, at, number),
            Kind::GitLab => gitlab_write::review_discard(),
            Kind::Bitbucket => bitbucket_write::review_discard(),
            _ => err("Pending reviews aren't supported on this host."),
        })
    }

    pub fn reviewers(&self, at: &str, number: u64, add: bool, who: &[&str]) -> io::Result<()> {
        if who.is_empty() || who.iter().any(|w| w.is_empty() || w.starts_with('-')) {
            return err("Name a reviewer.");
        }
        let repo = self.resolve_named(at)?;
        self.noted(match repo.kind {
            Kind::GitHub => github_write::reviewers(self, at, number, add, who),
            Kind::GitLab => gitlab_write::reviewers(&repo, number, add, who),
            Kind::Bitbucket => bitbucket_write::reviewers(self, &repo, number, add, who),
            _ => err("Reviewers aren't supported on this host yet."),
        })
    }

    pub fn merge(&self, at: &str, number: u64, method: &str, head: &str) -> io::Result<()> {
        let repo = self.resolve_named(at)?;
        self.noted(match repo.kind {
            Kind::GitHub => github_write::merge(self, at, number, method, head),
            Kind::GitLab => gitlab_write::merge(&repo, number, method, head),
            Kind::Bitbucket => bitbucket_write::merge(self, &repo, number, method),
            _ => err("Merging isn't supported on this host yet."),
        })
    }

    pub fn automerge(&self, at: &str, number: u64, method: Option<&str>) -> io::Result<()> {
        let repo = self.resolve_named(at)?;
        self.noted(match repo.kind {
            Kind::GitHub => github_write::automerge(self, at, number, method),
            Kind::GitLab => gitlab_write::automerge(&repo, number, method),
            Kind::Bitbucket => bitbucket_write::automerge(),
            _ => err("Auto-merge isn't supported on this host yet."),
        })
    }

    /// Brings the PR's branch up to date with its base on the host. With `head`, only while the
    /// branch still ends there, so commits nobody has looked at are never built on.
    pub fn update_branch(&self, at: &str, number: u64, head: Option<&str>) -> io::Result<()> {
        if head.is_some_and(|h| h.len() < 40 || !h.bytes().all(|b| b.is_ascii_hexdigit())) {
            return err("--head takes a commit's whole id.");
        }
        let repo = self.resolve_named(at)?;
        self.noted(match repo.kind {
            Kind::GitHub => github_write::update_branch(self, at, number, head),
            Kind::GitLab => gitlab_write::update_branch(&repo, number, head),
            Kind::Bitbucket => bitbucket_write::update_branch(),
            _ => err("This remote's host isn't supported yet."),
        })
    }

    pub fn state(&self, at: &str, number: u64, to: &str) -> io::Result<()> {
        let repo = self.resolve_named(at)?;
        self.noted(match repo.kind {
            Kind::GitHub => github_write::state(self, at, number, to),
            Kind::GitLab => gitlab_write::state(&repo, number, to),
            Kind::Bitbucket => bitbucket_write::state(self, &repo, number, to),
            _ => err("State changes aren't supported on this host yet."),
        })
    }
}
