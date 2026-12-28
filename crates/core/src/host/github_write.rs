//! GitHub PR write mutations through the user's own `gh` [D161, D164–D166].

use super::write::Verdict;
use super::{GH_SECS, Gh, Pr, Repo, err, failed};
use brigadier_frames::system;
use serde_json::Value;
use std::io;
use std::sync::atomic::AtomicBool;

/// GitHub's reactions [D165].
const REACTIONS: [&str; 8] = [
    "THUMBS_UP",
    "THUMBS_DOWN",
    "LAUGH",
    "HOORAY",
    "CONFUSED",
    "HEART",
    "ROCKET",
    "EYES",
];

fn on(pr: &Pr, at: &str) -> io::Result<(Repo, Gh)> {
    pr.gh_repo(Some(at))
}

fn gh_pr(
    pr: &Pr,
    at: &str,
    number: u64,
    verb: &str,
    args: &[&str],
    body: Option<&str>,
) -> io::Result<String> {
    let (_, gh) = on(pr, at)?;
    let mut command = gh.command();
    command
        .args(["pr", verb, &number.to_string(), "-R", at])
        .args(args);
    let out = system::run_fed(&mut command, GH_SECS, &AtomicBool::new(false), body)
        .map_err(io::Error::other)?;
    match out.status.success() {
        true => Ok(String::from_utf8_lossy(&out.stdout).trim().to_string()),
        false => err(failed(&out)),
    }
}

fn mutate_with(repo: &Repo, gh: &Gh, mutation: &str, vars: &[(&str, &str)]) -> io::Result<Value> {
    match super::graphql(gh, repo, mutation, vars) {
        Ok((_, Some(why))) | Err(why) => err(why),
        Ok((data, None)) => Ok(data),
    }
}

fn mutate(pr: &Pr, at: &str, mutation: &str, vars: &[(&str, &str)]) -> io::Result<Value> {
    let (repo, gh) = on(pr, at)?;
    mutate_with(&repo, &gh, mutation, vars)
}

fn ids_with(repo: &Repo, gh: &Gh, number: u64) -> io::Result<(String, Option<String>)> {
    let query = format!(
        "query($owner: String!, $name: String!) {{ repository(owner: $owner, name: $name) {{ pullRequest(number: {number}) {{ id reviews(last: 1, states: PENDING) {{ nodes {{ id }} }} }} }} }}"
    );
    let (data, partial) = super::graphql(gh, repo, &query, &[]).map_err(io::Error::other)?;
    let pr = &data["repository"]["pullRequest"];
    let Some(id) = pr["id"].as_str() else {
        return err(partial.unwrap_or_else(|| format!("#{number} couldn't be read.")));
    };
    let pending = pr["reviews"]["nodes"][0]["id"].as_str().map(String::from);
    Ok((id.to_string(), pending))
}

