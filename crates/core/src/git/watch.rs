//! One checkout's watch, taken from the old app's workspace watch [D48, D71]. It reads the status at
//! its start, then again after the checkout's files, its index, its HEAD, its config, its branch or
//! that branch's upstream change, on a poke (window focus, a turn's start or end), and every so often in
//! case macOS dropped an event. A burst of changes is read once. What happens only in an ignored
//! folder (a build's output) or in git's own objects doesn't count. A session's base moving (main
//! committed to in the project's own folder) or its upstream moving (a fetch) is read too: their
//! commits are part of the read, so the card's step and "N behind" are read again at once.

use super::{Checkout, Status, read, status};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher as _};
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

/// How long a change's own events gather (a save writes, then renames) before it's read.
const GATHER: Duration = Duration::from_millis(25);
/// The least time between two reads while a burst goes on: what comes meanwhile is read once, at
/// its end. Also the longest the thread waits before it looks at `stop`.
const SETTLE: Duration = Duration::from_millis(250);
/// Read again with no event: macOS drops events on a busy machine and in a new watch's first
/// seconds, and a change it drops is never told.
const FIRST: Duration = Duration::from_secs(5);
const EVERY: Duration = Duration::from_secs(60);
/// How often a checkout that can't be watched is read anyway.
const POLL: Duration = Duration::from_secs(10);

enum Msg {
    Fs(notify::Result<notify::Event>),
    Poke,
    Base(String),
    Stop,
}

