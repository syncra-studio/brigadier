//! The files a new worktree copies from its repository, and what Project settings offers to copy.

use super::{command, err, git};
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, Write};
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

/// Marker signaling a background `share_built` copy to stop immediately so a caller holding
/// `worktree.lock` (`delete`, `archive`, `free`, `slot::taken`) can drain `COPY_LOCK` deadlock-free.
pub(super) const COPY_CANCEL: &str = "copy.cancel";

const SKIP_DIRS: &[&str] = &[
    "node_modules",
    "target",
    ".next",
    ".nuxt",
    ".gradle",
    ".venv",
    "__pycache__",
];

/// Copies the untracked files that `.worktreeinclude` or the project's picks name and git also
/// ignores [D178, D211]. Links stay links; neither the source nor destination may traverse a
/// linked directory. Build output comes after, as its own step (`share_built`).
pub(super) fn include(repo: &Path, to: &Path, picks: &[String]) -> io::Result<()> {
    files(repo, to, &selected(repo, picks)?)
}

/// Copies `files`, each named from `repo`, to the same place in `to`.
fn files(repo: &Path, to: &Path, files: &[String]) -> io::Result<()> {
    if files.is_empty() {
        return Ok(());
    }
    let canon_repo = brigadier_frames::canonical(repo)?;
    let canon_to = brigadier_frames::canonical(to)?;
    for rel in files {
        let (src, dst) = (repo.join(rel), to.join(rel));
        let parent = dst.parent().unwrap_or(to);
        // Use `symlink_metadata` so dangling symlinks are checked instead of skipped past.
        let existing = parent
            .ancestors()
            .find(|p| p.symlink_metadata().is_ok())
            .unwrap_or(to);
        let src_parent = src.parent().unwrap_or(repo);
        let src_existing = src_parent
            .ancestors()
            .find(|p| p.symlink_metadata().is_ok())
            .unwrap_or(repo);
        if !crate::os::path_starts_with(&brigadier_frames::canonical(existing)?, &canon_to)
            || !crate::os::path_starts_with(
                &brigadier_frames::canonical(src_existing)?,
                &canon_repo,
            )
        {
            return err(format!("{rel} leaves the worktree or repository"));
        }
        fs::create_dir_all(parent)?;
        let kind = fs::symlink_metadata(&src)?.file_type();
        if kind.is_symlink() {
            #[cfg(unix)]
            std::os::unix::fs::symlink(fs::read_link(&src)?, &dst)?;
            // As git does with no symlinks: a file holding the link's text.
            #[cfg(windows)]
            fs::write(&dst, fs::read_link(&src)?.as_os_str().as_encoded_bytes())?;
        } else if kind.is_file() {
            if super::lost::clone_file(&src, &dst).is_err() {
                fs::copy(&src, &dst)?;
            }
        } else {
            return err(format!("{rel} is not a regular file or a symbolic link"));
        }
    }
    Ok(())
}