fn cached_node(pr: &Pr, at: &str, number: u64) -> Option<String> {
    [Some(at), None].into_iter().find_map(|other| {
        if other.is_none()
            && !pr
                .repo
                .as_ref()
                .is_some_and(|r| r.key().eq_ignore_ascii_case(at))
        {
            return None;
        }
        super::kept_view(&pr.dir, other, number)["node"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(String::from)
    })
}

pub(super) fn comment(pr: &Pr, at: &str, number: u64, body: &str) -> io::Result<()> {
    gh_pr(pr, at, number, "comment", &["--body-file", "-"], Some(body)).map(drop)
}

pub(super) fn comment_edit(pr: &Pr, at: &str, id: &str, body: &str) -> io::Result<()> {
    let (call, key) = match kind(id)? {
        "IC" => ("updateIssueComment", "id"),
        "PRRC" => (
            "updatePullRequestReviewComment",
            "pullRequestReviewCommentId",
        ),
        _ => ("updatePullRequestReview", "pullRequestReviewId"),
    };
    let m = format!(
        "mutation($id: ID!, $body: String!) {{ {call}(input: {{{key}: $id, body: $body}}) {{ clientMutationId }} }}"
    );
    mutate(pr, at, &m, &[("id", id), ("body", body)]).map(drop)
}

pub(super) fn comment_delete(pr: &Pr, at: &str, id: &str) -> io::Result<()> {
    let call = match kind(id)? {
        "IC" => "deleteIssueComment",
        "PRRC" => "deletePullRequestReviewComment",
        _ => return err("A sent review can't be deleted."),
    };
    let m = format!("mutation($id: ID!) {{ {call}(input: {{id: $id}}) {{ clientMutationId }} }}");
    mutate(pr, at, &m, &[("id", id)]).map(drop)
}

pub(super) fn react(pr: &Pr, at: &str, subject: &str, content: &str, on: bool) -> io::Result<()> {
    let content = content.to_ascii_uppercase();
    if !REACTIONS.contains(&content.as_str()) {
        return err(format!("{content} isn't a reaction GitHub has."));
    }
    let call = if on { "addReaction" } else { "removeReaction" };
    let m = format!(
        "mutation($id: ID!) {{ {call}(input: {{subjectId: $id, content: {content}}}) {{ clientMutationId }} }}"
    );
    mutate(pr, at, &m, &[("id", subject)]).map(drop)
}

pub(super) fn edit(
    pr: &Pr,
    at: &str,
    number: u64,
    title: Option<&str>,
    body: Option<&str>,
) -> io::Result<()> {
    match (title, body) {
        (Some(title), _) => gh_pr(pr, at, number, "edit", &["--title", title], None),
        (None, Some(body)) => gh_pr(pr, at, number, "edit", &["--body-file", "-"], Some(body)),
        (None, None) => return err("Nothing to change."),
    }
    .map(drop)
}

pub(super) fn reply(pr: &Pr, at: &str, number: u64, thread: &str, body: &str) -> io::Result<()> {
    let (repo, gh) = on(pr, at)?;
    let (_, pending) = ids_with(&repo, &gh, number)?;
    let mut vars = vec![("thread", thread), ("body", body)];
    let (declared, into) = match &pending {
        Some(review) => {
            vars.push(("review", review));
            (", $review: ID!", ", pullRequestReviewId: $review")
        }
        None => ("", ""),
    };
    let m = format!(
        "mutation($thread: ID!, $body: String!{declared}) {{ addPullRequestReviewThreadReply(input: {{pullRequestReviewThreadId: $thread, body: $body{into}}}) {{ clientMutationId }} }}"
    );
    mutate_with(&repo, &gh, &m, &vars).map(drop)
}

pub(super) fn resolve(pr: &Pr, at: &str, thread: &str, resolved: bool) -> io::Result<()> {
    let call = if resolved {
        "resolveReviewThread"
    } else {
        "unresolveReviewThread"
    };
    let m =
        format!("mutation($id: ID!) {{ {call}(input: {{threadId: $id}}) {{ clientMutationId }} }}");
    mutate(pr, at, &m, &[("id", thread)]).map(drop)
}

pub(super) fn viewed(pr: &Pr, at: &str, number: u64, path: &str, viewed: bool) -> io::Result<()> {
    let (repo, gh) = on(pr, at)?;
    let id = match cached_node(pr, at, number) {
        Some(id) => id,
        None => ids_with(&repo, &gh, number)?.0,
    };
    let call = if viewed {
        "markFileAsViewed"
    } else {
        "unmarkFileAsViewed"
    };
    let m = format!(
        "mutation($pr: ID!, $path: String!) {{ {call}(input: {{pullRequestId: $pr, path: $path}}) {{ clientMutationId }} }}"
    );
    mutate_with(&repo, &gh, &m, &[("pr", &id), ("path", path)]).map(drop)
}

pub(super) fn pending(
    pr: &Pr,
    at: &str,
    number: u64,
    path: &str,
    (line, start): (u64, Option<u64>),
    side: &str,
    body: &str,
) -> io::Result<()> {
    let side = side.to_ascii_uppercase();
    if !matches!(side.as_str(), "LEFT" | "RIGHT") {
        return err("A side is LEFT or RIGHT.");
    }
    let (repo, gh) = on(pr, at)?;
    let (pr_id, pending) = ids_with(&repo, &gh, number)?;
    let review = match pending {
        Some(review) => review,
        None => {
            let m = "mutation($pr: ID!) { addPullRequestReview(input: {pullRequestId: $pr}) { pullRequestReview { id } } }";
            let data = mutate_with(&repo, &gh, m, &[("pr", &pr_id)])?;
            let id = &data["addPullRequestReview"]["pullRequestReview"]["id"];
            match id.as_str() {
                Some(id) => id.to_string(),
                None => return err("GitHub started no review."),
            }
        }
    };
    let from = start
        .map(|s| format!(", startLine: {s}, startSide: {side}"))
        .unwrap_or_default();
    let m = format!(
        "mutation($review: ID!, $path: String!, $body: String!) {{ addPullRequestReviewThread(input: {{pullRequestReviewId: $review, path: $path, body: $body, line: {line}, side: {side}{from}}}) {{ clientMutationId }} }}"
    );
    mutate_with(
        &repo,
        &gh,
        &m,
        &[("review", &review), ("path", path), ("body", body)],
    )
    .map(drop)
}

pub(super) fn review(
    pr: &Pr,
    at: &str,
    number: u64,
    verdict: Verdict,
    body: &str,
) -> io::Result<()> {
    let event = match verdict {
        Verdict::Approve => "APPROVE",
        Verdict::Comment => "COMMENT",
        Verdict::Changes => "REQUEST_CHANGES",
    };
    let (repo, gh) = on(pr, at)?;
    let (pr_id, pending) = ids_with(&repo, &gh, number)?;
    match pending {
        Some(review) => {
            let m = format!(
                "mutation($review: ID!, $body: String!) {{ submitPullRequestReview(input: {{pullRequestReviewId: $review, event: {event}, body: $body}}) {{ clientMutationId }} }}"
            );
            mutate_with(&repo, &gh, &m, &[("review", &review), ("body", body)])
        }
        None => {
            let m = format!(
                "mutation($pr: ID!, $body: String!) {{ addPullRequestReview(input: {{pullRequestId: $pr, event: {event}, body: $body}}) {{ clientMutationId }} }}"
            );
            mutate_with(&repo, &gh, &m, &[("pr", &pr_id), ("body", body)])
        }
    }
    .map(drop)
}

pub(super) fn review_discard(pr: &Pr, at: &str, number: u64) -> io::Result<()> {
    let (repo, gh) = on(pr, at)?;
    let Some(review) = ids_with(&repo, &gh, number)?.1 else {
        return err("There's no pending review.");
    };
    let m = "mutation($review: ID!) { deletePullRequestReview(input: {pullRequestReviewId: $review}) { clientMutationId } }";
    mutate_with(&repo, &gh, m, &[("review", &review)]).map(drop)
}

pub(super) fn reviewers(pr: &Pr, at: &str, number: u64, add: bool, who: &[&str]) -> io::Result<()> {
    let flag = if add {
        "--add-reviewer"
    } else {
        "--remove-reviewer"
    };
    gh_pr(pr, at, number, "edit", &[flag, &who.join(",")], None).map(drop)
}

pub(super) fn merge(pr: &Pr, at: &str, number: u64, method: &str, head: &str) -> io::Result<()> {
    let method = method_flag(method)?;
    if head.len() < 7 || !head.chars().all(|c| c.is_ascii_hexdigit()) {
        return err("Merge needs the head commit the page shows.");
    }
    gh_pr(
        pr,
        at,
        number,
        "merge",
        &[method, "--match-head-commit", head],
        None,
    )
    .map(drop)
}

pub(super) fn update_branch(pr: &Pr, at: &str, number: u64, head: Option<&str>) -> io::Result<()> {
    let (repo, gh) = on(pr, at)?;
    let path = format!("repos/{}/pulls/{number}/update-branch", repo.path);
    let expected = head.map(|h| format!("expected_head_sha={h}"));
    let mut args = vec!["-X", "PUT", &path];
    if let Some(expected) = &expected {
        args.extend(["-f", expected]);
    }
    super::gh_api::write(&gh, &repo, &args)
        .map(drop)
        .map_err(io::Error::other)
}

pub(super) fn automerge(pr: &Pr, at: &str, number: u64, method: Option<&str>) -> io::Result<()> {
    match method {
        Some(method) => gh_pr(
            pr,
            at,
            number,
            "merge",
            &["--auto", method_flag(method)?],
            None,
        ),
        None => gh_pr(pr, at, number, "merge", &["--disable-auto"], None),
    }
    .map(drop)
}

pub(super) fn state(pr: &Pr, at: &str, number: u64, to: &str) -> io::Result<()> {
    match to {
        "close" | "reopen" => gh_pr(pr, at, number, to, &[], None),
        "ready" => gh_pr(pr, at, number, "ready", &[], None),
        "draft" => gh_pr(pr, at, number, "ready", &["--undo"], None),
        _ => return err(format!("{to} isn't a PR state.")),
    }
    .map(drop)
}

fn kind(id: &str) -> io::Result<&str> {
    match id.split_once('_') {
        Some((kind @ ("IC" | "PRRC" | "PRR"), rest)) if !rest.is_empty() => Ok(kind),
        _ => err(format!("{id} isn't a comment's id.")),
    }
}

fn method_flag(method: &str) -> io::Result<&'static str> {
    match method {
        "squash" => Ok("--squash"),
        "merge" => Ok("--merge"),
        "rebase" => Ok("--rebase"),
        _ => err(format!("{method} isn't a merge method.")),
    }
}
