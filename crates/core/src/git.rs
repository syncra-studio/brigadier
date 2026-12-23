//! A checkout's git state for the right panel [D30, D71]: which checkout a session or project
//! works in, its status, a lock per checkout, and paths kept inside it. Git itself does the work,
//! as the old app's `crates/git` did.

use crate::adapters::setup;
use crate::{check_id, load, projects, session_dir, worktrees};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs::{self, File, TryLockError};
use std::io;
#[cfg(unix)]
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

pub mod branch;
pub mod diff;
pub mod files;
pub mod last;
mod listed;
pub mod needs;
pub mod push;
pub mod recover;
pub mod risk;
pub mod sync;
pub mod truth;
pub mod watch;
mod watch_fs;

/// Proposed: a read gives up after this, so a hung git never holds its watch.
const READ_SECS: u64 = 30;
/// How often a wait for the lock looks again, and at `stop`.
const STEP: Duration = Duration::from_millis(20);

fn err<T>(message: impl Into<String>) -> io::Result<T> {
    Err(io::Error::other(message.into()))
}

pub enum Target<'a> {
    Session(&'a str),
    Project(&'a str),
    /// A folder chat's claimed repository, `<session>@<repo>` to a client [D494].
    Repo(&'a str, &'a str),
}

impl<'a> Target<'a> {
    /// A session's target as a client names it: `<session>@<repo>` is one of its claims.
    pub fn session(id: &'a str) -> Self {
        match id.split_once('@') {
            Some((id, repo)) => Target::Repo(id, repo),
            None => Target::Session(id),
        }
    }
}

/// One checkout: its top folder and its own git folder, both canonical.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Checkout {
    pub root: PathBuf,
    pub git_dir: PathBuf,
    /// A session's own worktree under `sessions/<id>/`, not a folder of the user's [D1021].
    pub worktree: bool,
}

/// The branch a session's checkout lands into, from its record (an "Existing worktree"
/// session's from its folder's holder's); none for a project's folder.
// shortcut: a watch keeps the base it started with; Change what it lands into reads the step again itself.
pub fn base_of(data: &Path, target: &Target) -> Option<String> {
    if let Target::Repo(id, repo) = target {
        return worktrees::base(&crate::folder::record_of(data, id, repo).ok()?);
    }
    let Target::Session(id) = target else {
        return None;
    };
    let holder = crate::share::holder(data, &load(data, id).ok()?)?;
    worktrees::base(&holder.dir)
}

/// The checkout a session or project works in, chosen here and never taken from a client: a
/// session's own worktree, else its folder (Local checkout), or a project's folder [D160, D1039].
/// An archived session's worktree is gone until restore, so it's not found [D180].
pub fn checkout(data: &Path, target: &Target) -> io::Result<Checkout> {
    at(data, &folder(data, target)?)
}

/// A session's folder with no git in it or above it, as a checkout whose files the viewer reads
/// inside it: a chat with no project may work in one [D388]. Nothing of git works on it.
fn plain(data: &Path, target: &Target) -> io::Result<Checkout> {
    if !matches!(target, Target::Session(_)) {
        return err("Only a chat's folder opens without git.");
    }
    plain_in(&folder(data, target)?)
}

/// The checkout whose files a session's links and file tabs open: a no-project worker's is the
/// folder its edits go to (`writes`, C70), not its own; a plain folder as `plain` [D388].
pub fn files_of(data: &Path, target: &Target) -> io::Result<Checkout> {
    let writes = match target {
        Target::Session(id) => {
            check_id(id)?;
            load(data, id)?.opts.get("writes").map(PathBuf::from)
        }
        _ => None,
    };
    match writes {
        Some(dir) => at(data, &dir).or_else(|e| plain_in(&dir).map_err(|_| e)),
        None => checkout(data, target).or_else(|e| plain(data, target).map_err(|_| e)),
    }
}

fn plain_in(folder: &Path) -> io::Result<Checkout> {
    let root = brigadier_frames::canonical(folder)?;
    if root.ancestors().any(|a| a.join(".git").exists()) {
        return err(format!("{} isn't a git checkout", root.display()));
    }
    let git_dir = root.join(".git");
    Ok(Checkout {
        root,
        git_dir,
        worktree: false,
    })
}

