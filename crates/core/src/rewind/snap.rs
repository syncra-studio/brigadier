//! The working folder at each turn's edges, as git trees in a store of the session's own
//! (`sessions/<id>/rewind.git`) [D35]. Never the project's repository: its history, index and
//! hooks are untouched. Files the project ignores stay out, git's own data too (proposed).

use super::modes::plain;
use super::names::rule;
use crate::adapters::setup;
use crate::worktrees::inner;
use crate::{Spec, write_atomic};
use brigadier_frames::log::now_ms;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, OpenOptions};
use std::io;
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;
use std::sync::atomic::AtomicBool;

pub(super) const STORE: &str = "rewind.git";
/// An untracked file past this size isn't kept, and is named wherever it matters (proposed).
const MAX_FILE: u64 = 2 << 20;
const GIT_SECS: u64 = 60;
/// From this many new or changed paths a capture writes one pack, not a file per object: 30k
/// loose objects took 11 of a capture's 12 s on a Mac, and Windows scans each new file (proposed).
const MANY: usize = 200;
/// Paths per git call, well under the system's limit on arguments.
pub(super) const CHUNK: usize = 200;

/// Inherited git environment variables stripped from every store subprocess so an outer git hook
/// or environment never redirects operations out of `rewind.git`.
pub(super) const STRIP_GIT_ENV: [&str; 7] = [
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_NAMESPACE",
    "GIT_PREFIX",
    "GIT_CEILING_DIRECTORIES",
    "GIT_DISCOVERY_ACROSS_FILESYSTEM",
];

/// The folder at one moment. `out` holds what the tree can't: each big untracked file's size and
/// time, each nested repository's commit, none yet as "", by path. `at`: when its capture started (ms), so a
/// turn spans its two captures [D1078, D1089]; none on one taken before that.
#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Shot {
    pub tree: String,
    pub head: Option<String>,
    pub out: BTreeMap<String, String>,
    /// The permissions the tree can't keep, a blob in the store [D26]; empty where none stands out.
    /// None on one taken before they were kept.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<u64>,
}

impl Shot {
    /// A capture's `tree` and permissions alone, as an operation's record keeps its target.
    pub(super) fn at(tree: &str, modes: &Option<String>) -> Shot {
        Shot {
            tree: tree.into(),
            modes: modes.clone(),
            ..Shot::default()
        }
    }
}

/// One turn's two edges. A missing end means no restore across it.
#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Record {
    pub before: Shot,
    pub end: Option<Shot>,
    /// The files it made are in the thread already (`made`).
    #[serde(default)]
    pub made: bool,
}

pub struct Store {
    pub(super) dir: PathBuf,
    pub(super) git: PathBuf,
    cwd: PathBuf,
    extra_exclude: Option<PathBuf>,
    pub(super) folds_cache: OnceLock<bool>,
    /// No git: its captures only list what `made` shows, so no rewind may read them.
    pub(super) lists: bool,
}

pub(super) fn done(command: Command, what: &str) -> io::Result<Vec<u8>> {
    fed(command, what, None)
}

/// `done` with `input` on its stdin.
pub(super) fn fed(mut command: Command, what: &str, input: Option<&str>) -> io::Result<Vec<u8>> {
    let never = AtomicBool::new(false);
    let out = setup::run_fed(&mut command, GIT_SECS, &never, input).map_err(io::Error::other)?;
    if out.status.success() {
        return Ok(out.stdout);
    }
    let why = String::from_utf8_lossy(&out.stderr);
    Err(io::Error::other(format!("git {what}: {}", why.trim())))
}

// shortcut: a path that isn't UTF-8 fails the snapshot, so that range offers keep only; carry bytes if anyone hits it.
pub(super) fn split(bytes: Vec<u8>) -> io::Result<Vec<String>> {
    let text = String::from_utf8(bytes).map_err(io::Error::other)?;
    Ok(text
        .split('\0')
        .filter(|p| !p.is_empty())
        .map(String::from)
        .collect())
}

impl Store {
    fn new(dir: PathBuf, cwd: PathBuf) -> Store {
        let git = dir.join(STORE);
        Store {
            dir,
            git,
            cwd,
            extra_exclude: None,
            folds_cache: OnceLock::new(),
            lists: false,
        }
    }

    /// None for a session with no project or in its own scratch folder, or a folder that holds the
    /// session's own data.
    pub fn of(spec: &Spec) -> Option<Store> {
        spec.project
            .as_ref()
            .filter(|_| !crate::share::apart(spec))?;
        let cwd = brigadier_frames::canonical(&spec.cwd).ok()?;
        let dir = brigadier_frames::canonical(&spec.dir).ok()?;
        (!dir.starts_with(&cwd)).then(|| Store::new(dir, cwd))
    }

