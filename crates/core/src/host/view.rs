//! One PR as the Pull requests tab shows it, through the user's own gh [D1017, D1030]: one GraphQL
//! read for the whole page [D204, D207], its checks bucketed as `gh pr checks` does
//! (`prs::checks_of`), kept in `pr/<n>.json` in the session's folder (`pr/<owner>/<name>/<n>.json`
//! for another repository's [D213]) so the tab paints the last read at once.

use super::prs::{FIELDS, checks_of};
use super::row::{Facts, conflicting, status};
use super::timeline::{bot, hidden, nodes, started_by, state_of, timeline};
use super::{GH_SECS, Gh, Kind, Pr, Repo, err, failed, gh, setup};
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// What the page reads beside the list's fields: GitHub's Conversation, its review threads and the
/// timeline events it draws [D260]; its comments as `talk`, apart from the fields' count of them.
// shortcut: its last 100 commits, comments and timeline items, 50 reviews and 50 threads, until a PR has more.
const PAGE: &str = "id viewerCanUpdate viewerDidAuthor reactionGroups { content viewerHasReacted reactors { totalCount } } autoMergeRequest { mergeMethod enabledBy { login } } pending: reviews(last: 1, states: PENDING) { nodes { id comments { totalCount } } } body createdAt author { login avatarUrl url } repository { url } headRef { name } labels(first: 20) { nodes { name } } additions deletions changedFiles mergeStateStatus reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login avatarUrl } ... on Team { name } ... on Bot { login avatarUrl } } } } latestReviews(first: 20) { nodes { state author { login avatarUrl } } } history: commits(last: 100) { totalCount nodes { commit { oid messageHeadline committedDate author { name user { login } } } } } talk: comments(last: 100) { nodes { id viewerCanUpdate viewerCanDelete reactionGroups { content viewerHasReacted reactors { totalCount } } databaseId body createdAt url isMinimized minimizedReason author { login avatarUrl __typename } } } reviews(last: 50) { nodes { id viewerCanUpdate reactionGroups { content viewerHasReacted reactors { totalCount } } databaseId state body submittedAt url isMinimized minimizedReason author { login avatarUrl __typename } } } reviewThreads(last: 50) { nodes { id isResolved isOutdated diffSide comments(first: 50) { nodes { id viewerCanUpdate viewerCanDelete reactionGroups { content viewerHasReacted reactors { totalCount } } databaseId path line originalLine body createdAt url author { login avatarUrl __typename } pullRequestReview { databaseId state } } } } } timelineItems(last: 100, itemTypes: [HEAD_REF_FORCE_PUSHED_EVENT, REVIEW_REQUESTED_EVENT, REVIEW_DISMISSED_EVENT, DEPLOYED_EVENT, CROSS_REFERENCED_EVENT, MERGED_EVENT, HEAD_REF_DELETED_EVENT, CLOSED_EVENT, REOPENED_EVENT, READY_FOR_REVIEW_EVENT, CONVERT_TO_DRAFT_EVENT]) { nodes { __typename ... on HeadRefForcePushedEvent { id createdAt actor { login avatarUrl __typename } } ... on ReviewRequestedEvent { id createdAt actor { login avatarUrl __typename } requestedReviewer { ... on User { login avatarUrl } ... on Team { name } ... on Bot { login avatarUrl } } } ... on ReviewDismissedEvent { id createdAt actor { login avatarUrl __typename } previousReviewState review { databaseId author { login avatarUrl } } pullRequestCommit { commit { oid } } } ... on DeployedEvent { id createdAt actor { login avatarUrl __typename } deployment { environment latestStatus { environmentUrl logUrl } } } ... on CrossReferencedEvent { id createdAt actor { login avatarUrl __typename } source { ... on PullRequest { number title url state isDraft } ... on Issue { number title url state } } } ... on MergedEvent { id createdAt actor { login avatarUrl __typename } commit { oid } mergeRefName } ... on HeadRefDeletedEvent { id createdAt actor { login avatarUrl __typename } headRefName } ... on ClosedEvent { id createdAt actor { login avatarUrl __typename } } ... on ReopenedEvent { id createdAt actor { login avatarUrl __typename } } ... on ReadyForReviewEvent { id createdAt actor { login avatarUrl __typename } } ... on ConvertToDraftEvent { id createdAt actor { login avatarUrl __typename } } } }";