/// The checkout in `folder`, as `checkout` finds it.
pub fn at(data: &Path, folder: &Path) -> io::Result<Checkout> {
    if !folder.is_dir() {
        // Its kind is what callers read; the words are what a person sees, not "entity not found".
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "This checkout's folder isn't there.",
        ));
    }
    let never = AtomicBool::new(false);
    let out = read(
        folder,
        &["rev-parse", "--show-toplevel", "--absolute-git-dir"],
        &never,
    )?;
    let text = String::from_utf8(out).map_err(io::Error::other)?;
    match text.lines().collect::<Vec<_>>()[..] {
        [root, git_dir] => {
            let root = brigadier_frames::canonical(root)?;
            let sessions = brigadier_frames::canonical(data.join("sessions")).ok();
            Ok(Checkout {
                // A session's own, or a folder chat's claimed copy in it [D494].
                worktree: sessions.is_some_and(|s| root.starts_with(s)),
                root,
                git_dir: brigadier_frames::canonical(git_dir)?,
            })
        }
        _ => err(format!("{} isn't a git checkout", folder.display())),
    }
}

/// The folder `checkout` looks in, found without running git.
pub fn folder(data: &Path, target: &Target) -> io::Result<PathBuf> {
    Ok(match target {
        Target::Session(id) => {
            check_id(id)?;
            if worktrees::made(&session_dir(data, id)) {
                // Its own, or one handed on with its record [D1080].
                worktrees::folder(&session_dir(data, id)).unwrap_or(worktrees::path(data, id))
            } else {
                let spec = load(data, id)?;
                if crate::folder::chat(&spec) {
                    return err("This chat works in several repos: its card shows each one.");
                }
                PathBuf::from(spec.cwd)
            }
        }
        // `<project>@<repo>`: a repo in a folder project, as its chat's card moves its branch [D341].
        Target::Project(id) => match id.split_once('@') {
            Some((id, repo)) => crate::folder::repo_in(data, id, repo)?,
            None => PathBuf::from(projects::get(data, id)?.folder),
        },
        Target::Repo(id, repo) => worktrees::folder(&crate::folder::record_of(data, id, repo)?)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "This repo's copy is gone."))?,
    })
}

/// A read-only git in `dir`, ended early by `stop`: it takes no optional lock (so never the index
/// lock from under the agent's own git), and paths are read literally, never as patterns.
pub(crate) fn read(dir: &Path, args: &[&str], stop: &AtomicBool) -> io::Result<Vec<u8>> {
    let mut command = worktrees::command(dir);
    command
        .env("GIT_LITERAL_PATHSPECS", "1")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args(args);
    let out = setup::run_until(&mut command, READ_SECS, stop).map_err(io::Error::other)?;
    if !out.status.success() {
        let why = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return err(format!("git {}: {why}", args.join(" ")));
    }
    Ok(out.stdout)
}

/// The checkout's lock [D1060]: an flock on its own git folder, so it makes no file of its own;
/// on Windows, which locks no folder, a file in it git never reads. Reads take it shared and
/// writes exclusive. It waits in steps, so `stop` ends the wait.
pub fn lock(checkout: &Checkout, exclusive: bool, stop: &AtomicBool) -> io::Result<File> {
    let file = folder_lock(&checkout.git_dir)?;
    loop {
        let got = match exclusive {
            true => file.try_lock(),
            false => file.try_lock_shared(),
        };
        match got {
            Ok(()) => return Ok(file),
            Err(TryLockError::WouldBlock) if !stop.load(Ordering::SeqCst) => thread::sleep(STEP),
            Err(TryLockError::WouldBlock) => return err("stopped"),
            Err(TryLockError::Error(e)) => return Err(e),
        }
    }
}

/// The file whose lock is git folder `dir`'s lock, not yet taken: the folder itself, or on Windows,
/// which can't open a folder, its `brigadier.lock`.
pub fn folder_lock(dir: &Path) -> io::Result<File> {
    match cfg!(windows) {
        true => (fs::OpenOptions::new().read(true).write(true).create(true))
            .truncate(false)
            .open(dir.join("brigadier.lock")),
        false => File::open(dir),
    }
}

/// `rel` as a path in the checkout, refused unless it's a plain relative path (no `.`, `..` or
/// `.git` part) that, links followed as far as it exists, stays inside and out of `.git`.
pub fn inside(checkout: &Checkout, rel: &str) -> io::Result<PathBuf> {
    let refused = || err(format!("not a path in the checkout: {rel:?}"));
    if rel.contains(['\0', '\\'])
        || rel
            .split('/')
            .any(|part| matches!(part, "" | "." | ".." | ".git"))
    {
        return refused();
    }
    let full = checkout.root.join(rel);
    // The nearest part that's there, a link included: a dangling link fails to resolve, so it's
    // refused rather than skipped.
    let existing = (full.ancestors())
        .find(|p| fs::symlink_metadata(p).is_ok())
        .unwrap_or(&full);
    let resolved = brigadier_frames::canonical(existing).or_else(|_| refused())?;
    match resolved.strip_prefix(&checkout.root) {
        Ok(under) if !under.components().any(|c| c.as_os_str() == ".git") => Ok(full),
        _ => refused(),
    }
}

