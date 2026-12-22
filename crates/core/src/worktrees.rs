//! A title-named worktree at `sessions/<id>/worktree` [D35, D160, D210, D1217].
//! Copies `.worktreeinclude` files [D178] and runs trusted project setup before the first turn
//! [D166, D202, D211]. `worktree.json` records each owned piece for rollback and delete [D35, D181].

use crate::adapters::setup;
pub use crate::worktree_setup::{SCRIPT_FILES, Startup, setup_state, wrap};
use crate::{Spec, ids, projects, session_dir, write_atomic};
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

pub mod adopt;
mod branch;
mod copy;
use branch::has_branch;
pub use branch::rename_held;
pub(crate) use copy::drain_copy;
mod branches;
pub(crate) mod checkpoint;
mod freed;
pub use branches::{drop_branches, put_branches};
pub(crate) use freed::discard;
pub use freed::{free, free_anyway, shed};
mod hand;
pub mod inner;
mod kept;
mod made;
use kept::keeps;
pub use kept::kept;
pub(crate) use made::made;
pub mod busy;
pub mod gate;
pub(crate) mod landing;
pub mod lost;
mod missing;
mod modes;
use missing::{drop_aside, live, registration, set_aside};
pub mod names;
pub mod prune;
pub mod slot;
pub mod update;
pub use hand::{RETAINED, WORK_ROOT, default_in, folder, handover, path};
pub use landing::{
    Landing, Lands, external_landing, landed, lands, merge_tree, merged, own_unlanded, unlanded,
};
pub use missing::restore_missing;
pub use prune::branches;

pub const RECORD: &str = "worktree.json";
/// Proposed: making or removing a worktree of a big repository can take a while.
const GIT_SECS: u64 = 300;

/// What a session owns in its project's repository. Each piece is set once it exists.
#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Owned {
    /// The main checkout.
    repo: String,
    /// The branch it started from, or the commit when HEAD was detached (proposed).
    base: String,
    base_commit: String,
    branch: Option<String>,
    path: Option<String>,
    /// Git's own folder for the worktree's registration.
    admin: Option<String>,
    /// An unfinished create: the daemon retries its rollback at its start.
    failed: bool,
    /// A rename under way, recorded before git renames it [D35]: see `branch::settled`.
    renaming: Option<String>,
    /// The last landing into the base: it goes wherever this record goes [D1049, D1082].
    landing: Option<Landing>,
    /// The deleted session that made it and handed it on, whose folder holds it [D1080].
    inherited: Option<String>,
    /// Its branch that went with an archive, its base holding all of it: restore makes it again.
    freed: Option<freed::Freed>,
    /// Started on a branch that was there before (a PR's, by an older build): delete never takes it [D703].
    on: bool,
    /// The token its create made `branch` with (`made`): undo takes only that branch [D35].
    made: Option<String>,
    /// The archive's checkpoint, which restore undoes into the folder [D180].
    checkpoint: Option<checkpoint::Kept>,
}

fn err<T>(message: String) -> io::Result<T> {
    Err(io::Error::other(message))
}

/// Git in `dir` and nowhere else: what the environment says about another repository is dropped,
/// as the old app's runner did, and it never prompts.
pub(crate) fn command(dir: &Path) -> Command {
    command_in(dir, None)
}

pub(crate) fn command_in(dir: &Path, path: Option<&std::ffi::OsStr>) -> Command {
    let mut command = with_hooks_in(dir, path);
    // No repository hooks before its trust gate [D166, D211]; checkouts by one worker a core.
    command.args([
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "checkout.workers=0",
    ]);
    command
}

/// `command` with the repository's own hooks, for a trusted project's push (Git LFS's pre-push).
pub(crate) fn with_hooks_in(dir: &Path, path: Option<&std::ffi::OsStr>) -> Command {
    let mut command = match path {
        Some(_) => brigadier_frames::spawn::git_in(path),
        None => brigadier_frames::spawn::git(),
    };
    for key in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_COMMON_DIR",
        "GIT_INDEX_FILE",
        "GIT_PREFIX",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_NAMESPACE",
        "GIT_CEILING_DIRECTORIES",
        "GIT_DISCOVERY_ACROSS_FILESYSTEM",
    ] {
        command.env_remove(key);
    }
    command.env("GIT_TERMINAL_PROMPT", "0").arg("-C").arg(dir);
    command
}

fn git(dir: &Path, args: &[&str]) -> io::Result<String> {
    let mut command = command(dir);
    command.args(args);
    let out = setup::run(&mut command, checkpoint::secs(args)).map_err(io::Error::other)?;
    if !out.status.success() {
        let why = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return err(format!("git {}: {why}", args.join(" ")));
    }
    Ok(String::from_utf8(out.stdout)
        .map_err(io::Error::other)?
        .trim_end_matches('\n')
        .to_string())
}

