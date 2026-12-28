//! Complete, zero-trace worktree unregistration, targeted pruning, and lock-contention retries.

use super::{Owned, err, git, live, registration};
use crate::os;
use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Runs a ref-mutating git command (`branch -D`, `update-ref`, etc.) under the repository lock,
/// also retrying transient `.lock` contention from external git processes.
pub(super) fn git_ref(repo: &Path, args: &[&str]) -> io::Result<String> {
    let _repo_lock = super::names::repo_lock(repo)?;
    let mut last = None;
    for delay in [0u64, 25, 60, 120, 220, 400] {
        if delay > 0 {
            std::thread::sleep(Duration::from_millis(delay));
        }
        match git(repo, args) {
            Ok(out) => return Ok(out),
            Err(e) if is_ref_lock_error(&e) => last = Some(e),
            Err(e) => return Err(e),
        }
    }
    Err(last.unwrap_or_else(|| io::Error::other("git ref lock contention")))
}

fn is_ref_lock_error(e: &io::Error) -> bool {
    let msg = e.to_string();
    msg.contains(".lock': File exists")
        || msg.contains(".lock\": File exists")
        || msg.contains("cannot lock ref")
        || msg.contains("Unable to create")
            && (msg.contains("packed-refs.lock") || msg.contains(".lock"))
}

/// Resolves the `gitdir` file inside `<common>/worktrees/<name>` to an absolute path, handling
/// CRLF line endings and Git 2.48+ `worktree.useRelativePaths=true`.
pub(super) fn read_gitdir(admin: &Path) -> io::Result<Option<PathBuf>> {
    let raw = match fs::read_to_string(admin.join("gitdir")) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        read => read?,
    };
    let trimmed = raw.trim_end_matches(['\r', '\n']);
    if trimmed.is_empty() {
        return Ok(None);
    }
    let p = Path::new(trimmed);
    let abs = if p.is_absolute() {
        p.to_path_buf()
    } else {
        admin.join(p)
    };
    Ok(Some(normalize_dots(&abs)))
}

