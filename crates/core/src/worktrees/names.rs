//! Title-based branch names, with git's own validation and collisions [D1214, D1217].

use super::{git, read};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::fs::{File, TryLockError};
use std::io;
use std::marker::PhantomData;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::{Mutex, OnceLock};

pub const PREFIX: &str = "brigadier/";
const MAX_SUFFIX_ATTEMPTS: usize = 200;
static VALID_PREFIXES: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn fold_ref(name: &str) -> String {
    if cfg!(any(target_os = "macos", windows)) {
        name.to_ascii_lowercase()
    } else {
        name.to_string()
    }
}

pub fn has_remotes(repo: &Path) -> io::Result<bool> {
    Ok(!git(repo, &["remote"])?.is_empty())
}

/// A title rename must not wait while holding a session lock: another action can hold this
/// fence while waiting for that session. Failure to acquire simply keeps the branch name.
pub fn turn_fence(data: &Path, folder: &Path) -> io::Result<Option<File>> {
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(crate::rewind::checkout_lock_path(data, folder)?)?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(e)) => Err(e),
    }
}

/// A prefix is literal, so appending a plain slug must still make a valid branch.
pub fn check_prefix(prefix: &str) -> io::Result<()> {
    if prefix == PREFIX {
        return Ok(());
    }
    if prefix.starts_with('-') {
        return Err(io::Error::other(
            "That prefix doesn't make a valid git branch name.",
        ));
    }
    let cache = VALID_PREFIXES.get_or_init(Default::default);
    if cache.lock().unwrap().contains(prefix) {
        return Ok(());
    }
    let mut command = brigadier_frames::spawn::git();
    command.args(["check-ref-format", "--branch", &format!("{prefix}session")]);
    let out = brigadier_frames::system::run(&mut command, 5).map_err(io::Error::other)?;
    if out.status.success() {
        cache.lock().unwrap().insert(prefix.to_string());
        Ok(())
    } else {
        Err(io::Error::other(
            "That prefix doesn't make a valid git branch name.",
        ))
    }
}

fn slug(title: &str) -> String {
    let plain = deunicode::deunicode(&crate::title::from(title)).to_ascii_lowercase();
    let words: Vec<&str> = plain
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();
    match words.is_empty() {
        true => "session".into(),
        false => words.join("-"),
    }
}

/// A remote ref is compared after its remote name, even when that name contains a slash. An
/// archived session's dropped branch is still its name.
fn branches(repo: &Path) -> io::Result<Vec<String>> {
    let refs = git(
        repo,
        &[
            "for-each-ref",
            "--format=%(refname)",
            "refs/heads",
            "refs/remotes",
            super::freed::REFS,
        ],
    )?;
    let remotes = if refs.lines().any(|r| r.starts_with("refs/remotes/")) {
        git(repo, &["remote"])?
    } else {
        String::new()
    };
    Ok(refs
        .lines()
        .filter_map(|r| {
            let ours = r.strip_prefix(super::freed::REFS);
            r.strip_prefix("refs/heads/").or(ours).or_else(|| {
                remotes
                    .lines()
                    .find_map(|remote| r.strip_prefix(&format!("refs/remotes/{remote}/")))
            })
        })
        .map(String::from)
        .collect())
}

pub fn choose(
    repo: &Path,
    prefix: Option<&str>,
    title: &str,
    old: Option<&str>,
) -> io::Result<String> {
    // The project's own prefix, else Settings › Git's, else ours.
    let global = crate::writer::git_setting("branch_prefix");
    let prefix = prefix.or(global.as_deref()).unwrap_or(PREFIX);
    check_prefix(prefix)?;
    let stem = format!("{prefix}{}", slug(title));
    let old_norm = old.map(fold_ref);
    let mut occupied = HashSet::new();
    let mut parents = HashSet::new();
    for b in branches(repo)? {
        let nb = fold_ref(&b);
        if old_norm.as_deref() == Some(nb.as_str()) {
            continue;
        }
        for (i, _) in nb.match_indices('/') {
            parents.insert(nb[..i].to_string());
        }
        occupied.insert(nb);
    }
    let stem_norm = fold_ref(&stem);
    if stem_norm
        .match_indices('/')
        .any(|(i, _)| occupied.contains(&stem_norm[..i]))
    {
        return Err(io::Error::other(
            "A branch occupies this prefix. Change the project's branch prefix first.",
        ));
    }
    for suffix in 1..=MAX_SUFFIX_ATTEMPTS {
        let name = if suffix == 1 {
            stem.clone()
        } else {
            format!("{stem}-{suffix}")
        };
        let norm = fold_ref(&name);
        if occupied.contains(&norm) || parents.contains(&norm) {
            continue;
        }
        // `check_prefix` already verified `{prefix}session`, and `slug` is plain `[a-z0-9-]+`
        // starting and ending with an alphanumeric character.
        if name != "HEAD" || git(repo, &["check-ref-format", "--branch", &name]).is_ok() {
            return Ok(name);
        }
    }
    Err(io::Error::other(
        "Couldn't find a valid unused branch name for this chat.",
    ))
}