/// `other`: another repository's `owner/name`, checked to be one (`slug`) [D213]. `what`: `json`
/// for the page, `files.json` for its Files changed [D231].
pub(super) fn kept_path(dir: &Path, other: Option<&str>, number: u64, what: &str) -> PathBuf {
    other
        .map_or(dir.join("pr"), |r| dir.join("pr").join(r))
        .join(format!("{number}.{what}"))
}

pub(super) fn read_kept(path: PathBuf) -> Value {
    (fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or(Value::Null)
}

pub(super) fn keep(path: &Path, value: &Value) {
    let wrote = fs::create_dir_all(path.parent().unwrap_or(path))
        .and_then(|()| crate::write_atomic(path, value.to_string().as_bytes()));
    if let Err(e) = wrote {
        eprintln!("brigadier: keeping {}: {e}", path.display());
    }
}

/// PR `number`'s last read as its tab showed it, or null before any [D207].
pub fn kept_view(dir: &Path, other: Option<&str>, number: u64) -> Value {
    read_kept(kept_path(dir, other, number, "json"))
}

/// PR `number`'s Files changed as last read, or null before any [D231].
pub fn kept_files(dir: &Path, other: Option<&str>, number: u64) -> Value {
    read_kept(kept_path(dir, other, number, "files.json"))
}

/// The open PRs whose tab the session has open (`tabs.json`): the watch reads their pages too [D207].
pub fn tabbed(dir: &Path) -> Vec<(Option<String>, u64)> {
    let tabs: Value = (fs::read(dir.join("tabs.json")).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    (tabs["tabs"].as_array().into_iter().flatten())
        .filter(|t| t["kind"] == "pr")
        .filter_map(|t| super::pr_ref(t["target"].as_str()?))
        .filter(|(other, n)| {
            !matches!(
                kept_view(dir, other.as_deref(), *n)["state"].as_str(),
                Some("merged" | "closed")
            )
        })
        .collect()
}

impl Pr {
    /// The session's repository, or `other` (optionally host-qualified).
    pub(super) fn resolve_repo(&self, other: Option<&str>) -> io::Result<Repo> {
        let repo = (self.repo.as_ref()).map(|r| other.map_or_else(|| r.clone(), |o| r.at(o)));
        let repo = match other.filter(|o| super::hosted_slug(o)) {
            Some(other) => super::repo(&format!("https://{other}")),
            None => repo,
        };
        repo.ok_or_else(|| io::Error::other(super::NO_GH))
    }

    /// The session's repository, or `other` (optionally host-qualified), and its reading account.
    pub(super) fn gh_repo(&self, other: Option<&str>) -> io::Result<(Repo, Gh)> {
        let repo = self.resolve_repo(other)?;
        match gh(&repo, self.pick(&repo)) {
            Some(gh) => Ok((repo, gh)),
            None => err(super::no_gh(&repo, self.pick(&repo))),
        }
    }

    /// PR `number` whole in one read: its facts, checks, reviews, comments, commits and timeline,
    /// kept for its tab's next paint and its row in `prs.json` with it. `head` is the commit it was
    /// read at, which a merge is pinned to [D1077].
    pub fn view(&self, other: Option<&str>, number: u64) -> io::Result<Value> {
        let resolved = self.resolve_repo(other)?;
        match resolved.kind {
            Kind::GitLab => return super::gitlab_view::view(self, &resolved, other, number),
            Kind::Bitbucket => return super::bitbucket_view::view(self, &resolved, other, number),
            Kind::GitHub => {}
            _ => return err("Pull requests aren't supported on this host yet."),
        }
        let (repo, gh) = self.gh_repo(other)?;
        let repo = &repo;
        let query = format!(
            "query($owner: String!, $name: String!) {{ viewer {{ login }} repository(owner: $owner, name: $name) {{ pullRequest(number: {number}) {{ ...F {PAGE} }} }} }} fragment F on PullRequest {{ {FIELDS} }}"
        );
        let started_ms = now_ms();
        let (data, partial) = super::graphql(&gh, repo, &query, &[]).map_err(io::Error::other)?;
        super::avatars::keep(&self.avatars, &data);
        let found = &data["repository"];
        let pr = &found["pullRequest"];
        // Its repository read without it: it isn't there, in words the sidebar drops its pin on (landing/live.tsx).
        if found.is_object() && pr.is_null() {
            return err(format!("No such pull request: #{number}."));
        }
        if !pr.is_object() {
            return err(partial.unwrap_or_else(|| format!("#{number} couldn't be read.")));
        }
        // Any PR the tab lists opens; only the card keeps to the session's [D283, D175].
        let local_head = other.is_none().then(|| self.local_head()).flatten();
        let mine =
            other.is_none() && super::prs::belongs(pr, repo, &self.branch, local_head.as_deref());
        let checks_read = checks_of(pr);
        let checks: Vec<Value> = checks_read.items.iter().map(check).collect();
        let login = |a: &Value| a["login"].clone();
        // A sent review's own words, apart from its line comments; one with none says nothing here.
        // Each kind is numbered apart, so line comments carry an `r` and reviews a `v`.
        let reviews = nodes(&pr["reviews"]);
        let said = (reviews.iter()).filter(|r| {
            r["state"] != "PENDING" && r["body"].as_str().is_some_and(|b| !b.trim().is_empty())
        });
        let threads = nodes(&pr["reviewThreads"]);
        // A line comment carries its thread, which Reply and Resolve name [D166].
        let lines = (threads.iter()).flat_map(|t| {
            nodes(&t["comments"]).into_iter().map(|mut c| {
                (c["thread"], c["resolved"]) = (t["id"].clone(), t["isResolved"].clone());
                c
            })
        });
        let mut comments: Vec<Value> = (nodes(&pr["talk"]).iter().map(|c| ("", c.clone())))
            .chain(lines.map(|c| ("r", c)))
            .chain(said.map(|c| ("v", c.clone())))
            .map(|(tag, c)| {
                json!({"id": format!("{tag}{}", c["databaseId"]), "author": login(&c["author"]),
                    "path": c["path"], "line": c["line"].as_u64().or(c["originalLine"].as_u64()),
                    "body": c["body"], "atMs": ms(&c["createdAt"]).or(ms(&c["submittedAt"])),
                    "url": c["url"],
                    // GitHub's own mark for an app's account: its Bot label.
                    "bot": bot(&c["author"]),
                    // Hidden as GitHub hides it ("outdated", "resolved"…), shown on a click.
                    "minimized": hidden(&c),
                    // What the page's edit, delete, reactions, reply and resolve name [D165, D166].
                    "node": c["id"], "canEdit": c["viewerCanUpdate"] == true,
                    "canDelete": c["viewerCanDelete"] == true, "reactions": reactions(&c),
                    "thread": c["thread"], "resolved": c["resolved"],
                    "pending": c["pullRequestReview"]["state"] == "PENDING"})
            })
            .collect();
        comments.sort_by_key(|c| c["atMs"].as_u64());
        let commits: Vec<Value> = (nodes(&pr["history"]).iter().map(|c| &c["commit"]))
            .map(|c| {
                let author = &c["author"];
                json!({"sha": c["oid"], "message": c["messageHeadline"], "atMs": ms(&c["committedDate"]),
                    "author": author["user"]["login"].as_str().or(author["name"].as_str())})
            })
            .collect();
        let author = pr["author"]["login"].clone();
        // Who's asked, then who has reviewed, as GitHub's Reviewers: the author's own notes aren't one.
        let who = |r: &Value| r["login"].as_str().or(r["name"].as_str()).map(String::from);
        let mut reviewers: Vec<Value> = (nodes(&pr["reviewRequests"]).iter())
            .filter_map(|r| who(&r["requestedReviewer"]))
            .map(|login| json!({"login": login, "state": "requested"}))
            .collect();
        for r in nodes(&pr["latestReviews"]) {
            let state = match r["state"].as_str() {
                Some("APPROVED") => "approved",
                Some("CHANGES_REQUESTED") => "changes",
                Some("COMMENTED") => "commented",
                _ => continue,
            };
            let login = login(&r["author"]);
            if login != author && reviewers.iter().all(|x| x["login"] != login) {
                reviewers.push(json!({"login": login, "state": state}));
            }
        }
        let mut events: Vec<Value> = (nodes(&pr["timelineItems"]).iter())
            .filter_map(event)
            .collect();
        for r in reviews.iter() {
            let kind = match r["state"].as_str() {
                Some("APPROVED") => "approved",
                Some("CHANGES_REQUESTED") => "changes_requested",
                _ => continue,
            };
            events.push(
                json!({"id": format!("v{}", r["databaseId"]), "atMs": ms(&r["submittedAt"]),
                "kind": kind, "actor": login(&r["author"]), "detail": null}),
            );
        }
        events.sort_by_key(|e| std::cmp::Reverse(e["atMs"].as_u64()));
        let state = state_of(pr);
        let count = |s: &str| checks.iter().filter(|c| c["state"] == s).count();
        let (failed, running) = (count("failed"), count("running"));
        let changes_by: Vec<Value> = (reviewers.iter())
            .filter(|r| r["state"] == "changes")
            .map(|r| r["login"].clone())
            .collect();
        let conflicts = conflicting(pr);
        let facts = Facts {
            failed: (checks_read.complete || failed > 0).then_some(failed),
            running: (checks_read.complete || running > 0).then_some(running),
            cancelled: None,
            conflicts,
            changes: !changes_by.is_empty(),
            behind: pr["mergeStateStatus"] == "BEHIND",
        };
        let problem = if pr["state"] == "OPEN" {
            partial.or(checks_read.problem).or(checks_read.error)
        } else {
            partial
        };
        let status = status(state, &facts, pr["reviewDecision"] == "REVIEW_REQUIRED");
        let blocked = failed > 0 || !changes_by.is_empty() || conflicts;
        // Only the branch's own PR is its open one.
        if mine && matches!(state, "open" | "draft") {
            super::note_open(&self.id, &self.branch, Some(number));
        } else if mine && super::open_pr(&self.id, &self.branch) == Some(number) {
            super::note_open(&self.id, &self.branch, None);
        }
        let view = json!({
            "id": number.to_string(), "number": number, "title": pr["title"], "url": pr["url"],
            "ref": format!("{}/{}#{number}", repo.host, repo.path), "node": pr["id"],
            "viewer": data["viewer"]["login"], "canEdit": pr["viewerCanUpdate"] == true,
            "authored": pr["viewerDidAuthor"] == true, "reactions": reactions(pr),
            // The viewer's review not yet sent, with its line comments [D166].
            "pending": pr["pending"]["nodes"].get(0).map(|r| json!({"id": r["id"],
                "count": r["comments"]["totalCount"]})),
            "autoMerge": pr["autoMergeRequest"].as_object().map(|a| json!({
                "method": a["mergeMethod"].as_str().map(str::to_lowercase),
                "by": a["enabledBy"]["login"]})),
            "body": pr["body"], "host": repo.name(), "repo": repo.path, "state": state, "status": status,
            "labels": nodes(&pr["labels"]).iter().map(|l| l["name"].clone()).collect::<Vec<_>>(),
            "blockers": blocked.then(|| json!({"failedChecks": failed, "changesBy": changes_by,
                "conflicts": conflicts})),
            "mergeState": pr["mergeStateStatus"].as_str().map(str::to_lowercase),
            "head": pr["headRefOid"], "branch": pr["headRefName"], "base": pr["baseRefName"],
            // Its diff is the session's own branch's, which the Review tab shows [D204].
            "onBranch": mine,
            "openedBy": author, "openedAtMs": ms(&pr["createdAt"]),
            // Their pages on the host, which the tab's header opens [D656].
            // A deleted branch has no page.
            "links": {"author": pr["author"]["url"], "repo": pr["repository"]["url"],
                "branch": (pr["headRepository"]["url"].as_str()).zip(pr["headRef"]["name"].as_str())
                    .map(|(repo, branch)| format!("{repo}/tree/{}", crate::adapters::encode(branch)))},
            "checkedAtMs": now_ms(), "problem": problem,
            "additions": pr["additions"], "deletions": pr["deletions"], "files": pr["changedFiles"],
            "commitCount": pr["history"]["totalCount"], "commits": commits,
            "reviewers": reviewers, "checks": checks, "comments": comments, "events": events,
            "timeline": timeline(pr, &commits, &reviews, &threads),
            // The viewer's unsent review's threads, which the Conversation leaves out, for Changes.
            "drafts": (reviews.iter()).filter(|r| r["state"] == "PENDING")
                .flat_map(|r| started_by(r, &threads)).collect::<Vec<_>>(),
        });
        keep(&kept_path(&self.dir, other, number, "json"), &view);
        self.keep_row(pr, mine, started_ms);
        Ok(view)
    }
}

impl Pr {
    /// People and teams `text` finds who can review PR `at`'s repository, for Request reviewers and
    /// @mentions [D165]. Teams only where the owner is an organization.
    pub fn users(&self, at: &str, text: &str) -> io::Result<Value> {
        let resolved = self.resolve_repo(Some(at))?;
        match resolved.kind {
            Kind::GitLab => return super::gitlab_search::users(&resolved, text),
            Kind::Bitbucket => return super::bitbucket_search::users(self, &resolved, text),
            Kind::GitHub => {}
            _ => return Ok(json!([])),
        }
        let (repo, gh) = self.gh_repo(Some(at))?;
        let query = "query($owner: String!, $name: String!, $q: String!) { repository(owner: $owner, name: $name) { assignableUsers(query: $q, first: 20) { nodes { login name avatarUrl } } } organization(login: $owner) { teams(query: $q, first: 10) { nodes { slug name } } } }";
        let (data, _) =
            super::graphql(&gh, &repo, query, &[("q", text)]).map_err(io::Error::other)?;
        super::avatars::keep(&self.avatars, &data);
        let owner = repo.path.split('/').next().unwrap_or("");
        let users = nodes(&data["repository"]["assignableUsers"])
            .into_iter()
            .map(|u| json!({"login": u["login"], "name": u["name"]}));
        let teams = nodes(&data["organization"]["teams"]).into_iter().map(|t| {
            json!({"login": format!("{owner}/{}", t["slug"].as_str().unwrap_or("")),
                "name": t["name"], "team": true})
        });
        Ok(json!(users.chain(teams).collect::<Vec<_>>()))
    }

    /// PR `at#number`'s stack [D165]: the open PR its base is the head of, and the open ones built
    /// on its head. Reuses `branch`/`base` from `kept_view` when available.
    pub fn stack(&self, at: &str, number: u64) -> io::Result<Value> {
        let resolved = self.resolve_repo(Some(at))?;
        match resolved.kind {
            Kind::GitLab => return super::gitlab_search::stack(self, &resolved, at, number),
            Kind::Bitbucket => return super::bitbucket_search::stack(self, &resolved, at, number),
            Kind::GitHub => {}
            _ => return Ok(json!({"below": [], "above": []})),
        }
        let (repo, gh) = self.gh_repo(Some(at))?;
        let cached = [Some(at), None].into_iter().find_map(|other| {
            if other.is_none()
                && !self
                    .repo
                    .as_ref()
                    .is_some_and(|r| r.key().eq_ignore_ascii_case(at))
            {
                return None;
            }
            let kept = kept_view(&self.dir, other, number);
            Some((
                kept["branch"]
                    .as_str()
                    .filter(|s| !s.is_empty())?
                    .to_string(),
                kept["base"].as_str().filter(|s| !s.is_empty())?.to_string(),
            ))
        });
        let (head, base) = match cached {
            Some(pair) => pair,
            None => {
                let query = format!(
                    "query($owner: String!, $name: String!) {{ repository(owner: $owner, name: $name) {{ pullRequest(number: {number}) {{ headRefName baseRefName }} }} }}"
                );
                let (data, partial) =
                    super::graphql(&gh, &repo, &query, &[]).map_err(io::Error::other)?;
                let pr = &data["repository"]["pullRequest"];
                let (Some(h), Some(b)) = (pr["headRefName"].as_str(), pr["baseRefName"].as_str())
                else {
                    return err(partial.unwrap_or_else(|| format!("#{number} couldn't be read.")));
                };
                (h.to_string(), b.to_string())
            }
        };
        const ROW: &str = "nodes { number title url state isDraft headRefName baseRefName }";
        let query = format!(
            "query($owner: String!, $name: String!, $head: String!, $base: String!) {{ repository(owner: $owner, name: $name) {{ below: pullRequests(headRefName: $base, states: OPEN, first: 5) {{ {ROW} }} above: pullRequests(baseRefName: $head, states: OPEN, first: 20) {{ {ROW} }} }} }}"
        );
        let (data, _) = super::graphql(&gh, &repo, &query, &[("head", &head), ("base", &base)])
            .map_err(io::Error::other)?;
        let row = |p: Value| {
            json!({"ref": format!("{at}#{}", p["number"]), "number": p["number"],
            "title": p["title"], "url": p["url"], "state": state_of(&p),
            "head": p["headRefName"], "base": p["baseRefName"]})
        };
        let list = |key: &str| {
            nodes(&data["repository"][key])
                .into_iter()
                .map(row)
                .collect::<Vec<_>>()
        };
        Ok(json!({"below": list("below"), "above": list("above")}))
    }

    /// The paths PR `at#number`'s head marks `linguist-generated` in its `.gitattributes`, for
    /// Changes' "filter generated" [D166]; none without one.
    pub fn generated(&self, at: &str, number: u64) -> io::Result<Value> {
        let resolved = self.resolve_repo(Some(at))?;
        match resolved.kind {
            Kind::GitLab => return super::gitlab_search::generated(&resolved, number),
            Kind::Bitbucket => return super::bitbucket_search::generated(self, &resolved, number),
            Kind::GitHub => {}
            _ => return Ok(json!([])),
        }
        let (repo, gh) = self.gh_repo(Some(at))?;
        let mut command = gh.command();
        command.args([
            "api",
            "--hostname",
            &repo.host,
            "-H",
            "Accept: application/vnd.github.raw",
        ]);
        command.arg(format!(
            "repos/{}/contents/.gitattributes?ref=refs/pull/{number}/head",
            repo.path
        ));
        let out = setup::run(&mut command, GH_SECS).map_err(io::Error::other)?;
        let text = String::from_utf8_lossy(&out.stdout);
        if !out.status.success() {
            return match failed(&out) {
                why if why.contains("404") || why.contains("Not Found") => Ok(json!([])),
                why => err(why),
            };
        }
        Ok(json!(parse_gitattributes(&text)))
    }
}

pub(super) fn parse_gitattributes(text: &str) -> Vec<String> {
    text.lines()
        .filter_map(|l| {
            let mut words = l.split_whitespace();
            let path = words.next().filter(|p| !p.starts_with('#'))?;
            let on = words.any(|w| w == "linguist-generated" || w == "linguist-generated=true");
            on.then(|| path.to_string())
        })
        .collect()
}

/// A PR's, comment's or review's reactions that anyone gave, and whether the viewer did [D165].
fn reactions(on: &Value) -> Vec<Value> {
    (on["reactionGroups"].as_array().into_iter().flatten())
        .filter(|g| g["reactors"]["totalCount"].as_u64().unwrap_or(0) > 0)
        .map(|g| {
            json!({"content": g["content"], "count": g["reactors"]["totalCount"],
            "mine": g["viewerHasReacted"]})
        })
        .collect()
}

/// One check as the tab shows it.
fn check(c: &Value) -> Value {
    let state = match c["bucket"].as_str() {
        // A cancelled check didn't pass, so it can't let Merge on.
        Some("fail" | "cancel") => "failed",
        Some("pending") => "running",
        Some("skipping") => "skipped",
        _ => "passed",
    };
    let link = c["link"].as_str().unwrap_or("");
    let took = ms(&c["completedAt"])
        .zip(ms(&c["startedAt"]))
        .map(|(end, start)| end.saturating_sub(start));
    // Its link names its run; one with none is known by its workflow and name.
    let id = match link {
        "" => format!(
            "{}/{}",
            c["workflow"].as_str().unwrap_or(""),
            c["name"].as_str().unwrap_or("")
        ),
        link => link.to_string(),
    };
    json!({"id": id, "name": c["name"], "state": state, "durationMs": took,
        "logTail": null, "url": c["link"], "atMs": ms(&c["completedAt"]).or(ms(&c["startedAt"]))})
}

/// A timeline item the tab names; the rest (labels, references…) are left out.
fn event(e: &Value) -> Option<Value> {
    let kind = match e["__typename"].as_str()? {
        "HeadRefForcePushedEvent" => "force_pushed",
        "ReviewRequestedEvent" => "review_requested",
        "MergedEvent" => "merged",
        "ClosedEvent" => "closed",
        "ReopenedEvent" => "reopened",
        "ReadyForReviewEvent" => "ready",
        "ConvertToDraftEvent" => "draft",
        _ => return None,
    };
    let asked = &e["requestedReviewer"];
    let detail = asked["login"].as_str().or(asked["name"].as_str());
    Some(
        json!({"id": e["id"], "atMs": ms(&e["createdAt"]), "kind": kind,
        "actor": e["actor"]["login"], "detail": detail}),
    )
}

/// GitHub's `2026-11-11T13:49:58Z` as Unix ms; anything else is unknown.
pub(super) fn ms(at: &Value) -> Option<u64> {
    crate::adapters::iso_ms(at.as_str()?)
}

pub(super) fn now_ms() -> u64 {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    now.map_or(0, |d| d.as_millis() as u64)
}