    /// A folder chat's claimed repo: its own store in the claim's record folder, over its copy [D3105].
    pub fn claim(rec: &Path) -> Option<Store> {
        let cwd = brigadier_frames::canonical(crate::worktrees::folder(rec)?).ok()?;
        let dir = brigadier_frames::canonical(rec).ok()?;
        Some(Store::new(dir, cwd))
    }

    /// A chat in its own scratch folder: its listings, in `sessions/<id>/made`, for `made` alone.
    pub(super) fn scratch(spec: &Spec) -> Option<Store> {
        (Path::new(&spec.cwd) == spec.dir.join("scratch")).then_some(())?;
        let cwd = brigadier_frames::canonical(&spec.cwd).ok()?;
        let mut store = Store::new(brigadier_frames::canonical(&spec.dir).ok()?, cwd);
        (store.git, store.lists) = (store.dir.join("made"), true);
        Some(store)
    }

    /// The same store over another folder, a fork's new worktree, to write a snapshot there [D1068].
    pub fn over(&self, cwd: &Path) -> io::Result<Store> {
        Ok(Store::new(
            self.dir.clone(),
            brigadier_frames::canonical(cwd)?,
        ))
    }

    /// Whether the project's repository still holds `commit`.
    pub fn has(&self, commit: &str) -> bool {
        let rev = format!("{commit}^{{commit}}");
        self.source(&["cat-file", "-e", &rev]).is_ok()
    }

    pub(super) fn lock(&self) -> io::Result<File> {
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(self.dir.join("rewind.lock"))?;
        file.lock()?;
        Ok(file)
    }

    /// Shared lock on `rewind.lock` so concurrent readers (`read`, `diff`, `modes`, `holds_many`)
    /// can run in parallel while blocking background `tidy()` (`repack -d`) from unlinking packs.
    pub(super) fn lock_shared(&self) -> io::Result<File> {
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(self.dir.join("rewind.lock"))?;
        file.lock_shared()?;
        Ok(file)
    }

    /// Git on the project's own repository, read only (sanitized env, no hooks/fsmonitor).
    pub(super) fn source(&self, args: &[&str]) -> io::Result<Vec<u8>> {
        let mut command = crate::worktrees::command(&self.cwd);
        command.args(args);
        done(command, args[0])
    }

    /// Git on the store, over the working folder. Literal paths, and bytes as they are on disk.
    pub(super) fn store(&self, index: &Path, args: &[&str]) -> Command {
        let mut command = brigadier_frames::spawn::git();
        for key in STRIP_GIT_ENV {
            command.env_remove(key);
        }
        let cfg = [
            "-c",
            "core.autocrlf=false",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.fsmonitor=false",
        ];
        command
            .args(cfg)
            // The working folder's disk may handle case differently from the store's.
            .args(["-c", &format!("core.ignorecase={}", self.folds())]);
        if let Some(exclude) = &self.extra_exclude {
            command.args(["-c", &format!("core.excludesFile={}", exclude.display())]);
        }
        command
            .args(args)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_DIR", &self.git)
            .env("GIT_WORK_TREE", &self.cwd)
            .env("GIT_INDEX_FILE", index)
            .env("GIT_LITERAL_PATHSPECS", "1")
            .current_dir(&self.cwd);
        command
    }

    /// Git on the store, to compare two captures it holds: Review's Last turn [D1000, D1192]. It
    /// writes nothing and takes a shared `rewind.lock` so `tidy()` never unlinks packs under it.
    pub fn read(&self, args: &[&str]) -> io::Result<Vec<u8>> {
        let _shared = self.lock_shared()?;
        self.read_unlocked(args)
    }

    /// `read` when the caller already holds `lock` or `lock_shared`.
    pub(super) fn read_unlocked(&self, args: &[&str]) -> io::Result<Vec<u8>> {
        self.run(&self.git.join("index"), args)
    }

    /// The folder the captures are of.
    pub fn cwd(&self) -> &Path {
        &self.cwd
    }

    pub(super) fn run(&self, index: &Path, args: &[&str]) -> io::Result<Vec<u8>> {
        done(self.store(index, args), args[0])
    }

    pub(super) fn each(&self, index: &Path, args: &[&str], paths: &[&String]) -> io::Result<()> {
        for chunk in paths.chunks(CHUNK) {
            let mut command = self.store(index, args);
            command.arg("--").args(chunk);
            done(command, args[0])?;
        }
        Ok(())
    }

