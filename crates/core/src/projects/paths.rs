use super::{GIT_SECS, Project, err, list};
use brigadier_frames::system::{self, home_path};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// The top folder of the main checkout of the repository `dir` is in, canonical: a linked
/// worktree gives its main checkout's, so every worktree of one repository is one project.
pub fn root(dir: &Path) -> Option<PathBuf> {
    if let Some(fast) = root_fast(dir) {
        return fast;
    }
    root_checked(dir).ok().flatten()
}

/// Pure-Rust fast path for `root` on standard checkouts and linked worktrees, avoiding two
/// sequential `git` spawns per call; returns `None` for unusual layouts (submodules, bare-repo
/// worktrees, custom `core.worktree`) so `root` falls back to `root_checked`.
fn root_fast(dir: &Path) -> Option<Option<PathBuf>> {
    if !dir.is_dir() {
        return Some(None);
    }
    let canon = brigadier_frames::canonical(dir).ok();
    let start = canon.as_deref().unwrap_or(dir);
    let Some(top) = start.ancestors().find(|d| d.join(".git").exists()) else {
        return Some(None);
    };
    if start.starts_with(top.join(".git"))
        || start
            .ancestors()
            .take_while(|d| *d != top)
            .any(|d| d.join("HEAD").is_file() && d.join("objects").is_dir())
    {
        return None;
    }
    let (git_dir, common) = crate::worktrees::branch::git_dirs(top)?;
    if git_dir.join("config.worktree").exists() {
        return None;
    }
    let common = brigadier_frames::canonical(&common).ok()?;
    if common.file_name() != Some(std::ffi::OsStr::new(".git")) {
        return None;
    }
    let main = common.parent()?;
    if !main.is_dir() {
        return None;
    }
    let cfg = fs::read_to_string(common.join("config")).ok()?;
    for line in cfg.lines() {
        let t = line.trim();
        if t.get(..8)
            .is_some_and(|k| k.eq_ignore_ascii_case("[include"))
            || t.eq_ignore_ascii_case("bare")
        {
            return None;
        }
        if let Some((k, v)) = t.split_once('=') {
            let (k, v) = (k.trim(), v.trim());
            if k.eq_ignore_ascii_case("worktree")
                || (k.eq_ignore_ascii_case("bare") && !v.eq_ignore_ascii_case("false") && v != "0")
            {
                return None;
            }
        }
    }
    Some(brigadier_frames::canonical(main).ok())
}

/// Like `root`, distinguishing Git not being installed (`NotFound`) from `dir` not being in a repo.
pub fn root_checked(dir: &Path) -> io::Result<Option<PathBuf>> {
    let git = |args: &[&str]| -> io::Result<Option<Vec<u8>>> {
        let mut command = crate::worktrees::command(dir);
        command.args(args);
        match system::run(&mut command, GIT_SECS) {
            Ok(out) => Ok(out.status.success().then_some(out.stdout)),
            Err(e) if e == brigadier_frames::spawn::NO_GIT => {
                Err(io::Error::new(io::ErrorKind::NotFound, e))
            }
            Err(_) => Ok(None),
        }
    };
    let Some(top) = git(&["rev-parse", "--show-toplevel"])? else {
        return Ok(None);
    };
    let top = String::from_utf8_lossy(&top)
        .trim_end_matches(['\r', '\n'])
        .to_string();
    // The first entry is the main checkout, unless the repository is bare.
    let worktrees = git(&["worktree", "list", "--porcelain", "-z"])?.unwrap_or_default();
    let worktrees = String::from_utf8_lossy(&worktrees);
    let first: Vec<&str> = worktrees
        .split('\0')
        .take_while(|f| !f.is_empty())
        .collect();
    let main = first
        .first()
        .and_then(|f| f.strip_prefix("worktree "))
        .filter(|_| !first.contains(&"bare"));
    Ok(brigadier_frames::canonical(main.unwrap_or(&top)).ok())
}

/// Refuses a folder no project may be in: Brigadier's own data folder or one inside it.
fn own(data: &Path, dir: &Path) -> io::Result<()> {
    if brigadier_frames::canonical(data).is_ok_and(|d| dir.starts_with(d)) {
        return err("That folder belongs to Brigadier itself.".into());
    }
    Ok(())
}

/// The guards for a folder that isn't a repository yet, as the old app had them: Brigadier's own
/// folder, and the home folder or one above it. For making or cloning one there (1g).
pub fn plain(data: &Path, dir: &Path) -> io::Result<()> {
    let dir = brigadier_frames::canonical(dir).unwrap_or_else(|_| dir.to_path_buf());
    own(data, &dir)?;
    let home = brigadier_frames::canonical(home_path("")).unwrap_or_else(|_| home_path(""));
    if home.starts_with(&dir) {
        return err("Brigadier won't make a repository of your home folder or a folder above it. Choose a folder inside it.".into());
    }
    Ok(())
}

/// What adding `path` would add: its repository's main checkout, after every guard. Writes
/// nothing, so a step can ask before it touches the disk.
pub fn check(data: &Path, path: &str) -> io::Result<PathBuf> {
    checked(data, path).map(|(folder, _)| folder)
}

/// `check`'s folder, with its kind (`folder::kind`) from the same git reads.
pub(super) fn checked(data: &Path, path: &str) -> io::Result<(PathBuf, String)> {
    let (folder, kind) = repo(data, path)?;
    taken(&list(data)?, &folder)?;
    Ok((folder, kind))
}

/// The main checkout `path` is in, after every guard but "already a project", with its kind.
pub(super) fn repo(data: &Path, path: &str) -> io::Result<(PathBuf, String)> {
    match fs::metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            return err(format!("{path} does not exist"));
        }
        Err(e) => return err(format!("{path}: {e}")),
        Ok(m) if !m.is_dir() => return err("That's a file. Choose a folder.".into()),
        Ok(_) => {}
    }
    let Some(folder) = root_checked(Path::new(path))? else {
        plain(data, Path::new(path))?;
        // A folder holding repositories is added as it is, one project [D494].
        let folder = brigadier_frames::canonical(path)?;
        if crate::folder::repos(&folder).is_empty() {
            return err(format!("{path} is not in a git repository"));
        }
        own(data, &folder)?;
        return Ok((folder, crate::folder::KIND.into()));
    };
    own(data, &folder)?;
    Ok((folder, String::new()))
}

pub(super) fn taken(list: &[Project], folder: &Path) -> io::Result<()> {
    match list.iter().find(|p| Path::new(&p.folder) == folder) {
        Some(p) => err(format!(
            "{} is already the project \"{}\"",
            p.folder, p.name
        )),
        None => Ok(()),
    }
}