/// Collapses `.` and `..` lexically without requiring the target path to still exist on disk.
fn normalize_dots(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    for c in path.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Removes the worktree and EVERY `.git/worktrees/<name>` registration pointing at it — even
/// when `set_aside` already moved the folder, `owned.admin` is missing from a partial add,
/// or the worktree is locked / holds submodules.
pub(super) fn unregister(owned: &Owned) -> io::Result<()> {
    let repo = Path::new(&owned.repo);
    let ours = registration(owned)?;
    if let Some(path) = live(owned) {
        // Double `-f` removes locked worktrees and those with initialized submodules.
        git(
            repo,
            &["worktree", "remove", "-f", "-f", &path.to_string_lossy()],
        )?;
    }
    if let Some(admin) = owned
        .admin
        .as_deref()
        .filter(|a| ours && Path::new(a).exists())
    {
        os::remove_tree(Path::new(admin))?;
    }
    // Catch any registration that survived due to missing `owned.admin` (partial add) or path drift.
    if let Some(path) = owned.path.as_deref() {
        unregister_by_path(repo, Path::new(path))?;
    }
    Ok(())
}

/// Canonicalizes `path` even when its leaf (or trailing dirs) was already moved or removed,
/// by canonicalizing the deepest existing ancestor and rejoining the remaining components.
pub(crate) fn canonical_existing(path: &Path) -> Option<PathBuf> {
    if let Ok(c) = brigadier_frames::canonical(path) {
        return Some(c);
    }
    let mut tail = vec![];
    let mut cur = path;
    while let Some(name) = cur.file_name() {
        tail.push(name);
        let Some(parent) = cur.parent() else {
            break;
        };
        cur = parent;
        if let Ok(mut base) = brigadier_frames::canonical(cur) {
            for part in tail.into_iter().rev() {
                base.push(part);
            }
            return Some(base);
        }
    }
    None
}

/// Removes any `<common>/worktrees/<name>` admin dir whose `gitdir` points at `worktree_path`
/// (or inside it). Safe when `repo` or `.git/worktrees` is already gone.
pub(super) fn unregister_by_path(repo: &Path, worktree_path: &Path) -> io::Result<()> {
    let Some(wt_root) = worktrees_admin_dir(repo) else {
        return Ok(());
    };
    let expected_git = worktree_path.join(".git");
    let canon_path = canonical_existing(worktree_path);
    let canon_git = canon_path.as_ref().map(|p| p.join(".git"));
    for entry in fs::read_dir(&wt_root).into_iter().flatten().flatten() {
        let admin = entry.path();
        if !admin.is_dir() {
            continue;
        }
        let Ok(Some(target)) = read_gitdir(&admin) else {
            continue;
        };
        let canon_target = canonical_existing(&target);
        let fits = |t: &Path| {
            os::same_path(t, &expected_git)
                || canon_git.as_ref().is_some_and(|g| os::same_path(t, g))
                || os::path_starts_with(t, worktree_path)
                || canon_path
                    .as_ref()
                    .is_some_and(|p| os::path_starts_with(t, p))
        };
        if fits(&target) || canon_target.as_deref().is_some_and(fits) {
            let _ = os::remove_tree(&admin);
        }
    }
    Ok(())
}

/// Scans `root` (e.g. `sessions/<id>/tmp`) for any agent-created git worktrees (`.git` files
/// pointing to `<repo>/.git/worktrees/<name>`) and removes their verified admin dirs before
/// `root` is deleted, preventing `prunable` leaks.
pub fn unregister_under(root: &Path) {
    if !root.is_dir() {
        return;
    }
    let canon_root = brigadier_frames::canonical(root).unwrap_or_else(|_| root.to_path_buf());
    let mut stack = vec![root.to_path_buf()];
    let mut visited = 0usize;
    while let Some(dir) = stack.pop() {
        visited += 1;
        if visited > 4000 {
            break;
        }
        let git_file = dir.join(".git");
        if fs::symlink_metadata(&git_file).is_ok_and(|m| m.is_file()) {
            if let Ok(text) = fs::read_to_string(&git_file)
                && let Some(raw) = text.trim().strip_prefix("gitdir:")
            {
                let admin = {
                    let p = Path::new(raw.trim());
                    normalize_dots(&if p.is_absolute() {
                        p.to_path_buf()
                    } else {
                        dir.join(p)
                    })
                };
                // Only touch admin dirs that live under a `worktrees/` folder and point back inside `root`.
                let under_wt = admin
                    .parent()
                    .and_then(Path::file_name)
                    .is_some_and(|n| n == "worktrees");
                if under_wt
                    && admin.is_dir()
                    && let Ok(Some(back)) = read_gitdir(&admin)
                    && (os::path_starts_with(&back, root)
                        // Named by its folder's older name, now a link (`os::unindex`), too.
                        || os::path_starts_with(
                            &brigadier_frames::canonical(&back).unwrap_or(back),
                            &canon_root,
                        ))
                {
                    let _ = os::remove_tree(&admin);
                }
            }
            // Don't recurse inside a repo we just handled.
            continue;
        }
        for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
            if entry.file_type().is_ok_and(|t| t.is_dir()) {
                let name = entry.file_name();
                if !matches!(
                    name.to_str(),
                    Some(".git" | "node_modules" | "target" | ".venv")
                ) {
                    stack.push(entry.path());
                }
            }
        }
    }
}

/// Targeted safe pruner for a repository: removes ONLY dead `<common>/worktrees/<name>` entries
/// whose `gitdir` points under `<data>/sessions/` and whose worktree folder no longer exists.
/// Never touches the user's own non-Brigadier worktrees (e.g. on unmounted external drives).
pub fn prune_brigadier(data: &Path, repo: &Path) -> usize {
    let Some(wt_root) = worktrees_admin_dir(repo) else {
        return 0;
    };
    let sessions = data.join("sessions");
    let canon_sessions =
        brigadier_frames::canonical(&sessions).unwrap_or_else(|_| sessions.clone());
    let mut pruned = 0;
    for entry in fs::read_dir(&wt_root).into_iter().flatten().flatten() {
        let admin = entry.path();
        if !admin.is_dir() {
            continue;
        }
        let Ok(Some(target)) = read_gitdir(&admin) else {
            continue;
        };
        let canon_target = canonical_existing(&target);
        let under = |t: &Path| {
            os::path_starts_with(t, &sessions) || os::path_starts_with(t, &canon_sessions)
        };
        let is_brigadier = under(&target) || canon_target.as_deref().is_some_and(under);
        if !is_brigadier {
            continue;
        }
        // Only prune when the `.git` link file (and thus the worktree) is genuinely gone.
        if !target.exists() && os::remove_tree(&admin).is_ok() {
            pruned += 1;
        }
    }
    pruned
}