/// A watched checkout. Dropping it stops the watch and waits for its thread, at most about one
/// `SETTLE`: every wait inside, git's included, looks at `stop`.
pub struct Watch {
    tx: Sender<Msg>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Watch {
    /// Starts watching, `base` too (the branch a session lands into, see `super::base_of`).
    /// `send` gets the first read, then each one that differs from the last, or a read error.
    /// Errors retry on a backoff; returning false ends the watch.
    pub fn start(
        checkout: Checkout,
        base: Option<String>,
        mut send: impl FnMut(io::Result<Status>) -> bool + Send + 'static,
    ) -> Self {
        let (tx, rx) = mpsc::channel();
        let stop = Arc::new(AtomicBool::new(false));
        let (events, stopped) = (tx.clone(), stop.clone());
        let thread = thread::spawn(move || {
            let mut backoff = Duration::from_secs(1);
            while !stopped.load(Ordering::SeqCst) {
                let began = Instant::now();
                let base = base.clone();
                if !run(
                    checkout.clone(),
                    base,
                    events.clone(),
                    &rx,
                    &stopped,
                    &mut send,
                ) || !checkout.root.exists()
                {
                    break;
                }
                if began.elapsed() > Duration::from_secs(30) {
                    backoff = Duration::from_secs(1);
                }
                let until = Instant::now() + backoff;
                while !stopped.load(Ordering::SeqCst) && Instant::now() < until {
                    match rx.recv_timeout(until.saturating_duration_since(Instant::now())) {
                        Ok(Msg::Poke) => break,
                        Ok(Msg::Stop) | Err(RecvTimeoutError::Disconnected) => return,
                        _ => {}
                    }
                }
                backoff = (backoff * 2).min(Duration::from_secs(30));
            }
        });
        Self {
            tx,
            stop,
            thread: Some(thread),
        }
    }

    /// Reads the checkout again now.
    pub fn poke(&self) {
        let _ = self.tx.send(Msg::Poke);
    }

    /// Upgrades the watched base branch when a later subscriber provides one.
    pub fn set_base(&self, base: String) {
        let _ = self.tx.send(Msg::Base(base));
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = self.tx.send(Msg::Stop);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn run(
    mut checkout: Checkout,
    base: Option<String>,
    events: Sender<Msg>,
    rx: &Receiver<Msg>,
    stop: &AtomicBool,
    mut send: impl FnMut(io::Result<Status>) -> bool,
) -> bool {
    // Restore can give the same path a new registration; never keep the removed git folder.
    let reopened = read(&checkout.root, &["rev-parse", "--absolute-git-dir"], stop)
        .and_then(|out| brigadier_frames::canonical(String::from_utf8_lossy(&out).trim()));
    match reopened {
        Ok(dir) => checkout.git_dir = dir,
        Err(e) => return !stop.load(Ordering::SeqCst) && send(Err(e)),
    }
    let mut watcher = notify::recommended_watcher(move |e| {
        let _ = events.send(Msg::Fs(e));
    })
    .and_then(|mut w| watch_root(&mut w, &checkout.root).map(|()| w))
    .inspect_err(|e| eprintln!("brigadier: watching {}: {e}", checkout.root.display()))
    .ok();
    let mut filter = Filter {
        root: checkout.root.clone(),
        base,
        ..Filter::default()
    };
    let mut last: Option<Status> = None;
    let mut base_at = (serde_json::Value::Null, serde_json::Value::Null);
    let mut due = Instant::now() + if watcher.is_some() { FIRST } else { POLL };
    let (mut pending, mut refs_dirty, mut read_at) = (true, true, Instant::now() - SETTLE);
    while !stop.load(Ordering::SeqCst) {
        if pending && read_at.elapsed() >= SETTLE {
            pending = false;
            read_at = Instant::now();
            let read = status(&checkout, stop).and_then(|mut s| {
                // Only re-query baseAt/baseUpstreamAt when refs/git changed or on timer/poke, not on pure file edits.
                if let Some(b) = filter.base.as_deref() {
                    if refs_dirty {
                        let rev = |name: &str| -> serde_json::Value {
                            read(
                                &checkout.root,
                                &["rev-parse", "-q", "--verify", &format!("{name}^{{commit}}")],
                                stop,
                            )
                            .ok()
                            .map(|at| String::from_utf8_lossy(&at).trim().to_string())
                            .into()
                        };
                        base_at = (rev(b), rev(&format!("{b}@{{upstream}}")));
                        refs_dirty = false;
                    }
                    s.head["baseAt"] = base_at.0.clone();
                    s.head["baseUpstreamAt"] = base_at.1.clone();
                } else {
                    refs_dirty = false;
                }
                let moved = filter.update(&checkout, &s, stop, watcher.as_mut())?;
                // A new watch restarts the stream, which can drop events on their way: read again.
                if moved {
                    pending = true;
                    refs_dirty = true;
                }
                Ok(s)
            });
            match read {
                Ok(s) if last.as_ref() == Some(&s) => {}
                Ok(s) => {
                    last = Some(s.clone());
                    if !send(Ok(s)) {
                        return false;
                    }
                }
                Err(e) => {
                    return !stop.load(Ordering::SeqCst) && send(Err(e));
                }
            }
            continue;
        }
        let wait = match pending {
            true => SETTLE.saturating_sub(read_at.elapsed()),
            false => due.saturating_duration_since(Instant::now()),
        };
        let first = match rx.recv_timeout(wait) {
            Ok(Msg::Stop) => return false,
            Ok(msg) => msg,
            Err(RecvTimeoutError::Timeout) => {
                if Instant::now() >= due {
                    due = Instant::now() + if watcher.is_some() { EVERY } else { POLL };
                    pending = true;
                    refs_dirty = true;
                }
                continue;
            }
            Err(RecvTimeoutError::Disconnected) => return false,
        };
        // A change is read after its own few events.
        let mut batch = vec![first];
        let until = Instant::now() + GATHER;
        while let Some(left) = until.checked_duration_since(Instant::now()) {
            match rx.recv_timeout(left) {
                Ok(Msg::Stop) => return false,
                Ok(msg) => batch.push(msg),
                Err(_) => break,
            }
        }
        for msg in batch {
            match msg {
                Msg::Stop => return false,
                Msg::Poke => (pending, refs_dirty) = (true, true),
                Msg::Base(b) if filter.base.as_deref() != Some(b.as_str()) => {
                    filter.base = Some(b);
                    filter.found_for = None;
                    (pending, refs_dirty) = (true, true);
                }
                Msg::Base(_) => {}
                Msg::Fs(Err(e)) => {
                    // A backend that fails after starting falls back to the poll.
                    eprintln!("brigadier: watching {}: {e}", checkout.root.display());
                    watcher = None;
                    due = Instant::now() + POLL;
                    (pending, refs_dirty) = (true, true);
                }
                Msg::Fs(Ok(event)) => {
                    if matches!(event.kind, EventKind::Create(_))
                        && event.paths.iter().any(|p| p.is_dir())
                    {
                        filter.ignored_at = None;
                        #[cfg(target_os = "linux")]
                        if let Some(w) = watcher.as_mut() {
                            for p in event
                                .paths
                                .iter()
                                .filter(|p| p.is_dir() && filter.counts_path(p))
                            {
                                let _ = watch_root(w, p);
                            }
                        }
                    }
                    refs_dirty |=
                        event.need_rescan() || event.paths.iter().any(|p| filter.is_git_event(p));
                    pending |= filter.counts(&event);
                }
            }
        }
    }
    false
}

/// Which reported paths change what the summary shows.
#[derive(Default)]
struct Filter {
    root: PathBuf,
    /// The base whose ref is watched too.
    base: Option<String>,
    /// The git files outside the checkout's own files that its status reads: index, HEAD,
    /// packed-refs, its branch's ref and its upstream's, as the old app's `Repo::status_files`.
    refs: Vec<PathBuf>,
    /// The branch and upstream `refs` was found for.
    found_for: Option<(String, String)>,
    /// The folders above `refs` being watched, with their recursive mode.
    watched: Vec<(PathBuf, RecursiveMode)>,
    /// Ignored folders and files, from the checkout's top.
    ignored: Vec<PathBuf>,
    /// When `ignored` was last refreshed: avoids spawning `git ls-files --ignored` every 250 ms.
    ignored_at: Option<Instant>,
}

impl Filter {
    fn is_git_event(&self, path: &Path) -> bool {
        self.refs.iter().any(|f| crate::os::same_path(f, path))
            || !crate::os::path_starts_with(path, &self.root)
            || path
                .components()
                .any(|c| c == Component::Normal(".git".as_ref()))
    }

    fn counts(&self, event: &notify::Event) -> bool {
        if matches!(event.kind, EventKind::Access(_)) {
            return false;
        }
        // Missed events: read again to be safe.
        event.need_rescan() || event.paths.iter().any(|path| self.counts_path(path))
    }

    fn counts_path(&self, path: &Path) -> bool {
        if self
            .refs
            .iter()
            .any(|file| crate::os::same_path(file, path))
        {
            return true;
        }
        let relative = match path.strip_prefix(&self.root) {
            Ok(r) => r.to_path_buf(),
            Err(_) if crate::os::path_starts_with(path, &self.root) => {
                // Case-insensitive match on macOS APFS / Windows NTFS where event path casing differs.
                let root_n = self.root.components().count();
                path.components().skip(root_n).collect()
            }
            Err(_) => return false,
        };
        !relative
            .components()
            .any(|part| part == Component::Normal(".git".as_ref()))
            && !self
                .ignored
                .iter()
                .any(|folder| crate::os::path_starts_with(&relative, folder))
    }

    /// Lists the ignored folders again (a build's new output stops counting), and when the branch
    /// or its upstream moved, finds their refs and watches the folders they're in. Says whether it
    /// added a watch.
    fn update(
        &mut self,
        checkout: &Checkout,
        status: &Status,
        stop: &AtomicBool,
        watcher: Option<&mut RecommendedWatcher>,
    ) -> io::Result<bool> {
        let text = |key: &str| status.head[key].as_str().unwrap_or("").to_string();
        let now = Some((text("branch"), text("upstream")));
        let branch_moved = now != self.found_for;
        let stale = self
            .ignored_at
            .is_none_or(|t| t.elapsed() >= Duration::from_secs(15));
        if branch_moved || stale {
            let args = [
                "ls-files",
                "--others",
                "--ignored",
                "--exclude-standard",
                "--directory",
                "-z",
            ];
            let listed = read(&checkout.root, &args, stop)?;
            self.ignored = (listed.split(|b| *b == 0))
                .filter(|entry| !entry.is_empty())
                .map(|entry| entry.strip_suffix(b"/").unwrap_or(entry))
                .map(|path| PathBuf::from(String::from_utf8_lossy(path).into_owned()))
                .collect();
            self.ignored_at = Some(Instant::now());
        }
        if !branch_moved {
            return Ok(false);
        }
        // `config` too: a first push (`-u`) sets the branch's upstream there, and its PRs are read then [D200].
        let mut names: Vec<String> = [
            "index",
            "HEAD",
            "packed-refs",
            "config",
            "FETCH_HEAD",
            "MERGE_HEAD",
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
            "rebase-merge",
            "rebase-apply",
        ]
        .into_iter()
        .map(String::from)
        .collect();
        if let Some((branch, _)) = now.as_ref().filter(|(b, _)| !b.is_empty()) {
            names.push(format!("refs/heads/{branch}"));
        }
        let mut push_ref = |spec: &str| {
            let full = read(
                &checkout.root,
                &["rev-parse", "--symbolic-full-name", spec],
                stop,
            );
            if let Ok(full) = full.map(|f| String::from_utf8_lossy(&f).trim().to_string())
                && full.starts_with("refs/")
            {
                names.push(full);
            }
        };
        if now.as_ref().is_some_and(|(b, _)| !b.is_empty()) {
            // HEAD's branch's upstream: `refs/heads/<b>@{upstream}` isn't a name git takes.
            push_ref("@{upstream}");
        }
        for base in (self.base.iter()).flat_map(|b| [b.clone(), format!("{b}@{{upstream}}")]) {
            push_ref(&base);
        }
        let mut args = vec!["rev-parse", "--path-format=absolute"];
        names
            .iter()
            .for_each(|name| args.extend(["--git-path", name]));
        let paths = read(&checkout.root, &args, stop)?;
        self.refs = (String::from_utf8_lossy(&paths).lines())
            .map(|path| resolved(Path::new(path)))
            .collect();
        self.found_for = now;
        let Some(watcher) = watcher else {
            return Ok(false);
        };
        let mut desired = vec![];
        for dir in self.refs.iter().filter_map(|file| file.parent()) {
            // A branch's folder that isn't there yet (its ref only packed) is heard from the
            // nearest folder above it that is.
            let Some(existing) = dir.ancestors().find(|d| d.is_dir()) else {
                continue;
            };
            // macOS/Windows watch `root` recursively (covering `.git`), while Linux skips `.git`
            // in `watch_linux_tree` so `.git` metadata dirs must still be watched explicitly.
            #[cfg(not(target_os = "linux"))]
            if crate::os::path_starts_with(existing, &self.root) {
                continue;
            }
            let mode = match existing == dir {
                true => RecursiveMode::NonRecursive,
                false => RecursiveMode::Recursive,
            };
            if let Some((_, prev)) = desired
                .iter_mut()
                .find(|(d, _): &&mut (PathBuf, _)| crate::os::same_path(d, existing))
            {
                if mode == RecursiveMode::Recursive {
                    *prev = RecursiveMode::Recursive;
                }
            } else {
                desired.push((existing.to_path_buf(), mode));
            }
        }
        // Unwatch ref dirs that are no longer needed or need a mode upgrade (NonRecursive -> Recursive).
        self.watched.retain(|(old, old_mode)| {
            let keep = desired
                .iter()
                .any(|(d, m)| crate::os::same_path(d, old) && m == old_mode);
            if !keep {
                let _ = watcher.unwatch(old);
            }
            keep
        });
        let mut added = false;
        for (existing, mode) in desired {
            if self
                .watched
                .iter()
                .any(|(w, m)| crate::os::same_path(w, &existing) && *m == mode)
            {
                continue;
            }
            match watcher.watch(&existing, mode) {
                Ok(()) => {
                    self.watched.push((existing, mode));
                    added = true;
                }
                Err(e) => eprintln!("brigadier: watching {}: {e}", existing.display()),
            }
        }
        Ok(added)
    }
}

pub(crate) use super::watch_fs::resolved;
use super::watch_fs::watch_root;