/// Brings the main checkout's uncommitted work into the session's new worktree, started from the
/// branch it has checked out (`--carry-changes`): its staged and unstaged changes as one diff, and
/// its untracked files git doesn't ignore. The checkout is only read. A failure undoes the create.
pub(super) fn carry(dir: &Path) -> io::Result<()> {
    let _one = super::lock(dir)?;
    let Some(owned) = super::read(dir)?.filter(|o| !o.failed) else {
        return Ok(());
    };
    let repo = Path::new(&owned.repo);
    let Some(to) =
        super::live(&owned).filter(|_| super::branch::at(repo).ok() == Some(owned.base.clone()))
    else {
        return Ok(());
    };
    let carried = (|| {
        let mut diff = command(repo);
        diff.args([
            "-c",
            "diff.noprefix=false",
            "diff",
            "--binary",
            "--no-ext-diff",
            "--no-textconv",
            "--ignore-submodules",
            "HEAD",
        ]);
        let out =
            crate::adapters::setup::run(&mut diff, super::GIT_SECS).map_err(io::Error::other)?;
        if !out.status.success() {
            return err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        if !out.stdout.is_empty() {
            let patch = dir.join("carry.patch");
            fs::write(&patch, &out.stdout)?;
            let applied = git(to, &["apply", "--binary", &patch.to_string_lossy()]);
            let _ = fs::remove_file(&patch);
            applied?;
        }
        let untracked = git(repo, &["ls-files", "-z", "--others", "--exclude-standard"])?;
        let all: Vec<String> = untracked
            .split('\0')
            .filter(|f| !f.is_empty() && !f.ends_with('/'))
            .map(String::from)
            .collect();
        files(repo, to, &all)
    })();
    let Err(e) = carried else {
        return Ok(());
    };
    drain_copy(dir);
    let _ = crate::worktree_setup::finish(dir, Some(e.to_string()));
    super::undo(&owned)?;
    fs::remove_file(dir.join(super::RECORD))?;
    err(format!(
        "Your uncommitted changes couldn't be brought into the new worktree: {e}"
    ))
}

/// The paths `include` copies from `repo`: named by its rules, and ignored by git.
/// Fast-paths plain file picks without walking `repo`, and prunes build/dep trees from `ls-files`
/// unless an include rule explicitly names them.
pub(super) fn selected(repo: &Path, picks: &[String]) -> io::Result<Vec<String>> {
    let rules = repo.join(".worktreeinclude");
    // Git follows a link when it reads the rules: only a regular file is taken.
    let has_rules = fs::symlink_metadata(&rules).is_ok_and(|m| m.is_file());
    if !has_rules && picks.is_empty() {
        return Ok(vec![]);
    }
    // Fast path: no `.worktreeinclude` and every pick is a literal relative file path.
    let plain = |p: &str| {
        !p.is_empty()
            && !p.ends_with('/')
            && !p.contains(['*', '?', '[', ']', '!', '\\'])
            && !p.starts_with('/')
    };
    let named = if !has_rules && picks.iter().all(|p| plain(p)) {
        let mut present = String::new();
        for p in picks {
            let full = repo.join(p);
            if fs::symlink_metadata(&full).is_ok_and(|m| m.is_file() || m.is_symlink()) {
                present.push_str(p);
                present.push('\0');
            }
        }
        present
    } else {
        let rule_text = if has_rules {
            fs::read_to_string(&rules).unwrap_or_default()
        } else {
            String::new()
        };
        let active_rules: Vec<&str> = rule_text
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && !l.starts_with('#'))
            .chain(picks.iter().map(String::as_str))
            .collect();
        if active_rules.is_empty() {
            return Ok(vec![]);
        }
        let mut args = vec!["ls-files", "-z", "--others", "--ignored"]
            .into_iter()
            .map(String::from)
            .collect::<Vec<_>>();
        if has_rules {
            args.push(format!("--exclude-from={}", rules.display()));
        }
        args.extend(picks.iter().map(|p| format!("--exclude=/{p}")));
        args.push("--".into());
        args.push(":/".into());
        for dir in SKIP_DIRS {
            if !active_rules.iter().any(|r| r.contains(dir)) {
                args.push(format!(":(exclude){dir}"));
            }
        }
        git(repo, &args.iter().map(String::as_str).collect::<Vec<_>>())?
    };
    if named.is_empty() {
        return Ok(vec![]);
    }
    let mut child = command(repo)
        .args(["check-ignore", "-z", "--stdin"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(named.as_bytes());
    }
    let out = child.wait_with_output()?;
    // `git check-ignore` exits 0 when at least one path is ignored, 1 when none are.
    if !matches!(out.status.code(), Some(0 | 1)) {
        let why = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return err(format!("git check-ignore: {why}"));
    }
    let ignored = String::from_utf8(out.stdout).map_err(io::Error::other)?;
    Ok(ignored
        .split('\0')
        .filter(|p| !p.is_empty())
        .map(String::from)
        .collect())
}

/// Whether `path`'s build output copies in beside its agent [D56]: a session's own worktree, unless
/// its project has a setup or background script, which runs before its agent and reads that output,
/// or it is a fork still writing its snapshot (`FORKING`).
pub(super) fn later(spec: &crate::Spec, path: &Path) -> bool {
    let projects = crate::projects::list(&crate::data_of(spec)).unwrap_or_default();
    let scripted = (projects
        .iter()
        .find(|p| Some(&p.id) == spec.project.as_ref()))
    .is_some_and(|p| {
        p.trusted == Some(true) && !(p.setup.trim().is_empty() && p.background.trim().is_empty())
    });
    path == super::default_in(&spec.dir)
        && !scripted
        && !spec.dir.join(crate::fork::FORKING).exists()
}

/// Signals any in-flight background `share_built` on `dir` to stop and waits for `COPY_LOCK`.
/// Safe to call while holding `worktree.lock` because the background thread uses `lock_beside`.
pub(crate) fn drain_copy(dir: &Path) {
    let lock_path = dir.join(crate::worktree_setup::COPY_LOCK);
    if !lock_path.exists() {
        return;
    }
    if let Ok(Some(_)) = brigadier_frames::take_lock(&lock_path) {
        return;
    }
    let cancel = dir.join(COPY_CANCEL);
    let _ = fs::write(&cancel, b"");
    if let Ok(file) = OpenOptions::new().write(true).open(&lock_path) {
        let _ = file.lock();
    }
    let _ = fs::remove_file(&cancel);
}

/// Non-deadlocking `worktree.lock` acquisition for the background `share_built` thread (which
/// holds `COPY_LOCK`): polls `try_lock` and bails immediately if `drain_copy`, archive, or delete
/// cancelled the copy.
fn lock_beside(dir: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("worktree.lock"))?;
    for _ in 0..500 {
        if dir.join(COPY_CANCEL).exists()
            || !dir.join("session.json").exists()
            || crate::session::retired(dir).is_some()
        {
            return Err(io::Error::other("Its build copy was cancelled."));
        }
        match file.try_lock() {
            Ok(()) => return Ok(file),
            Err(TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(10)),
            Err(TryLockError::Error(e)) => return Err(e),
        }
    }
    Err(io::Error::other(
        "Timed out waiting for worktree lock during build copy.",
    ))
}

