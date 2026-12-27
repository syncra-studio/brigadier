//! The card's Update, only on the user's click [D6, D7, D8]: the session's base fast-forwards to its
//! upstream, then its branch rebases onto it while no agent works in its folder and nothing there is
//! uncommitted. A rebase that stops on a conflict is undone; the agent can be asked to do it.

use super::{err, git, has_branch, live, read};
use crate::git::{Target, branch::sharing, checkout};
use crate::{load, share};
use std::io;
use std::path::Path;
use std::sync::atomic::AtomicBool;

/// Updates session `id`'s base, then rebases its branch: why the rebase didn't run ("busy",
/// "changes", "branch", "conflict"), or none when it did or wasn't needed.
pub fn update(
    data: &Path,
    id: &str,
    busy: &dyn Fn(&str) -> bool,
) -> io::Result<Option<&'static str>> {
    crate::check_id(id)?;
    let spec = load(data, id)?;
    let none = || io::Error::other("This chat has no branch of its own.");
    let holder = share::holder(data, &spec).ok_or_else(none)?;
    let _one = super::lock(&holder.dir)?;
    let Some(_fence) = super::names::turn_fence(data, Path::new(&spec.cwd))? else {
        return err("A source action is running, so nothing was updated.".into());
    };
    let owned = read(&holder.dir)?.filter(|o| !o.failed).ok_or_else(none)?;
    let Some(path) = live(&owned) else {
        return err("This chat's folder is gone.".into());
    };
    // Started from an upstream itself (origin/main): rebased onto it as it is, nothing to move.
    let repo = Path::new(&owned.repo);
    let remote = format!("refs/remotes/{}", owned.base);
    let base = if !has_branch(repo, &owned.base)
        && git(repo, &["rev-parse", "--verify", "--quiet", &remote]).is_ok()
    {
        remote
    } else {
        let base = format!("refs/heads/{}", owned.base);
        fast_forward(
            data,
            busy,
            repo,
            Some(Path::new(&spec.cwd)),
            &owned.base,
            &base,
        )?;
        base
    };
    let here = checkout(data, &Target::Session(id))?;
    if sharing(data, &here).iter().any(|id| busy(id)) {
        return Ok(Some("busy"));
    }
    if owned.branch.is_none() || super::branch::at(path).ok() != owned.branch {
        return Ok(Some("branch"));
    }
    if !git(path, &["status", "--porcelain", "--untracked-files=all"])?.is_empty() {
        return Ok(Some("changes"));
    }
    if git(path, &["merge-base", "--is-ancestor", &base, "HEAD"]).is_ok() {
        return Ok(None);
    }
    // Waited for, not tried: the base just moved, so the card's own read of this folder holds it.
    let _folder = crate::git::lock(&here, true, &AtomicBool::new(false))?;
    let Err(e) = git(path, &["rebase", "--merge", "--quiet", &base]) else {
        return Ok(None);
    };
    // Stopped part way (a conflict): undone whole. Refused before it began: git's own words.
    let stopped = git(
        path,
        &[
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "rebase-merge",
        ],
    )?;
    if !Path::new(&stopped).exists() {
        return Err(e);
    }
    git(path, &["rebase", "--abort"])?;
    Ok(Some("conflict"))
}

/// `base` to its upstream, only as a fast-forward: through the worktree that has it checked out,
/// and only while no agent works there and nothing there is uncommitted, else as a ref update from
/// the head it was read at.
fn fast_forward(
    data: &Path,
    busy: &dyn Fn(&str) -> bool,
    repo: &Path,
    here_cwd: Option<&Path>,
    name: &str,
    base: &str,
) -> io::Result<()> {
    let up = git(
        repo,
        &[
            "for-each-ref",
            "--format=%(upstream) %(upstream:short)",
            base,
        ],
    )?;
    let Some((upstream, short)) = up.split_once(' ').filter(|(u, _)| !u.is_empty()) else {
        return err(format!("{name} has no upstream to update from."));
    };
    let old = git(repo, &["rev-parse", "--verify", base])?;
    let new = git(
        repo,
        &["rev-parse", "--verify", &format!("{upstream}^{{commit}}")],
    )?;
    if old == new {
        return Ok(());
    }
    if git(repo, &["merge-base", "--is-ancestor", &old, &new]).is_err() {
        return err(format!(
            "{name} has commits {short} doesn't, so it can't fast-forward."
        ));
    }
    let listed = git(repo, &["worktree", "list", "--porcelain"])?;
    let full = format!("branch {base}");
    let at = (listed.split("\n\n"))
        .filter(|entry| entry.lines().any(|l| l == full))
        .find_map(|entry| entry.lines().find_map(|l| l.strip_prefix("worktree ")));
    let Some(at) = at else {
        let why = format!("brigadier: update from {short}");
        return git(repo, &["update-ref", "-m", &why, base, &new, &old]).map(drop);
    };
    let at_path = Path::new(at);
    // Serialize against turns and git operations in `at`; use non-blocking `turn_fence` to avoid
    // AB/BA deadlock with another `update()` holding `at` while targeting `here_cwd`.
    let _there_fence = if !here_cwd.is_some_and(|h| crate::os::same_path(at_path, h)) {
        let Some(fence) = super::names::turn_fence(data, at_path)? else {
            return err(format!(
                "A source action is running in {at}, so {name} stays as it is."
            ));
        };
        Some(fence)
    } else {
        None
    };
    let there = crate::git::at(data, at_path)?;
    let _there_git = crate::git::lock(&there, true, &AtomicBool::new(false))?;
    if sharing(data, &there).iter().any(|id| busy(id)) {
        return err(format!(
            "An agent is working in {at}, so {name} stays as it is."
        ));
    }
    if !git(at_path, &["status", "--porcelain", "--untracked-files=all"])?.is_empty() {
        return err(format!(
            "{name} has uncommitted changes in {at}, so it stays as it is."
        ));
    }
    git(
        at_path,
        &[
            "merge",
            "--ff-only",
            "--no-overwrite-ignore",
            "--quiet",
            &new,
        ],
    )
    .map(drop)
}