/// A checkout's status as the panel shows it: `head` is the branch line and the count, `files`
/// one entry per changed path, which is its id [D30, D65]. Rust sends structure; the UI writes the
/// words and letters.
#[derive(Clone, Default, PartialEq, Debug)]
pub struct Status {
    pub head: Value,
    pub files: BTreeMap<String, Value>,
}

impl Status {
    pub fn json(&self) -> Value {
        json!({"head": self.head, "files": self.files.values().collect::<Vec<_>>()})
    }

    /// What changed from `old`, as one push: the head whole, the files new or changed by path,
    /// and the paths no longer changed. None when nothing did.
    pub fn delta(&self, old: &Status) -> Option<Value> {
        let files: Vec<&Value> = (self.files.iter())
            .filter(|(path, entry)| old.files.get(*path) != Some(entry))
            .map(|(_, entry)| entry)
            .collect();
        let gone: Vec<&String> = (old.files.keys())
            .filter(|path| !self.files.contains_key(*path))
            .collect();
        (self.head != old.head || !files.is_empty() || !gone.is_empty())
            .then(|| json!({"head": self.head, "files": files, "gone": gone}))
    }
}

/// The checkout's status from one `git status`, taken under its shared lock so it never reads half
/// of one of our own writes.
// shortcut: a huge untracked list (an unignored node_modules) is read and sent whole; cap it when
// that shows up.
pub fn status(checkout: &Checkout, stop: &AtomicBool) -> io::Result<Status> {
    let _shared = lock(checkout, false, stop)?;
    let out = read(
        &checkout.root,
        &[
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--untracked-files=all",
        ],
        stop,
    )?;
    let mut status = parse(&checkout.root, &out)?;
    // Which quick pick the branch item opens, and where Publish would push before any upstream
    // [D1020, D1021].
    let head = &mut status.head;
    head["checkout"] = if checkout.worktree {
        "worktree"
    } else {
        "folder"
    }
    .into();
    head["remote"] = match (head["branch"].as_str(), head["upstream"].as_str()) {
        (Some(branch), None) => push::remote(checkout, branch).ok().into(),
        // shortcut: a remote whose name has a `/` shows cut; only a name, never acted on.
        (_, Some(upstream)) => upstream.split('/').next().into(),
        _ => Value::Null,
    };
    let (merging, rebasing) = truth::op_state(&checkout.git_dir);
    head["merging"] = merging;
    head["rebasing"] = rebasing;
    Ok(status)
}

/// `git status --porcelain=v2 -z --branch`, taken from the old app's `source_changes`: the index
/// code (X) is the staged side, the files code (Y) the other; an unmerged entry is conflicted.
fn parse(root: &Path, bytes: &[u8]) -> io::Result<Status> {
    let bad = |record: &str| io::Error::other(format!("unexpected git status line {record:?}"));
    let (mut head, mut files) = (
        json!({"branch": null, "head": null, "upstream": null,
        "ahead": 0, "behind": 0}),
        BTreeMap::new(),
    );
    let mut records = bytes.split(|&b| b == 0).filter(|r| !r.is_empty());
    while let Some(raw) = records.next() {
        let record = String::from_utf8_lossy(raw);
        if let Some(header) = record.strip_prefix("# ") {
            let (key, value) = header.split_once(' ').unwrap_or((header, ""));
            match key {
                "branch.oid" if value != "(initial)" => head["head"] = value.into(),
                "branch.head" if value != "(detached)" => head["branch"] = value.into(),
                "branch.upstream" => head["upstream"] = value.into(),
                "branch.ab" => {
                    let mut counts = value
                        .split(' ')
                        .map(|c| c.get(1..).and_then(|n| n.parse::<u64>().ok()));
                    head["ahead"] = counts.next().flatten().ok_or_else(|| bad(&record))?.into();
                    head["behind"] = counts.next().flatten().ok_or_else(|| bad(&record))?.into();
                }
                _ => {}
            }
            continue;
        }
        let (path, raw_path, old, staged, changes, index) = match raw[0] {
            b'!' => continue,
            b'?' if raw.len() >= 2 && raw[1] == b' ' => (
                String::from_utf8_lossy(&raw[2..]).into_owned(),
                &raw[2..],
                None,
                None,
                Some("untracked"),
                String::new(),
            ),
            kind @ (b'1' | b'2' | b'u') => {
                let count = match kind {
                    b'1' => 9,
                    b'2' => 10,
                    _ => 11,
                };
                let parts: Vec<&str> = record.splitn(count, ' ').collect();
                if parts.len() != count || parts[1].len() != 2 {
                    return Err(bad(&record));
                }
                let raw_path = raw.splitn(count, |&b| b == b' ').last().unwrap_or(&[]);
                let old = match kind {
                    b'2' => Some(
                        String::from_utf8_lossy(records.next().ok_or_else(|| bad(&record))?)
                            .into_owned(),
                    ),
                    _ => None,
                };
                let side = |code: u8| match code {
                    b'.' => Ok(None),
                    b'M' => Ok(Some("modified")),
                    b'A' => Ok(Some("added")),
                    b'D' => Ok(Some("deleted")),
                    b'R' => Ok(Some("renamed")),
                    b'C' => Ok(Some("copied")),
                    b'T' => Ok(Some("typeChanged")),
                    _ => Err(bad(&record)),
                };
                let codes = parts[1].as_bytes();
                match kind {
                    b'u' => (
                        parts[count - 1].to_string(),
                        raw_path,
                        None,
                        None,
                        Some("conflicted"),
                        String::new(),
                    ),
                    // The staged version's mode and blob: staging more of a file changes them.
                    _ => {
                        let index = format!("{} {}", parts[4], parts[7]);
                        (
                            parts[count - 1].to_string(),
                            raw_path,
                            old,
                            side(codes[0])?,
                            side(codes[1])?,
                            index,
                        )
                    }
                }
            }
            _ => return Err(bad(&record)),
        };
        #[cfg(unix)]
        let full = root.join(std::ffi::OsStr::from_bytes(raw_path));
        #[cfg(not(unix))]
        let full = {
            let _ = raw_path;
            root.join(&path)
        };
        files.insert(
            path.clone(),
            json!({"path": path, "old": old, "staged": staged,
            "changes": changes, "stamp": stamp(&full, &index)}),
        );
    }
    head["count"] = files.len().into();
    Ok(Status { head, files })
}

