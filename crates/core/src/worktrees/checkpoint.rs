//! A free's checkpoint [D180]: the worktree's changes, those in repositories it holds too, committed
//! to its branch while archived, its index kept beside it. Restore undoes it, so the work comes back
//! uncommitted, staged or not as it was; one built on since, or pushed, stays a commit, and says so.

use super::{Owned, branch, err, git, inner};
use brigadier_frames::procs;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use std::{fs, io, thread};

/// The longest a checkpoint's `git add` may take: on Windows each changed file it stores is a new
/// object file, some 5 ms each, so 30k changed files take minutes [D32].
const ADD_SECS: u64 = 900;

/// How long a worktree's git may take: an add `ADD_SECS`, any other `GIT_SECS`.
pub(super) fn secs(args: &[&str]) -> u64 {
    match args.first() {
        Some(&"add") => ADD_SECS,
        _ => super::GIT_SECS,
    }
}

/// Waits out the git a daemon killed mid-checkpoint left at work in `dir`'s worktree, so the
/// archive it cut short goes on rather than failing on its index lock [D32]. A git alive that
/// started before the lock in this worktree, by `-C` (ours, see `command`) or its folder (the
/// user's, another agent's), may hold it; with none, the lock is a killed one's, and goes. One
/// held past `ADD_SECS` fails the archive, said plainly for its toast [D33].
pub fn index_settled(dir: &Path) -> io::Result<()> {
    let Some((lock, path)) = (super::read(dir).ok().flatten())
        .and_then(|o| Some((Path::new(&o.admin?).join("index.lock"), o.path?)))
    else {
        return Ok(());
    };
    // As `procs::cwd` resolves a process's folder.
    let path = brigadier_frames::canonical(&path).unwrap_or(path.into());
    let resolve_target = |pid: i32, argv: &[String]| -> Option<PathBuf> {
        let mut cur: Option<PathBuf> = None;
        let mut i = 0;
        while i < argv.len() {
            let dir_arg = if argv[i] == "-C" && i + 1 < argv.len() {
                i += 1;
                Some(Path::new(&argv[i]))
            } else {
                argv[i]
                    .strip_prefix("-C")
                    .filter(|s| !s.is_empty())
                    .map(Path::new)
            };
            if let Some(p) = dir_arg {
                cur = Some(if p.is_absolute() {
                    p.to_path_buf()
                } else {
                    cur.or_else(|| procs::cwd(pid))?.join(p)
                });
            }
            i += 1;
        }
        let target = cur.or_else(|| procs::cwd(pid))?;
        Some(brigadier_frames::canonical(&target).unwrap_or(target))
    };
    let inside = |pid: i32, argv: Vec<String>| -> (bool, bool) {
        // Its own watcher never writes the index, and lives as long as the worktree.
        if argv.iter().any(|a| a == "fsmonitor--daemon") {
            return (false, false);
        }
        match resolve_target(pid, &argv) {
            Some(to) => (crate::os::path_starts_with(&to, &path), true),
            // A folder that can't be read (another user's git) is treated conservatively briefly.
            None => (true, false),
        }
    };
    let holds = |p: &procs::Proc, age: Duration, waited: u64| {
        let git =
            procs::exe(p.pid).is_some_and(|e| procs::program_name(&e.to_string_lossy()) == "git");
        // A second's slack for the clocks the two times come from.
        if !(git && procs::age_us(p.start_us) + 1_000_000 >= age.as_micros() as u64) {
            return false;
        }
        procs::args(p.pid).is_some_and(|(argv, _)| {
            let (matched, known) = inside(p.pid, argv);
            // Never wait 15 minutes for an unrelated user's unreadable git process.
            matched && (known || waited < 5)
        })
    };
    // One check more than seconds waited: a git that ended in the last one lets its lock go.
    for waited in 0..=ADD_SECS {
        let Ok(mtime) = fs::metadata(&lock).and_then(|m| m.modified()) else {
            return Ok(());
        };
        // Clock skew (mtime slightly ahead of now) means a brand-new lock, NOT a missing one.
        let age = SystemTime::now()
            .duration_since(mtime)
            .unwrap_or(Duration::ZERO);
        if !procs::all().iter().any(|p| holds(p, age, waited)) {
            let _ = fs::remove_file(&lock);
            return Ok(());
        }
        thread::sleep(Duration::from_secs(1));
    }
    err(format!(
        "it waited {} minutes for a git command still running in its folder; try again when that finishes.",
        ADD_SECS / 60
    ))
}

