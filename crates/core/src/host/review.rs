//! A PR's file through the user's own gh [D262]: its two sides whole, so its diff opens what
//! GitHub's patch leaves out.

use super::timeline::nodes;
use super::view::{keep, kept_files, kept_path, kept_view, now_ms};
use super::{GH_SECS, Gh, Kind, Pr, Repo, err, failed};
use super::{bitbucket::Bitbucket, gitlab::GitLab, reader};
use brigadier_frames::system;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io;

const FILES_SECS: u64 = 60;
const VIEWED_PAGES: usize = 10;

impl Pr {
    /// PR `number`'s changed files with GitHub's patch of each, as the Review tab draws them, in one
    /// paged read and kept [D231]. REST `--paginate` and GraphQL `viewerViewedState` run concurrently.
    pub fn files(&self, other: Option<&str>, number: u64) -> io::Result<Value> {
        let resolved = self.resolve_repo(other)?;
        match resolved.kind {
            Kind::GitLab => return super::gitlab_files::files(self, &resolved, other, number),
            Kind::Bitbucket => {
                return super::bitbucket_files::files(self, &resolved, other, number);
            }
            Kind::GitHub => {}
            _ => return err("PR diffs aren't supported on this host yet."),
        }
        let page = kept_view(&self.dir, other, number);
        if page.is_null() {
            return err(format!("#{number} isn't one of this chat's PRs."));
        }
        let (repo, gh) = self.gh_repo(other)?;
        let (rest, marks) = std::thread::scope(|s| {
            let rest = s.spawn(|| {
                let mut command = gh.command();
                command.args([
                    "api",
                    "--hostname",
                    &repo.host,
                    "--paginate",
                    &format!("repos/{}/pulls/{number}/files?per_page=100", repo.path),
                ]);
                let out = system::run(&mut command, FILES_SECS).map_err(io::Error::other)?;
                if !out.status.success() {
                    return err(failed(&out));
                }
                let pages =
                    serde_json::Deserializer::from_slice(&out.stdout).into_iter::<Vec<Value>>();
                let mut files = Vec::new();
                for page in pages {
                    files.extend(page?.iter().map(file));
                }
                Ok(files)
            });
            let marks = s.spawn(|| viewed_marks(&gh, &repo, number));
            let rest = rest
                .join()
                .unwrap_or_else(|_| err("Reading PR files stopped."));
            let marks = marks.join().unwrap_or_default();
            (rest, marks)
        });
        let mut files = rest?;
        if !marks.is_empty() {
            for f in files.iter_mut() {
                if let Some(state) = f["path"].as_str().and_then(|p| marks.get(p)) {
                    f["viewed"] = state.clone().into();
                }
            }
        }
        let sum = |key: &str| files.iter().filter_map(|f| f[key].as_u64()).sum::<u64>();
        let view = json!({"scope": "branch", "base": page["base"], "head": page["head"],
            "insertions": sum("insertions"), "deletions": sum("deletions"),
            "total": page["files"].as_u64().unwrap_or(files.len() as u64),
            "checkedAtMs": now_ms(), "files": files});
        keep(&kept_path(&self.dir, other, number, "files.json"), &view);
        Ok(view)
    }

    /// File `path` of PR `number` whole on both sides, so its diff opens the lines GitHub's patch
    /// leaves out [D262]: the new side as of the head its Files changed was read at, the old one
    /// that with the patch taken back out, so both match the patch shown.
    pub fn sides(&self, other: Option<&str>, number: u64, path: &str) -> io::Result<Value> {
        let resolved = self.resolve_repo(other)?;
        match resolved.kind {
            Kind::GitLab => {
                return reader::sides::<GitLab>(self, &resolved, other, number, path);
            }
            Kind::Bitbucket => {
                return reader::sides::<Bitbucket>(self, &resolved, other, number, path);
            }
            Kind::GitHub => {}
            _ => return err("PR file sides aren't supported on this host yet."),
        }
        let kept = kept_files(&self.dir, other, number);
        let file = (kept["files"].as_array().into_iter().flatten()).find(|f| f["path"] == path);
        let (Some(patch), Some(head)) = (
            file.and_then(|f| f["patch"].as_str()),
            kept["head"].as_str(),
        ) else {
            return err(format!("{path} has no diff in #{number}'s Files changed."));
        };
        let after = if file.is_some_and(|f| f["status"] == "deleted") {
            String::new()
        } else {
            let (repo, gh) = self.gh_repo(other)?;
            let mut command = gh.command();
            command.args([
                "api",
                "--hostname",
                &repo.host,
                "-H",
                "Accept: application/vnd.github.raw",
                &format!(
                    "repos/{}/contents/{}?ref={head}",
                    repo.path,
                    brigadier_frames::system::encode(path)
                ),
            ]);
            let out = system::run(&mut command, GH_SECS).map_err(io::Error::other)?;
            if !out.status.success() {
                return err(failed(&out));
            }
            String::from_utf8_lossy(&out.stdout).into_owned()
        };
        match unapply(&after, patch) {
            Some(before) => Ok(json!({"before": before, "after": after})),
            None => err(format!("{path} on {head} doesn't match its patch.")),
        }
    }
}