/// Our refs in `repo` no session names any more: a freed branch no record keeps, a checkpoint's
/// index whose session is gone. Brigadier's and Brigadier Dev's sessions both count, so neither
/// takes the other's; any record that can't be read keeps them all. How many went.
pub fn prune_refs(data: &Path, repo: &Path) -> usize {
    let Ok(_repo_lock) = super::names::repo_lock(repo) else {
        return 0;
    };
    let (mut ids, mut freed) = (HashSet::new(), HashSet::new());
    // A test copy's data sits elsewhere, so the real ones are looked in by name too.
    let real = crate::default_data_dir();
    let roots = [
        data,
        &data.with_file_name("Brigadier"),
        &data.with_file_name("Brigadier Dev"),
        &real,
        &real.with_file_name("Brigadier Dev"),
    ];
    for (i, root) in roots.iter().enumerate() {
        let Ok(all) = fs::read_dir(root.join("sessions")) else {
            match i {
                0 => return 0,
                _ => continue,
            }
        };
        for dir in all.flatten().map(|e| e.path()) {
            ids.extend(dir.file_name().map(|n| n.to_string_lossy().into_owned()));
            let claims = crate::folder::claims(&dir).into_iter().map(|(_, r)| r);
            for rec in claims.chain([dir]) {
                let Ok(bytes) = fs::read(rec.join(super::RECORD)) else {
                    continue;
                };
                let Ok(v) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
                    return 0;
                };
                freed.extend(v["freed"]["branch"].as_str().map(String::from));
                ids.extend(v["checkpoint"]["id"].as_str().map(String::from));
            }
        }
    }
    let ours = [
        "for-each-ref",
        "--format=%(refname)",
        super::freed::REFS,
        INDEX,
    ];
    let Ok(refs) = git(repo, &ours) else {
        return 0;
    };
    // An index's key is its session's id, or `<id>--<repo>` for a claim's; one by commit is old.
    let named = |key: &str| {
        ids.contains(key)
            || key
                .match_indices("--")
                .any(|(i, _)| ids.contains(&key[..i]))
    };
    let orphan = |name: &&str| match name.strip_prefix(super::freed::REFS) {
        Some(branch) => !freed.contains(branch),
        None => (name.strip_prefix(INDEX).and_then(|k| k.split_once('/')))
            .is_some_and(|(k, _)| !named(k)),
    };
    (refs.lines().filter(orphan))
        .filter(|name| git_ref(repo, &["update-ref", "-d", name]).is_ok())
        .count()
}

/// Where checkpoints keep their index (`checkpoint::INDEX`).
const INDEX: &str = "refs/brigadier/index/";

fn worktrees_admin_dir(repo: &Path) -> Option<PathBuf> {
    if !repo.exists() {
        return None;
    }
    let common = git(
        repo,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )
    .ok()?;
    let dir = PathBuf::from(common).join("worktrees");
    dir.is_dir().then_some(dir)
}

/// Verifies `owned.admin` still belongs to `owned.path`, handling relative paths and casing.
pub(super) fn check_registration(owned: &Owned) -> io::Result<bool> {
    if let Some(admin) = owned.admin.as_deref().filter(|a| Path::new(a).exists()) {
        let Some(target) = read_gitdir(Path::new(admin))? else {
            return Ok(true);
        };
        let expected = owned.path.as_deref().map(|p| Path::new(p).join(".git"));
        let canon = owned
            .path
            .as_deref()
            .and_then(|p| canonical_existing(Path::new(p)))
            .map(|p| p.join(".git"));
        let canon_target = canonical_existing(&target);
        let fits = |t: &Path| {
            expected.as_deref().is_some_and(|e| os::same_path(e, t))
                || canon.as_deref().is_some_and(|c| os::same_path(c, t))
        };
        let matches = fits(&target) || canon_target.as_deref().is_some_and(fits);
        if !matches {
            if owned.path.as_deref().is_some_and(|p| Path::new(p).exists()) {
                return err("The worktree's registration now belongs to another checkout.".into());
            }
            return Ok(false);
        }
    }
    Ok(true)
}