    fn init(&self) -> io::Result<()> {
        // Written last, so it's there only once the store is whole.
        if self.git.join("info/attributes").exists() {
            return Ok(());
        }
        let mut command = brigadier_frames::spawn::git();
        for key in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]
            .into_iter()
            .chain(STRIP_GIT_ENV)
        {
            command.env_remove(key);
        }
        command
            .env("GIT_TERMINAL_PROMPT", "0")
            .args(["init", "-q", "--bare", "--template="])
            .arg(&self.git);
        done(command, "init")?;
        self.run(&self.git.join("index"), &["config", "gc.auto", "0"])?;
        fs::create_dir_all(self.git.join("info"))?;
        // The same bytes back, whatever the project's filters and line endings do.
        fs::write(
            self.git.join("info/attributes"),
            "* -text -filter -ident -working-tree-encoding\n",
        )
    }

    /// The folder now. Fails where the folder isn't a git repository: that range offers keep only.
    pub fn capture(&self) -> io::Result<Shot> {
        match self.lists {
            true => Ok(self.listing()),
            false => self.capture_in(false),
        }
    }

    /// Like `capture`, but uses a temporary index and exclude file inside `rewind.git` (cleaned up
    /// on return) so forking into another worktree never mutates the source's `index` or `info/exclude`.
    pub(super) fn capture_ephemeral(&self) -> io::Result<Shot> {
        self.capture_in(true)
    }

    fn capture_in(&self, ephemeral: bool) -> io::Result<Shot> {
        struct TempFiles(Vec<PathBuf>);
        impl Drop for TempFiles {
            fn drop(&mut self) {
                for p in &self.0 {
                    let _ = fs::remove_file(p);
                }
            }
        }
        let at = Some(now_ms());
        let _one = self.lock()?;
        self.init()?;
        let mut temps = TempFiles(vec![]);
        let (index, tmp_exclude) = if ephemeral {
            let uid = crate::adapters::uuid();
            let idx = self.git.join(format!("fork-{uid}.index"));
            let idx_lock = self.git.join(format!("fork-{uid}.index.lock"));
            let exc = self.git.join(format!("fork-{uid}.exclude"));
            temps.0.extend([idx.clone(), idx_lock, exc.clone()]);
            (idx, Some(exc))
        } else {
            let _ = fs::remove_file(self.git.join("index.lock"));
            (self.git.join("index"), None)
        };
        let [untracked, own, tracked, head] = self.probe_source();
        let mut out = BTreeMap::new();
        for path in split(untracked?)? {
            if let Some(repo) = path.strip_suffix('/') {
                if !inner::has_commit(&self.cwd.join(repo)) {
                    out.insert(repo.into(), String::new());
                }
                continue;
            }
            let Ok(m) = fs::symlink_metadata(self.cwd.join(&path)) else {
                continue;
            };
            if m.is_file() && m.len() > MAX_FILE && !path.contains('\n') {
                #[cfg(unix)]
                let stamp = format!("{}:{}.{}", m.len(), m.mtime(), m.mtime_nsec());
                #[cfg(windows)]
                let stamp = crate::os::stamp(&m);
                out.insert(path, stamp);
            }
        }
        let own = split(own?)?;
        let own = own.first().map_or("", |p| p.trim_end());
        let mut exclude = fs::read_to_string(self.cwd.join(own)).unwrap_or_default();
        for path in out.keys() {
            exclude += &format!("\n{}", rule(path));
        }
        let view = if let Some(exc) = tmp_exclude {
            write_atomic(&exc, exclude.as_bytes())?;
            Some(Store {
                dir: self.dir.clone(),
                git: self.git.clone(),
                cwd: self.cwd.clone(),
                extra_exclude: Some(exc),
                folds_cache: OnceLock::new(),
                lists: false,
            })
        } else {
            let exclude_path = self.git.join("info/exclude");
            if fs::read(&exclude_path).ok().as_deref() != Some(exclude.as_bytes()) {
                write_atomic(&exclude_path, exclude.as_bytes())?;
            }
            None
        };
        let s = view.as_ref().unwrap_or(self);
        s.each(
            &index,
            &["update-index", "--force-remove"],
            &out.keys().collect::<Vec<_>>(),
        )?;
        let query = ["ls-files", "-m", "-d", "-o", "--exclude-standard", "-z"];
        let dirty = split(s.run(&index, &query)?)?;
        if !index.exists() || !dirty.is_empty() {
            let add: &[&str] = match dirty.len() >= MANY {
                true => &["-c", "core.bigFileThreshold=1", "add", "-A"],
                false => &["add", "-A"],
            };
            done(s.store(&index, add), "add")?;
        }
        // Only re-add tracked-and-ignored files that still exist on disk; deleted ones would
        // otherwise make `git add -f` fail and break all subsequent snapshots.
        let tracked: Vec<String> = split(tracked?)?
            .into_iter()
            .filter(|p| self.cwd.join(p).symlink_metadata().is_ok())
            .collect();
        s.each(&index, &["add", "-f"], &tracked.iter().collect::<Vec<_>>())?;
        let (entries, tree_bytes, empty_dirs) = s.finalize_capture(&index)?;
        for line in &entries {
            if let (Some(rest), Some((meta, path))) =
                (line.strip_prefix("160000 "), line.split_once('\t'))
            {
                out.insert(path.into(), rest.split(' ').next().unwrap_or(meta).into());
            }
        }
        let modes = Some(match empty_dirs {
            Some(dirs) => s.keep_modes_with(&entries, dirs)?,
            None => s.keep_modes_at(&index, &entries)?,
        });
        let tree = String::from_utf8_lossy(&tree_bytes).trim().to_string();
        let head = head
            .ok()
            .map(|h| String::from_utf8_lossy(&h).trim().to_string());
        Ok(Shot {
            tree,
            head,
            out,
            modes,
            at,
        })
    }

    /// The paths that differ between two moments, as git has them.
    pub fn diff(&self, a: &Shot, b: &Shot) -> io::Result<BTreeSet<String>> {
        let args = ["diff-tree", "-r", "-z", "--name-only", "--no-renames"];
        let args = [&args[..], &[&a.tree, &b.tree]].concat();
        Ok(split(self.read(&args)?)?.into_iter().collect())
    }

    /// Whether the folder is a git repository: snapshots are taken only of one.
    pub fn is_repo(&self) -> bool {
        self.source(&["rev-parse", "--git-dir"]).is_ok()
    }

    /// Puts `paths` back as `to` has them, their permissions too; those it doesn't have are removed,
    /// emptied folders with them. Nothing else in the folder is touched.
    pub fn write_back(&self, to: &Shot, paths: &BTreeSet<String>) -> io::Result<()> {
        let _one = self.lock()?;
        let index = self.git.join("restore.index");
        // Only a write-back cut short leaves these, and the lock says none is running.
        let _ = fs::remove_file(self.git.join("restore.index.lock"));
        let _ = fs::remove_file(&index);
        self.run(&index, &["read-tree", &to.tree])?;
        let entries = split(self.run(&index, &["ls-files", "-s", "-z"])?)?;
        let there: BTreeMap<&str, &str> = (entries.iter())
            .filter_map(|e| e.split_once('\t').map(|(meta, path)| (path, meta)))
            .collect();
        let files: Vec<(&String, Option<u32>)> = (paths.iter())
            .filter_map(|p| Some((p, plain(there.get(p.as_str())?.split(' ').next()?))))
            .collect();
        let back = self.back(to, &index, &files)?;
        let rel = |d: &Path| {
            d.strip_prefix(&self.cwd)
                .unwrap_or(d)
                .to_string_lossy()
                .replace('\\', "/")
        };
        let folds = self.folds();
        let mine = |d: &Path| !back.home(d) && !back.kept(&rel(d), &there, folds);
        for path in paths.iter().filter(|p| !there.contains_key(p.as_str())) {
            let file = self.cwd.join(path);
            if fs::symlink_metadata(&file).is_ok_and(|m| m.is_dir()) {
                // Preserve any user-created empty subdirectories marked kept by `back`.
                prune_unkept_empty(&file, &mine);
            } else {
                crate::os::trash::remove_file_resilient(&file)?;
            }
            let mut up = file.parent();
            // A folder a file goes back in stays, with its permissions, and so does one that was
            // there at `to`, empty [C37].
            while let Some(dir) =
                up.filter(|d| *d != self.cwd && mine(d) && fs::remove_dir(d).is_ok())
            {
                up = dir.parent();
            }
        }
        // Clear any empty directory trees where a restored file will be written (`foreign()` already
        // ensured no files live inside them).
        for (path, _) in &files {
            let at = self.cwd.join(path);
            if fs::symlink_metadata(&at).is_ok_and(|m| m.is_dir()) {
                crate::os::remove_tree(&at)?;
            }
        }
        self.check_out(&index, &files, &back)?;
        if files.len() < paths.len() {
            (files.iter()).try_for_each(|(path, _)| self.spell(path, paths))?;
        }
        fs::remove_file(index)
    }
}

/// Recursively removes empty subdirectories under `dir` only when `mine(d)` allows it, preserving
/// user-created empty directories that `back.kept` wants left on disk.
fn prune_unkept_empty(dir: &Path, mine: &dyn Fn(&Path) -> bool) {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let p = entry.path();
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            prune_unkept_empty(&p, mine);
        }
    }
    if mine(dir) {
        let _ = fs::remove_dir(dir);
    }
}