/// Where a checkpoint's index is kept, by session and tree: a tree no gc takes while the ref holds it.
const INDEX: &str = "refs/brigadier/index/";

/// The commit message that marks a checkpoint as Brigadier's own.
const SUBJECT: &str = "Brigadier checkpoint";

/// What a checkpoint made, for restore to undo, recorded before anything is added so one cut short
/// goes on with it: where the branch was, its commit once made, and the index before it (a tree),
/// None when it couldn't be written (a merge's conflicts), so all comes back unstaged.
#[derive(Serialize, Deserialize, Clone)]
pub(super) struct Kept {
    /// Its session's id; empty in one recorded before it was kept, whose ref is by its commit.
    #[serde(default)]
    id: String,
    /// The branch's tip before it; empty in one recorded before it was kept: its commit's parent.
    #[serde(default)]
    base: String,
    commit: Option<String>,
    index: Option<String>,
}

impl Kept {
    fn name(&self) -> Option<String> {
        let tree = self.index.as_ref()?;
        Some(match self.id.is_empty() {
            true => format!("{INDEX}{}", self.commit.as_deref().unwrap_or(tree)),
            false => format!("{INDEX}{}/{tree}", self.id),
        })
    }

    /// Takes its index's ref; the commit stays where it is.
    pub(super) fn forget(&self, repo: &Path) -> io::Result<()> {
        self.name().map_or(Ok(()), |name| {
            super::prune::git_ref(repo, &["update-ref", "-d", &name]).map(drop)
        })
    }
}

/// Unique ref namespace key for a session or folder-chat claim (`<session>--<repo>`), preventing
/// two folder chats claiming the same repo from colliding under `refs/brigadier/index/<repo>/`.
fn ref_key(dir: &Path) -> String {
    let name = dir.file_name().unwrap_or_default().to_string_lossy();
    if dir.parent().and_then(Path::file_name) == Some("repos".as_ref())
        && let Some(session) = dir
            .parent()
            .and_then(Path::parent)
            .and_then(Path::file_name)
    {
        return format!("{}--{name}", session.to_string_lossy());
    }
    name.into_owned()
}

/// Delete's part: every index the session's checkpoints kept in `repo`.
pub(super) fn forget_all(dir: &Path, repo: &Path, kept: Option<&Kept>) -> io::Result<()> {
    // A repository gone, its folder's Git, or a file in its place has none to take; one that can't
    // be looked in, or any other Git failure, keeps the delete, so it's tried again.
    let gone = |marker: &str| match repo.join(marker).try_exists() {
        Err(e) if e.kind() == io::ErrorKind::NotADirectory => Ok(true),
        there => there.map(|there| !there),
    };
    if gone(".git")? && gone("HEAD")? {
        return Ok(());
    }
    let id = ref_key(dir);
    let mine = format!("{INDEX}{id}/");
    for name in git(repo, &["for-each-ref", "--format=%(refname)", &mine])?.lines() {
        super::prune::git_ref(repo, &["update-ref", "-d", name])?;
    }
    kept.map_or(Ok(()), |kept| kept.forget(repo))
}