/// The old side of a file: its new side `after` with GitHub's `patch` of it taken back out. None
/// where they don't match.
pub(super) fn unapply(after: &str, patch: &str) -> Option<String> {
    let new: Vec<&str> = after.split_inclusive('\n').collect();
    let (mut old, mut at, mut hunks, mut dropped) = (String::new(), 0, false, false);
    // split, not lines: a CRLF file's removed lines keep their \r.
    for line in patch.trim_end_matches('\n').split('\n') {
        if let Some(rest) = line.strip_prefix("@@ -") {
            // `@@ -a,b +c,d @@`: the new side's lines before c are unchanged.
            let plus = rest.split(' ').nth(1)?.strip_prefix('+')?;
            let start: usize = plus.split(',').next()?.parse().ok()?;
            let to = start.saturating_sub(1).max(at);
            old.extend(new.get(at..to)?.iter().copied());
            (at, hunks) = (to, true);
            continue;
        }
        if !hunks {
            continue;
        }
        match line.as_bytes().first() {
            // An unchanged line; an empty one may have lost its space.
            Some(b' ') | None => {
                let same = new.get(at)?;
                let text = line.get(1..).unwrap_or("");
                if same.trim_end_matches(['\n', '\r']) != text.trim_end_matches('\r') {
                    return None;
                }
                old.push_str(same);
                at += 1;
            }
            Some(b'-') => {
                old.push_str(&line[1..]);
                old.push('\n');
            }
            Some(b'+') => at += 1,
            // `\ No newline at end of file`, after a removed line: it had none.
            Some(b'\\') if dropped => {
                old.pop();
            }
            _ => {}
        }
        dropped = line.starts_with('-');
    }
    old.extend(new.get(at..)?.iter().copied());
    Some(old)
}

/// One of GitHub's PR files as a Review file, its patch under the file headers the diff draws by;
/// null where GitHub sent none (a binary or too large file).
fn file(f: &Value) -> Value {
    let path = f["filename"].as_str().unwrap_or("");
    let from = f["previous_filename"].as_str();
    let status = match f["status"].as_str() {
        Some("added") => "added",
        Some("removed") => "deleted",
        Some("renamed") => "renamed",
        Some("copied") => "copied",
        _ => "modified",
    };
    let (old, new) = match status {
        "added" => ("/dev/null".to_string(), format!("b/{path}")),
        "deleted" => (format!("a/{path}"), "/dev/null".to_string()),
        _ => (format!("a/{}", from.unwrap_or(path)), format!("b/{path}")),
    };
    let patch = f["patch"]
        .as_str()
        .map(|p| format!("--- {old}\n+++ {new}\n{p}\n"));
    let (insertions, deletions) = (
        f["additions"].as_u64().unwrap_or(0),
        f["deletions"].as_u64().unwrap_or(0),
    );
    json!({"path": path, "from": from, "status": status, "insertions": insertions,
        "deletions": deletions, "binary": patch.is_none() && insertions + deletions == 0,
        "staged": false, "large": false, "patch": patch})
}

fn viewed_marks(gh: &Gh, repo: &Repo, number: u64) -> HashMap<String, String> {
    let (mut marks, mut after) = (HashMap::new(), None::<String>);
    for _ in 0..VIEWED_PAGES {
        let (query, vars): (String, Vec<(&str, &str)>) = match &after {
            Some(c) => (
                format!(
                    "query($owner: String!, $name: String!, $after: String!) {{ repository(owner: $owner, name: $name) {{ pullRequest(number: {number}) {{ files(first: 100, after: $after) {{ pageInfo {{ hasNextPage endCursor }} nodes {{ path viewerViewedState }} }} }} }} }}"
                ),
                vec![("after", c.as_str())],
            ),
            None => (
                format!(
                    "query($owner: String!, $name: String!) {{ repository(owner: $owner, name: $name) {{ pullRequest(number: {number}) {{ files(first: 100) {{ pageInfo {{ hasNextPage endCursor }} nodes {{ path viewerViewedState }} }} }} }} }}"
                ),
                vec![],
            ),
        };
        let Ok((data, _)) = super::graphql(gh, repo, &query, &vars) else {
            break;
        };
        let files = &data["repository"]["pullRequest"]["files"];
        for m in nodes(files) {
            if let (Some(p), Some(s)) = (m["path"].as_str(), m["viewerViewedState"].as_str()) {
                marks.insert(p.to_string(), s.to_lowercase());
            }
        }
        after = files["pageInfo"]["endCursor"].as_str().map(String::from);
        if files["pageInfo"]["hasNextPage"] != true || after.is_none() {
            break;
        }
    }
    marks
}