/// The worktree's step done, the base's build output cloned in as its own step, so a big one reads as itself;
/// a project with none to share shows no step, as it begins only at the first clone. `later`: in the
/// background under `COPY_LOCK`, its agent starting at once while builds wait for it [D56]; one cut
/// short leaves only its stage, which the next start removes.
pub(super) fn share_built(
    dir: &Path,
    repo: &Path,
    base: &str,
    to: &Path,
    picks: &[String],
    later: bool,
) -> io::Result<()> {
    crate::worktree_setup::finish(dir, None)?;
    // Only spawn detached background cloning inside the long-lived daemon; a standalone CLI exits
    // immediately and would abort the thread mid-clone.
    if !later || !crate::os::is_daemon_mode() {
        return shared(dir, repo, base, to, picks, None);
    }
    let lock = brigadier_frames::take_lock(&dir.join(crate::worktree_setup::COPY_LOCK))?;
    let lock = lock.ok_or_else(|| io::Error::other("Its build output is already copying."))?;
    let _ = fs::remove_file(dir.join(COPY_CANCEL));
    let (dir, repo, base) = (dir.to_path_buf(), repo.to_path_buf(), base.to_string());
    let (to, picks) = (to.to_path_buf(), picks.to_vec());
    // shortcut: a start run in a CLI with no daemon ends its copy as it exits, as a cut-short one.
    std::thread::spawn(move || {
        let _lock = lock;
        let quit = || {
            !dir.join("session.json").exists()
                || crate::session::retired(&dir).is_some()
                || dir.join(COPY_CANCEL).exists()
        };
        // Its clone takes a place of its own, as the start that spawned it has let its go: on
        // this thread, never twice on one. A cancel while it waits lets `copy.lock` go, as a
        // start holding a place may be draining it.
        let Some(_gate) = super::gate::hold_unless(quit) else {
            return;
        };
        // An archive or delete meanwhile, under the same lock, leaves nothing made again.
        let place = |into: &mut dyn FnMut() -> io::Result<()>| {
            let _held = lock_beside(&dir)?;
            match dir.join("session.json").exists()
                && crate::session::retired(&dir).is_none()
                && !dir.join(COPY_CANCEL).exists()
                && to.join(".git").exists()
            {
                true => into(),
                false => Err(io::Error::other("Its worktree is gone.")),
            }
        };
        if let Err(e) = shared(&dir, &repo, &base, &to, &picks, Some(&place)) {
            eprintln!("brigadierd: copy {}: {e}", dir.display());
        }
    });
    Ok(())
}

fn shared(
    dir: &Path,
    repo: &Path,
    base: &str,
    to: &Path,
    picks: &[String],
    beside: Option<&super::lost::Place<'_>>,
) -> io::Result<()> {
    let stage = dir.join(crate::worktree_setup::COPY_STAGE);
    if stage.symlink_metadata().is_ok() {
        let _ = crate::os::remove_tree(&stage);
    }
    let mut began = Ok(());
    let shared = super::lost::seed(repo, base, to, picks, &stage, beside, &mut || {
        began = match beside {
            Some(_) => lock_beside(dir).and_then(|_held| {
                if dir.join("session.json").exists() {
                    crate::worktree_setup::begin_build(dir, true)
                } else {
                    Ok(())
                }
            }),
            None => crate::worktree_setup::begin_build(dir, false),
        };
    });
    let _ = crate::os::remove_tree(&stage);
    began?;
    match beside {
        Some(_) => {
            if let Ok(_held) = lock_beside(dir)
                && dir.join("session.json").exists()
            {
                crate::worktree_setup::finish_build(dir, shared)?;
            }
            Ok(())
        }
        None => crate::worktree_setup::finish_build(dir, shared),
    }
}