/// Puts a checkpoint's work back in `path` uncommitted, as it was, when its commits are still the
/// branch's tip, all Brigadier's, and no remote has them; else they stay, and the note says why, and
/// where what was staged is kept when the commit doesn't hold it. It never fails: the work is safe
/// in the commit either way, and the branch moves only once the index is back.
pub(super) fn undo(kept: &Kept, path: &Path) -> Option<String> {
    let Some(commit) = &kept.commit else {
        return staged(kept, path);
    };
    let undone = || -> io::Result<Option<&'static str>> {
        let base = match kept.base.is_empty() {
            true => git(path, &["rev-parse", &format!("{commit}~1")])?,
            false => kept.base.clone(),
        };
        let at = git(path, &["symbolic-ref", "-q", "HEAD"])
            .map_err(|_| io::Error::other("its folder isn't on its branch"))?;
        if git(path, &["rev-parse", "HEAD"])? != *commit {
            return Ok(Some("commits went on top of it while it was archived"));
        }
        let pushed = ["for-each-ref", "--contains", commit, "refs/remotes"];
        if !git(path, &pushed)?.is_empty() {
            return Ok(Some("it was pushed"));
        }
        let ours = git(path, &["log", "--format=%s", &format!("{base}..{commit}")])?;
        if ours.lines().any(|s| s != SUBJECT) {
            return Ok(Some("other commits are among it"));
        }
        // The index first, then the branch, only if it's still the checkpoint; the work stays in
        // the folder throughout. The branch failing puts the index back as the checkpoint's.
        let index = git(path, &["read-tree", kept.index.as_deref().unwrap_or(&base)]);
        if index.is_err() {
            return Ok(Some("Git was busy in its folder as it came back"));
        }
        if git(
            path,
            &["update-ref", "-m", "Brigadier restore", &at, &base, commit],
        )
        .is_err()
        {
            let _ = git(path, &["read-tree", commit]);
            return Ok(Some("its branch moved as it came back"));
        }
        let _ = git(path, &["update-index", "-q", "--refresh"]);
        Ok(None)
    };
    let why = match undone() {
        Ok(None) => return kept.forget(path).err().map(|e| e.to_string()),
        Ok(Some(why)) => why.to_string(),
        Err(e) => e.to_string(),
    };
    let whole = git(path, &["rev-parse", &format!("{commit}^{{tree}}")]).ok();
    let staged = match kept.name() {
        Some(name) if kept.index != whole => format!(" What was staged is kept in Git as {name}."),
        _ => kept
            .forget(path)
            .map_or_else(|e| format!(" {e}"), |()| String::new()),
    };
    Some(format!(
        "Its uncommitted work stays as the commit “{SUBJECT}”: {why}.{staged}"
    ))
}

/// Restore's last step, once nothing rolls back: `owned`'s checkpoint undone in `path`, recorded.
pub(super) fn restored(dir: &Path, owned: &mut Owned, path: &Path) -> io::Result<Option<String>> {
    let note = owned.checkpoint.take().and_then(|kept| undo(&kept, path));
    super::write(dir, owned).map(|()| note)
}