/// One create, archive, restore or delete at a time per session.
pub fn lock(dir: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("worktree.lock"))?;
    file.lock()?;
    Ok(file)
}

fn read(dir: &Path) -> io::Result<Option<Owned>> {
    match fs::read(dir.join(RECORD)) {
        Ok(bytes) => Ok(Some(branch::settled(hand::plain(serde_json::from_slice(
            &bytes,
        )?)))),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn write(dir: &Path, owned: &Owned) -> io::Result<()> {
    write_atomic(&dir.join(RECORD), &serde_json::to_vec_pretty(owned)?)
}

/// The branch (or commit) a session's worktree started from; none without one.
pub fn base(dir: &Path) -> Option<String> {
    read(dir).ok().flatten().map(|owned| owned.base)
}

/// Makes the session's worktree unless it's whole: a start cut short before it was finishes it
/// here, its unfinished create undone first. A failed create that undid itself leaves no `RECORD`;
/// one it couldn't undo stays recorded [D35]. `carry`: the checkout's uncommitted work comes too.
pub fn ensure(
    spec: &Spec,
    project: &projects::Project,
    base: Option<&str>,
    title: &str,
    carry: bool,
) -> io::Result<()> {
    {
        let _one = lock(&spec.dir)?;
        match read(&spec.dir)? {
            Some(owned) if !owned.failed => return Ok(()),
            Some(owned) => {
                undo(&owned)?;
                fs::remove_file(spec.dir.join(RECORD))?;
            }
            None => {}
        }
    }
    create(spec, project, base, None, title, None)?;
    carry.then(|| copy::carry(&spec.dir)).transpose().map(drop)
}

/// Makes the session's worktree from `base`, else the project's current branch, with its files to copy. A failure undoes what
/// it made; one it can't undo stays recorded for the daemon to retry.
/// `at`: a fork's start, the commit its answer's files were taken on, on `base` [D1068]. `path`: where it goes (None: `worktree` in `spec.dir`, its record's folder).
pub fn create(
    spec: &Spec,
    project: &projects::Project,
    base: Option<&str>,
    at: Option<&str>,
    title: &str,
    path: Option<&Path>,
) -> io::Result<()> {
    let path = &path.map_or_else(|| default_in(&spec.dir), Path::to_path_buf);
    let (repo, picks) = (Path::new(&project.folder), &project.include);
    if let Some(why) = brigadier_frames::procs::gone(&project.folder) {
        return err(why);
    }
    let _one = lock(&spec.dir)?;
    // Gone: a delete (Remove project's) holding the lock meanwhile took the session (a claim's too).
    let session = (spec.dir.ancestors().find(|d| d.ends_with(&spec.id))).unwrap_or(&spec.dir);
    if !session.join("session.json").exists() || read(&spec.dir)?.is_some() {
        return err("This chat is gone or already has a worktree record.".into());
    }
    let (base_commit, base) = match base {
        // A fork's commit stands in below, whatever became of its base since.
        Some(base) if at.is_some() => (String::new(), base.to_string()),
        // A send as new starts where its source started [D204].
        Some(base) => (
            git(
                repo,
                &[
                    "rev-parse",
                    "--verify",
                    "--quiet",
                    &format!("{base}^{{commit}}"),
                ],
            )
            .or_else(|_| err(format!("{base} isn't in this project any more.")))?,
            base.to_string(),
        ),
        None => {
            let commit = git(repo, &["rev-parse", "--verify", "HEAD"])
                .or_else(|_| err("This project has no commit to start from.".into()))?;
            let name = branch::at(repo).unwrap_or(commit.clone());
            (commit, name)
        }
    };
    let base_commit = match at {
        Some(at) => git(
            repo,
            &["rev-parse", "--verify", &format!("{at}^{{commit}}")],
        )?,
        None => base_commit,
    };
    let (names_lock, branch) = names::reserve(repo, project.branch_prefix.as_deref(), title, None)?;
    if has_branch(repo, &branch) {
        return err(format!("A branch {branch} already exists."));
    }
    crate::worktree_setup::begin(&spec.dir, &branch, &base)?;
    let mut owned = Owned {
        repo: repo.display().to_string(),
        base,
        base_commit,
        failed: true,
        ..Default::default()
    };
    write(&spec.dir, &owned)?;
    let made = make(spec, path, repo, &branch, picks, &mut owned, names_lock).and_then(|()| {
        owned.failed = false;
        write(&spec.dir, &owned)
    });
    if let Err(e) = made {
        let step = crate::worktree_setup::finish(&spec.dir, Some(e.to_string()));
        owned.failed = true;
        let recorded = write(&spec.dir, &owned);
        match undo(&owned) {
            Ok(()) => fs::remove_file(spec.dir.join(RECORD))?,
            Err(rollback) => {
                recorded?;
                return err(format!("{e}; rollback failed: {rollback}"));
            }
        }
        step?;
        return Err(e);
    }
    Ok(())
}

fn make(
    spec: &Spec,
    path: &Path,
    repo: &Path,
    branch: &str,
    picks: &[String],
    owned: &mut Owned,
    names_lock: names::RepoLock,
) -> io::Result<()> {
    // Named before git makes it [D35].
    let made = made::token();
    owned.branch = Some(branch.into());
    owned.made = Some(made.clone());
    write(&spec.dir, owned)?;
    made::make(repo, branch, &owned.base_commit, &made)?;
    // Branch ref is atomically reserved; release the repo-wide lock before checkout & build sharing.
    drop(names_lock);
    if path.symlink_metadata().is_ok() {
        return err(format!("{} already exists", path.display()));
    }
    owned.path = Some(path.display().to_string());
    write(&spec.dir, owned)?;
    if let Some(up) = path.parent() {
        fs::create_dir_all(up)?;
    }
    let added = slot::add(spec, repo, path, branch, picks);
    owned.admin = git(path, &["rev-parse", "--path-format=absolute", "--git-dir"]).ok();
    if let Ok(path) = brigadier_frames::canonical(path) {
        owned.path = Some(path.display().to_string());
    }
    write(&spec.dir, owned)?;
    added?;
    if owned.admin.is_none() {
        return err("Git did not report the worktree's registration.".into());
    }
    copy::include(repo, path, picks)?;
    let later = copy::later(spec, path);
    copy::share_built(&spec.dir, repo, &owned.base, path, picks, later)
}

/// Removes the worktree and its registration, by their recorded paths only.
fn unregister(owned: &Owned) -> io::Result<()> {
    prune::unregister(owned)
}

/// Undoes a create: the worktree, any partial folder left by `worktree add`, its registration,
/// and the branch it made.
fn undo(owned: &Owned) -> io::Result<()> {
    unregister(owned)?;
    if let Some(path) = owned.path.as_deref()
        && Path::new(path).symlink_metadata().is_ok()
    {
        crate::os::remove_tree(Path::new(path))?;
    }
    let repo = Path::new(&owned.repo);
    if let Some(branch) = &owned.branch
        && has_branch(repo, branch)
        && made::ours(repo, branch, owned.made.as_deref())?
    {
        prune::git_ref(repo, &["branch", "-D", branch])?;
    }
    Ok(())
}

/// What a free does first: the worktree's changes committed to its branch, or why they couldn't be.
/// For several freed together, so none goes before all are kept. Under `lock`.
pub fn checkpoint(dir: &Path) -> io::Result<()> {
    read(dir)?.map_or(Ok(()), |mut owned| checkpoint::keep(dir, &mut owned))
}

/// Whether the session's worktree is in place.
pub fn present(dir: &Path) -> bool {
    matches!(read(dir), Ok(Some(o)) if live(&o).is_some())
}

/// The session's branch while it exists: Remove project's preview counts the merged ones.
pub fn branch(dir: &Path) -> io::Result<Option<String>> {
    Ok(read(dir)?.and_then(|o| o.branch.filter(|b| has_branch(Path::new(&o.repo), b))))
}

/// Takes a session's worktree away for delete [D35, D181]. `drop`: all goes, nothing kept first
/// (`freed::drop_all`). Else freed as above, then its branch goes when its base holds all of it;
/// a branch with work that never landed, kept, is returned. The caller holds `lock`.
pub fn delete(dir: &Path, drop: bool) -> io::Result<Option<String>> {
    // A create that failed is undone as at a sweep: only a branch it made goes [D35].
    if let Some(owned) = read(dir)?.filter(|o| o.failed) {
        return undo(&owned).map(|()| None);
    }
    if drop {
        return freed::drop_all(dir).map(|()| None);
    }
    // The user confirmed it: a process the session didn't start doesn't refuse it [D52].
    free_anyway(dir)?;
    let Some(mut owned) = read(dir)? else {
        return Ok(None);
    };
    hand::drop_maker(dir, &owned)?;
    freed::settle(dir, &mut owned)?;
    let repo = Path::new(&owned.repo);
    let Some(branch) = owned.branch.clone().filter(|b| has_branch(repo, b)) else {
        return Ok(None);
    };
    // A PR's or another session's branch stays and isn't this session's to offer deleting [D703].
    if keeps(dir, &owned, &branch).is_some() {
        return Ok(None);
    }
    if unlanded(dir)?.is_some() {
        return Ok(Some(branch));
    }
    // Only the branch this session made or was handed, as its record names it, renamed or not
    // [D181, D1080].
    prune::git_ref(repo, &["branch", "-D", &branch])?;
    Ok(None)
}

/// Puts an archived session's worktree back at its path on its branch, with its files to copy and
/// its work uncommitted again, or why it stays a commit [D178, D180, D211]. A failure removes what
/// it added, so restore can run again. The caller holds `lock`.
pub fn restore(dir: &Path, picks: &[String]) -> io::Result<Option<String>> {
    let Some(mut owned) = read(dir)? else {
        return Ok(None);
    };
    let Some(path) = owned.path.clone() else {
        return Ok(None);
    };
    // What a free cut short set aside: its work is on the branch.
    drop_aside(dir, &owned)?;
    if Path::new(&path).exists() {
        return Ok(None);
    }
    let brought = freed::bring_back(dir, &mut owned)?;
    let Some(branch) = owned.branch.clone() else {
        return Ok(None);
    };
    let repo = PathBuf::from(&owned.repo);
    if !has_branch(&repo, &branch) {
        return err(format!(
            "Its branch {branch} is gone, so its work can't come back."
        ));
    }
    modes::begin(dir)?;
    crate::worktree_setup::begin(dir, &branch, &owned.base)?;
    if let Some(up) = Path::new(&path).parent() {
        fs::create_dir_all(up)?;
    }
    let made = git(&repo, &["worktree", "add", "--quiet", &path, &branch])
        .and_then(|_| {
            owned.admin = git(
                Path::new(&path),
                &["rev-parse", "--path-format=absolute", "--git-dir"],
            )
            .ok();
            if owned.admin.is_none() {
                return err("Git did not report the worktree's registration.".into());
            }
            write(dir, &owned)
        })
        .and_then(|()| copy::include(&repo, Path::new(&path), picks))
        .and_then(|()| modes::put(dir, Path::new(&path)))
        .and_then(|()| copy::share_built(dir, &repo, &owned.base, Path::new(&path), picks, false));
    if let Err(e) = made {
        let step = crate::worktree_setup::finish(dir, Some(e.to_string()));
        freed::rollback_restore(dir, &mut owned, brought)
            .map_err(|r| io::Error::other(format!("{e}; rollback failed: {r}")))?;
        step?;
        return Err(e);
    }
    checkpoint::restored(dir, &mut owned, Path::new(&path))
}

/// At the daemon's start: undoes each create that failed and couldn't undo itself, and removes
/// its session once it has; then each delete cut short. A session whose lock is held is at work (a
/// turn start holds it till its agent has the turn, a create in flight reads as failed): it's
/// swept off the start once free, so the daemon listens without waiting on it [D2].
pub fn sweep(data: &Path) {
    let mut busy = vec![];
    for id in ids(data) {
        let dir = session_dir(data, &id);
        match brigadier_frames::take_lock(&dir.join("worktree.lock")) {
            Ok(Some(one)) => undo_failed(&dir, one),
            Ok(None) => busy.push(dir),
            Err(_) => {}
        }
    }
    std::thread::spawn(move || {
        for dir in busy {
            if let Ok(one) = lock(&dir) {
                undo_failed(&dir, one);
            }
        }
    });
    // Deletes cut short run again; archives and restores, off the start [D35, D180].
    crate::session::sweep(data);
    crate::projects::sweep(data);
}

/// Under the session's lock `one`, read again: a folder chat's claims first, the same way [D494].
fn undo_failed(dir: &Path, one: File) {
    let _ = crate::worktree_setup::cut_build(dir); // A restore's clone cut short ends.
    let undone = |d: &Path| matches!(read(d), Ok(Some(o)) if o.failed && undo(&o).is_ok());
    let claims: Vec<PathBuf> = crate::folder::claims(dir)
        .into_iter()
        .map(|(_, rec)| rec)
        .filter(|d| undone(d))
        .collect();
    for claim in claims {
        let _ = crate::os::remove_tree(&claim);
    }
    let remove_root = undone(dir);
    if remove_root {
        let _ = crate::background::drop_temp(dir);
    }
    // Release worktree.lock before removing `dir`, or Windows refuses with ERROR_DIR_NOT_EMPTY.
    drop(one);
    if remove_root {
        let _ = crate::os::remove_tree(dir);
    }
}