/// Home's branch pill [D388, D392]: the checked-out branch, the local branches, and the other
/// worktrees a session can work in. A worktree Brigadier made for a session isn't offered: deleting
/// that session would delete it. Besides: the branches sessions made, which the pill shows only on
/// a search; each branch's upstream and how far it is ahead and behind; whether the checkout has
/// uncommitted changes; and the upstream of each branch that has gone apart from it.
pub fn branches(data: &Path, repo: &Path) -> io::Result<serde_json::Value> {
    let current = git(repo, &["symbolic-ref", "--quiet", "--short", "HEAD"]).ok();
    let default = git(
        repo,
        &[
            "symbolic-ref",
            "--quiet",
            "--short",
            "refs/remotes/origin/HEAD",
        ],
    )
    .ok();
    let format = "--format=%(refname:lstrip=2)%00%(upstream:short)%00%(upstream:track)";
    let names = git(repo, &["for-each-ref", format, "refs/heads"])?;
    let listed = git(repo, &["worktree", "list", "--porcelain"])?;
    let sessions = brigadier_frames::canonical(data)
        .unwrap_or_else(|_| data.into())
        .join("sessions");
    let worktrees: Vec<_> = (listed.split("\n\n").skip(1))
        .filter(|entry| !entry.lines().any(|line| line.starts_with("prunable")))
        .filter_map(|entry| {
            let field = |key: &str| entry.lines().find_map(|line| line.strip_prefix(key));
            let path = field("worktree ")?;
            let branch = field("branch refs/heads/");
            (!os::path_starts_with(Path::new(path), &sessions))
                .then(|| serde_json::json!({"path": path, "branch": branch}))
        })
        .collect();
    let made = made_here(data, repo);
    let prefix = prefix(data, repo);
    let (mut branches, mut own, mut upstreams) = (vec![], vec![], vec![]);
    let mut status = serde_json::Map::new();
    for line in names.lines() {
        let mut parts = line.split('\0');
        let name = parts.next().unwrap_or_default();
        let (up, track) = (
            parts.next().unwrap_or_default(),
            parts.next().unwrap_or_default(),
        );
        let (ahead, behind) = super::update::track(track);
        if !up.is_empty() {
            status.insert(
                name.into(),
                serde_json::json!({"upstream": up, "ahead": ahead, "behind": behind}),
            );
        }
        if ahead > 0 && behind > 0 && !upstreams.contains(&up) {
            upstreams.push(up);
        }
        let ours =
            (!prefix.is_empty() && name.starts_with(&prefix)) || made.iter().any(|m| m == name);
        if ours && current.as_deref() != Some(name) {
            own.push(name);
        }
        branches.push(name);
    }
    // The remote's default branch, where it's here too.
    let default = (default.as_deref())
        .and_then(|name| name.strip_prefix("origin/"))
        .filter(|name| branches.contains(name));
    let dirty =
        git(repo, &["status", "--porcelain", "--untracked-files=all"]).is_ok_and(|s| !s.is_empty());
    Ok(
        serde_json::json!({"current": current, "default": default, "branches": branches, "worktrees": worktrees,
        "sessionBranches": own, "status": status, "dirty": dirty, "upstreams": upstreams}),
    )
}

/// The branches sessions' records in `repo` name, archived ones' too; none a session started on
/// that was there before.
fn made_here(data: &Path, repo: &Path) -> Vec<String> {
    let recs = crate::ids(data)
        .into_iter()
        .map(|id| crate::session_dir(data, &id));
    recs.flat_map(|d| {
        crate::folder::claims(&d)
            .into_iter()
            .map(|(_, r)| r)
            .chain([d])
    })
    .filter_map(|rec| super::read(&rec).ok().flatten())
    .filter(|o| !o.on && os::same_path(Path::new(&o.repo), repo))
    .filter_map(|o| o.branch)
    .collect()
}

/// The branch prefix new sessions in `repo` get: its project's, else Settings › Git's, else ours.
fn prefix(data: &Path, repo: &Path) -> String {
    let projects = crate::projects::list(data).unwrap_or_default();
    let found = projects
        .into_iter()
        .find(|p| os::same_path(Path::new(&p.folder), repo));
    (found.and_then(|p| p.branch_prefix))
        .or_else(|| crate::writer::git_setting("branch_prefix"))
        .unwrap_or_else(|| super::names::PREFIX.into())
}