/// Commits what changed in `owned`'s worktree when it's in place, recorded so restore can undo it;
/// on another branch or none, nothing, and why if it has changes or commits on no branch. Clean
/// there, it has nothing to keep: its commits stay. One cut short goes on with what it recorded.
pub(super) fn keep(dir: &Path, owned: &mut Owned) -> io::Result<()> {
    let Some(path) = super::live(owned).map(Path::to_path_buf) else {
        return Ok(());
    };
    let path = path.as_path();
    // None: a detached HEAD.
    let mut branch = branch::at(path).ok();
    // Detached at its own branch's tip (checked out by commit): back on it, the files untouched.
    if branch.is_none()
        && let Some(own) = &owned.branch
        && let Ok(tip) = git(
            path,
            &["rev-parse", "-q", "--verify", &format!("refs/heads/{own}")],
        )
        && git(path, &["rev-parse", "HEAD"]).is_ok_and(|head| head == tip)
        && git(path, &["switch", "-q", "--no-guess", own]).is_ok()
    {
        branch = Some(own.clone());
    }
    let held = inner::held(path)?;
    if branch.as_ref() != owned.branch.as_ref() {
        let on = branch.map_or_else(
            || "off its branch".into(),
            |b| format!("on another branch, {b}"),
        );
        let status = ["status", "--porcelain", "-z", "--untracked-files=all", "--"].into_iter();
        let status: Vec<&str> = status.chain(held.iter().map(String::as_str)).collect();
        if !git(path, &status)?.is_empty() {
            return err(format!(
                "Its folder is {on}, with changes not saved yet. Switch it back to its branch, then try again."
            ));
        }
        // Detached, its commits on no branch would go with the worktree.
        let loose = [
            "rev-list",
            "-n1",
            "HEAD",
            "--not",
            "--branches",
            "--tags",
            "--remotes",
        ];
        if !git(path, &loose)?.is_empty() {
            return err(format!(
                "Its folder is {on}, with work saved on no branch. Switch it back to its branch, then try again."
            ));
        }
        return Ok(());
    }
    // Refuse to commit over an active merge/rebase/cherry-pick/revert or unresolved conflicts.
    let admin = owned.admin.as_deref().map(PathBuf::from).or_else(|| {
        git(path, &["rev-parse", "--path-format=absolute", "--git-dir"])
            .ok()
            .map(PathBuf::from)
    });
    if let Some(admin) = admin {
        let active = [
            ("MERGE_HEAD", "merge"),
            ("rebase-merge", "rebase"),
            ("rebase-apply", "rebase"),
            ("CHERRY_PICK_HEAD", "cherry-pick"),
            ("REVERT_HEAD", "revert"),
        ]
        .into_iter()
        .find(|(f, _)| admin.join(f).exists());
        if let Some((_, op)) = active {
            return err(format!(
                "A git {op} is in progress in this worktree; finish or abort it first."
            ));
        }
    }
    if !git(path, &["ls-files", "--unmerged", "-z"])?.is_empty() {
        return err("This worktree has unresolved merge conflicts; resolve them first.".into());
    }
    // Where the branch was and the index as the user left it, staged and not, recorded before all
    // of it is added; one already recorded (a try cut short, a restore that didn't get to undo its
    // own) is gone on with, its commits undone together.
    let created = owned.checkpoint.is_none();
    let mut kept = match owned.checkpoint.take() {
        Some(kept) => kept,
        None => {
            let kept = Kept {
                id: ref_key(dir),
                base: git(path, &["rev-parse", "HEAD"])?,
                commit: None,
                index: git(path, &["write-tree"]).ok(),
            };
            if let (Some(name), Some(tree)) = (kept.name(), &kept.index) {
                super::prune::git_ref(path, &["update-ref", &name, tree])?;
            }
            owned.checkpoint = Some(kept.clone());
            super::write(dir, owned)?;
            kept
        }
    };
    let rollback = |owned: &mut Owned, kept: &Kept| {
        if created && git(path, &["rev-parse", "HEAD"]).ok().as_deref() == Some(kept.base.as_str())
        {
            if let Some(tree) = &kept.index
                && git(path, &["read-tree", tree]).is_ok()
            {
                let _ = git(path, &["update-index", "-q", "--refresh"]);
            }
            let _ = kept.forget(path);
            owned.checkpoint = None;
            let _ = super::write(dir, owned);
        }
    };
    let add = ["add", "-A", "--"].into_iter();
    let add_args: Vec<&str> = add.chain(held.iter().map(String::as_str)).collect();
    if let Err(e) = git(path, &add_args) {
        rollback(owned, &kept);
        return Err(e);
    }
    let staged = match git(path, &["diff", "--cached", "--name-only", "-z"]) {
        Ok(s) => s,
        Err(e) => {
            rollback(owned, &kept);
            return Err(e);
        }
    };
    let head = if staged.is_empty() {
        git(path, &["rev-parse", "HEAD"])?
    } else {
        let mut commit_args = vec![];
        if git(path, &["config", "--get", "user.name"]).map_or(true, |s| s.trim().is_empty()) {
            commit_args.extend(["-c", "user.name=Brigadier"]);
        }
        if git(path, &["config", "--get", "user.email"]).map_or(true, |s| s.trim().is_empty()) {
            commit_args.extend(["-c", "user.email=brigadier@local"]);
        }
        commit_args.extend(["commit", "--quiet", "--no-verify", "-m", SUBJECT]);
        if let Err(e) = git(path, &commit_args) {
            rollback(owned, &kept);
            return Err(e);
        }
        git(path, &["rev-parse", "HEAD"])?
    };
    // A try cut short after its commit left the branch past where it was.
    if head != kept.base {
        kept.commit = Some(head);
    }
    // Nothing to commit can still be staging that differs from the branch: kept to come back.
    let tip = git(path, &["rev-parse", "HEAD^{tree}"])?;
    if kept.commit.is_none() && kept.index.as_ref().is_none_or(|index| *index == tip) {
        kept.forget(path)?;
        owned.checkpoint = None;
    } else {
        owned.checkpoint = Some(kept);
    }
    super::write(dir, owned)
}

/// A checkpoint that made no commit, its folder as the branch's tip but its staging not: the index
/// comes back over that tip while it's still where it was; else it stays kept, and the note says
/// where.
fn staged(kept: &Kept, path: &Path) -> Option<String> {
    let (Some(name), Some(tree)) = (kept.name(), &kept.index) else {
        return kept.forget(path).err().map(|e| e.to_string());
    };
    let why = match git(path, &["rev-parse", "HEAD"]) {
        Ok(head) if head != kept.base => "commits went on top of it while it was archived",
        Ok(_) if git(path, &["read-tree", tree]).is_ok() => {
            let _ = git(path, &["update-index", "-q", "--refresh"]);
            return kept.forget(path).err().map(|e| e.to_string());
        }
        _ => "Git was busy in its folder as it came back",
    };
    Some(format!(
        "What was staged didn't come back: {why}. It's kept in Git as {name}."
    ))
}