/// When the file was last written and its size (`-` once gone), then its staged version: an edit
/// to a file already changed, or staging more of it, shows here though its status doesn't, so a
/// viewer or diff knows to read it again [D30]. Opaque to the UI: it's only compared.
fn stamp(path: &Path, index: &str) -> String {
    let file = fs::symlink_metadata(path).map_or("-".into(), |m| crate::os::stamp(&m));
    format!("{file} {index}").trim_end().to_string()
}

/// Proposed: the viewer reads this much of a file, as the old app did.
const FILE_MAX: u64 = 1024 * 1024;
/// A table is read whole up to this much, so its last rows are there too; a reply holds 64 MB at most.
const TABLE_MAX: u64 = 16 * 1024 * 1024;

/// A checkout file as the viewer shows it [D1002], as [`read_shown`] gives it. `whole` reads a table past the usual
/// cut (never for the phone); `known`, the `stamp` of the read the viewer has, gives `{same: true}` while it's that one.
pub fn read_file(
    checkout: &Checkout,
    rel: &str,
    whole: bool,
    known: Option<&str>,
) -> io::Result<Value> {
    shown(&inside(checkout, rel)?, rel, whole, known)
}

/// Any file as the viewer shows it, `rel` its name in errors: a sent attachment too [D2104].
pub fn read_shown(path: &Path, rel: &str) -> io::Result<Value> {
    shown(path, rel, true, None)
}

/// `{size, text, truncated, at, stamp}`: text null for a binary file, `at` its place on this computer, `stamp` new once
/// it's written again; `{gone: true}` once it's not there.
fn shown(path: &Path, rel: &str, whole: bool, known: Option<&str>) -> io::Result<Value> {
    use std::io::Read;
    let meta = match fs::metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(json!({"gone": true})),
        Err(e) => return Err(e),
    };
    let stamp = crate::os::stamp(&meta);
    if known == Some(&stamp) {
        return Ok(json!({"same": true}));
    }
    let ext = (path.extension().and_then(|e| e.to_str())).map(str::to_ascii_lowercase);
    let ext = ext.as_deref();
    // A Mac document can be a folder that Finder shows as one file.
    if meta.is_dir() && matches!(ext, Some("pages" | "key" | "numbers" | "rtfd")) {
        return Ok(
            json!({"size": null, "text": null, "truncated": false, "at": path, "stamp": stamp}),
        );
    }
    if !meta.is_file() {
        return err(format!("{rel} is not a file"));
    }
    let max = if whole && matches!(ext, Some("csv" | "tsv")) {
        TABLE_MAX
    } else {
        FILE_MAX
    };
    let mut bytes = vec![];
    File::open(path)?.take(max).read_to_end(&mut bytes)?;
    let binary = bytes[..bytes.len().min(8000)].contains(&0);
    // A cut can split a character, and a file may not be UTF-8 at all.
    let text = (!binary).then(|| String::from_utf8_lossy(&bytes).into_owned());
    Ok(
        json!({"size": meta.len(), "text": text, "truncated": meta.len() > max, "at": path, "stamp": stamp}),
    )
}