/// How far a branch is ahead of and behind its upstream, from `%(upstream:track)`
/// (`[ahead 2, behind 5]`); none read as nothing.
pub(super) fn track(track: &str) -> (u64, u64) {
    let count = |word: &str| {
        (track.split([',', '[', ']']))
            .find_map(|p| p.trim().strip_prefix(word)?.trim().parse().ok())
            .unwrap_or(0)
    };
    (count("ahead"), count("behind"))
}

/// Parses a clean `[<kind> "<subname>"]` section header, returning `None` on anything else.
fn section_sub<'a>(line: &'a str, kind: &str) -> Option<&'a str> {
    let inner = line.strip_prefix('[')?.strip_suffix(']')?.trim();
    let (head, rest) = inner.split_once(char::is_whitespace)?;
    if !head.eq_ignore_ascii_case(kind) {
        return None;
    }
    rest.trim().strip_prefix('"')?.strip_suffix('"')
}

/// Fast check of whether `refs/heads/<name>` definitely needs no fast-forward (no upstream
/// configured, or upstream OID equals local OID), avoiding a `git for-each-ref` spawn.
/// Returns `false` whenever config uses includes, worktree config, reftable, custom fetch
/// refspecs, or non-standard refs so `fresh` falls back to `git for-each-ref`.
fn up_to_date(repo: &Path, name: &str) -> bool {
    let Some((git_dir, common)) = super::branch::git_dirs(repo) else {
        return false;
    };
    if super::branch::is_reftable(&common) || git_dir.join("config.worktree").exists() {
        return false;
    }
    let Ok(cfg) = std::fs::read_to_string(common.join("config")) else {
        return false;
    };
    let (mut in_branch, mut remote, mut merge) = (false, None::<String>, None::<String>);
    for line in cfg.lines() {
        let t = line.trim();
        if t.starts_with('[') {
            if t.get(..8)
                .is_some_and(|k| k.eq_ignore_ascii_case("[include"))
                || !t.ends_with(']')
                || t.contains('\\')
            {
                return false;
            }
            in_branch = section_sub(t, "branch") == Some(name);
            continue;
        }
        if !in_branch {
            continue;
        }
        if let Some((k, v)) = t.split_once('=') {
            let (k, v) = (k.trim(), v.trim());
            if v.contains(['#', ';', '"']) {
                return false;
            }
            if k.eq_ignore_ascii_case("remote") {
                remote = Some(v.to_string());
            } else if k.eq_ignore_ascii_case("merge") {
                merge = Some(v.to_string());
            }
        }
    }
    let (Some(remote), Some(merge)) = (remote, merge) else {
        // No upstream configured for this branch in repo config.
        return true;
    };
    let Some(short) = merge.strip_prefix("refs/heads/") else {
        return false;
    };
    if remote != "." {
        let glob = format!("refs/heads/*:refs/remotes/{remote}/*");
        let exact = format!("refs/heads/{short}:refs/remotes/{remote}/{short}");
        let (mut in_remote, mut matched) = (false, false);
        for line in cfg.lines() {
            let t = line.trim();
            if t.starts_with('[') {
                in_remote = section_sub(t, "remote") == Some(remote.as_str());
                continue;
            }
            if !in_remote {
                continue;
            }
            if let Some((k, v)) = t.split_once('=')
                && k.trim().eq_ignore_ascii_case("fetch")
            {
                let spec = v.trim().strip_prefix('+').unwrap_or(v.trim());
                if spec == glob || spec == exact {
                    matched = true;
                } else {
                    return false;
                }
            }
        }
        if !matched {
            return false;
        }
    }
    let local_oid = super::branch::ref_commit(&git_dir, &common, &format!("refs/heads/{name}"));
    let remote_ref = if remote == "." {
        merge
    } else {
        format!("refs/remotes/{remote}/{short}")
    };
    let remote_oid = super::branch::ref_commit(&git_dir, &common, &remote_ref);
    matches!((local_oid, remote_oid), (Some(l), Some(r)) if l == r)
}

/// The base a new session's worktree starts from, fresh: a local branch only behind its upstream
/// is fast-forwarded first, as Update does, and when that can't run (an agent at work or changes
/// in its checkout) the worktree starts from the upstream itself, the branch left as it is. One
/// with commits of its own, one whose uncommitted work comes along (`carry`), a remote's or a
/// commit starts as named. None: start from the checkout as it is.
pub fn fresh(
    data: &Path,
    busy: &dyn Fn(&str) -> bool,
    repo: &Path,
    base: Option<&str>,
    carry: bool,
) -> Option<String> {
    let given = base.map(String::from);
    if carry {
        return given;
    }
    let name = given.clone().or_else(|| super::branch::at(repo).ok())?;
    if up_to_date(repo, &name) {
        return given;
    }
    let local = format!("refs/heads/{name}");
    let format = "--format=%(upstream:short)%00%(upstream:track)";
    let line = git(repo, &["for-each-ref", format, &local])
        .ok()
        .unwrap_or_default();
    let (up, (ahead, behind)) = match line.split_once('\0') {
        Some((up, t)) if !up.is_empty() => (up.to_string(), track(t)),
        _ => return given,
    };
    if ahead > 0 || behind == 0 {
        return given;
    }
    match fast_forward(data, busy, repo, None, &name, &local) {
        Ok(()) => Some(name),
        Err(_) => Some(up),
    }
}