thread_local! {
    static HELD_REPOS: RefCell<HashMap<PathBuf, usize>> = RefCell::new(HashMap::new());
}

/// Re-entrant per-thread guard for the repository-wide `--git-common-dir` lock, so `git_ref` can
/// serialize ref mutations everywhere without deadlocking callers that already hold `repo_lock`.
pub struct RepoLock {
    key: PathBuf,
    _file: Option<File>,
    _local: PhantomData<Rc<()>>,
}

impl Drop for RepoLock {
    fn drop(&mut self) {
        let _ = HELD_REPOS.try_with(|held| {
            let mut held = held.borrow_mut();
            if let Some(count) = held.get_mut(&self.key) {
                *count -= 1;
                if *count == 0 {
                    held.remove(&self.key);
                }
            }
        });
    }
}

fn common_key(repo: &Path) -> io::Result<PathBuf> {
    if let Some((_, common)) = super::branch::git_dirs(repo) {
        return Ok(brigadier_frames::canonical(&common).unwrap_or(common));
    }
    let common = git(
        repo,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )?;
    let path = PathBuf::from(common);
    Ok(brigadier_frames::canonical(&path).unwrap_or(path))
}

fn enter_held(key: &Path) -> Option<RepoLock> {
    HELD_REPOS.with(|held| {
        let mut held = held.borrow_mut();
        let count = held.get_mut(key)?;
        *count += 1;
        Some(RepoLock {
            key: key.to_path_buf(),
            _file: None,
            _local: PhantomData,
        })
    })
}

fn mark_held(key: PathBuf, file: File) -> RepoLock {
    HELD_REPOS.with(|held| {
        held.borrow_mut().insert(key.clone(), 1);
    });
    RepoLock {
        key,
        _file: Some(file),
        _local: PhantomData,
    }
}

/// Acquires the repository-wide `--git-common-dir` lock (blocking), matching `reserve`.
pub(super) fn repo_lock(repo: &Path) -> io::Result<RepoLock> {
    let key = common_key(repo)?;
    if let Some(guard) = enter_held(&key) {
        return Ok(guard);
    }
    let lock = crate::git::folder_lock(&key)?;
    lock.lock()?;
    Ok(mark_held(key, lock))
}

/// Non-blocking repository-wide `--git-common-dir` lock, for renames holding a session lock.
pub fn try_repo_lock(repo: &Path) -> io::Result<Option<RepoLock>> {
    let key = common_key(repo)?;
    if let Some(guard) = enter_held(&key) {
        return Ok(Some(guard));
    }
    let lock = crate::git::folder_lock(&key)?;
    match lock.try_lock() {
        Ok(()) => Ok(Some(mark_held(key, lock))),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(TryLockError::Error(e)) => Err(e),
    }
}

/// Serialises naming and creation across sessions using the repository's existing folder lock.
pub fn reserve(
    repo: &Path,
    prefix: Option<&str>,
    title: &str,
    old: Option<&str>,
) -> io::Result<(RepoLock, String)> {
    let lock = repo_lock(repo)?;
    Ok((lock, choose(repo, prefix, title, old)?))
}

/// Local evidence of publication, including refs on every remote. The caller holds the session
/// lock and checkout lock, in that order, so a turn can't deadlock against a title rename.
pub fn unpublished(dir: &Path) -> io::Result<bool> {
    let Some(owned) = read(dir)? else {
        return Ok(false);
    };
    let Some(branch) = &owned.branch else {
        return Ok(false);
    };
    let repo = Path::new(&owned.repo);
    let marker = format!("branch.{branch}.brigadier-published");
    if git(repo, &["config", "--local", "--get", &marker]).is_ok_and(|v| v == "true") {
        return Ok(false);
    }
    let upstream = git(
        repo,
        &[
            "for-each-ref",
            "--format=%(upstream)",
            &format!("refs/heads/{branch}"),
        ],
    )?;
    let remotes = git(repo, &["remote"])?;
    let refs = git(
        repo,
        &["for-each-ref", "--format=%(refname)", "refs/remotes"],
    )?;
    let published = !upstream.trim().is_empty()
        || remotes.lines().any(|r| {
            refs.lines()
                .any(|f| f == format!("refs/remotes/{r}/{branch}"))
        });
    if published {
        git(repo, &["config", "--local", &marker, "true"])?;
    }
    Ok(!published)
}
