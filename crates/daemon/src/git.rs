//! The checkouts the app's panel shows, each watched once however many ask [D48, D71].
//!
//! `{"id", "op": "git", "session" | "project"}` answers `{"re", "ok", "n", "git": {"head", "files"}}`,
//! the checkout's status at N, then pushes `{"git": <that id>, "watch": <re>, "n": N+1, "head",
//! "files", "gone"}`: the head whole, the files new or changed by path, the paths no longer changed.
//! A read that fails pushes `{"git", "watch", "error"}` and retries on a backoff. One git watch per
//! connection: a new request ends the last. Every connection on one checkout shares its watcher,
//! which goes with the last of them. `{"id", "op": "git_refresh"}` reads it again now, as on window
//! focus, with a `session` that session's PRs too; a turn's start or end in one does the same for its checkout.

use super::lock;
use brigadier_core::git::{self, Status, Target, watch::Watch};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};

struct Sub {
    conn: u64,
    re: Value,
    /// The session or project it asked for, which its pushes name.
    name: String,
    /// True for a session or folder-chat claim (`<id>@<repo>`), false for a project.
    is_session: bool,
    out: Sender<String>,
    /// Its snapshot waits for the watcher's first read.
    waiting: bool,
}

#[derive(Default)]
struct Seen {
    n: u64,
    last: Option<Status>,
    subs: Vec<Sub>,
    /// Force a recovery update, even when the checkout's status is unchanged.
    failed: bool,
}

struct Watched {
    seen: Arc<Mutex<Seen>>,
    watch: Watch,
    has_base: bool,
}

fn drop_async(watches: Vec<Watched>) {
    if !watches.is_empty() {
        std::thread::spawn(move || drop(watches));
    }
}

/// By the checkout's top folder. Locked before any `Seen`. A watch is only dropped (which waits for
/// its thread, and that thread takes its `Seen`) with neither held.
static WATCHED: Mutex<BTreeMap<PathBuf, Watched>> = Mutex::new(BTreeMap::new());

/// Takes `conn`'s subscription out of every watcher, and the watchers no one is left on, for the
/// caller to drop once it lets go of the map.
fn sweep(all: &mut BTreeMap<PathBuf, Watched>, conn: u64) -> Vec<Watched> {
    let done: Vec<PathBuf> = (all.iter())
        .filter(|(_, w)| {
            let mut seen = lock(&w.seen);
            seen.subs.retain(|s| s.conn != conn);
            seen.subs.is_empty()
        })
        .map(|(root, _)| root.clone())
        .collect();
    done.iter().filter_map(|root| all.remove(root)).collect()
}

/// Sends a watcher's read to everyone on it: the snapshot to those waiting for one, what changed to
/// the rest. An error keeps the subscriptions, so a retry can recover without a UI action.
fn deliver(seen: &Mutex<Seen>, read: io::Result<Status>) -> bool {
    let mut seen = lock(seen);
    let status = match read {
        Ok(status) => status,
        Err(e) => {
            seen.subs.retain_mut(|sub| {
                if sub.waiting {
                    let error = json!({"re": sub.re, "ok": false, "error": e.to_string()});
                    let _ = sub.out.send(error.to_string());
                    // Its initial RPC already received its final error reply; don't push deltas to it.
                    return false;
                }
                let error = json!({"git": sub.name, "watch": sub.re, "error": e.to_string()});
                sub.out.send(error.to_string()).is_ok()
            });
            seen.failed = true;
            return !seen.subs.is_empty();
        }
    };
    let delta = if seen.failed {
        seen.last.as_ref().map(|old| {
            let gone: Vec<_> = old
                .files
                .keys()
                .filter(|path| !status.files.contains_key(*path))
                .collect();
            json!({"head": status.head, "files": status.files.values().collect::<Vec<_>>(), "gone": gone})
        })
    } else {
        seen.last.as_ref().and_then(|old| status.delta(old))
    };
    seen.failed = false;
    // A push (upstream set, fewer commits ahead, or synced HEAD move such as amend+force-push)
    // or another branch: its session PRs are read now [D200].
    if let Some(old) = &seen.last
        && (old.head["branch"] != status.head["branch"]
            || old.head["upstream"] != status.head["upstream"]
            || status.head["ahead"].as_u64() < old.head["ahead"].as_u64()
            || (status.head["upstream"].is_string()
                && old.head["head"].is_string()
                && old.head["head"] != status.head["head"]
                && status.head["ahead"].as_u64() == Some(0)
                && status.head["behind"].as_u64() == Some(0)))
    {
        let names: Vec<&str> = seen
            .subs
            .iter()
            .filter(|sub| sub.is_session)
            .map(|sub| sub.name.as_str())
            .collect();
        if !names.is_empty() {
            super::prs::pushed(&names);
        }
    }
    seen.n += delta.is_some() as u64;
    let (n, snapshot) = (seen.n, status.json());
    seen.subs.retain_mut(|sub| {
        let frame = match (&delta, sub.waiting) {
            (_, true) => json!({"re": sub.re, "ok": true, "n": n, "git": snapshot}),
            (Some(delta), false) => {
                let mut push = delta.clone();
                (push["git"], push["watch"], push["n"]) =
                    (sub.name.clone().into(), sub.re.clone(), n.into());
                push
            }
            (None, false) => return true,
        };
        sub.waiting = false;
        sub.out.send(frame.to_string()).is_ok()
    });
    seen.last = Some(status);
    true
}

/// Starts `conn`'s git watch, unless a newer request from it (`gitting` past `mine`) came first.
/// Resolving the checkout runs git, so this runs off the connection's thread.
pub(super) fn subscribe(
    data: &Path,
    conn: u64,
    req: &Value,
    out: &Sender<String>,
    mine: u64,
    gitting: &AtomicU64,
) {
    let re = req["id"].clone();
    let (target, name) = match (req["session"].as_str(), req["project"].as_str()) {
        (Some(id), _) => (Target::session(id), id),
        (None, Some(id)) => (Target::Project(id), id),
        _ => {
            let error = json!({"re": re, "ok": false, "error": "git needs a session or project"});
            let _ = out.send(error.to_string());
            return;
        }
    };
    let is_session = !matches!(target, Target::Project(_));
    if gitting.load(Ordering::SeqCst) != mine {
        return;
    }
    let checkout = git::checkout(data, &target);
    let base = git::base_of(data, &target);
    let mut all = lock(&WATCHED);
    if gitting.load(Ordering::SeqCst) != mine {
        return;
    }
    let left = sweep(&mut all, conn);
    let checkout = match checkout {
        Ok(checkout) => checkout,
        Err(e) => {
            drop(all);
            drop_async(left);
            // Folder chats have no checkout of their own, yet still list touched PRs [D200].
            if is_session && gitting.load(Ordering::SeqCst) == mine {
                super::prs::shown(&[name]);
            }
            let error = match e.kind() {
                io::ErrorKind::NotFound => "not_found".to_string(),
                _ => e.to_string(),
            };
            let _ = out.send(json!({"re": re, "ok": false, "error": error}).to_string());
            return;
        }
    };
    let mut sub = Some(Sub {
        conn,
        re,
        name: name.into(),
        is_session,
        out: out.clone(),
        waiting: true,
    });
    if let Some(w) = all.get_mut(&checkout.root) {
        if let Some(base) = base.clone()
            && !w.has_base
        {
            w.watch.set_base(base);
            w.has_base = true;
        }
        // Under its lock, so it can't end between the look and the join.
        let mut seen = lock(&w.seen);
        {
            let mut joined = sub.take().unwrap();
            // Joined at its last read: its snapshot goes now, numbered where the others are.
            if let Some(last) = &seen.last
                && !seen.failed
            {
                let snapshot =
                    json!({"re": joined.re, "ok": true, "n": seen.n, "git": last.json()});
                joined.waiting = false;
                let _ = out.send(snapshot.to_string());
            }
            seen.subs.push(joined);
        }
    }
    let mut left = left;
    if let Some(sub) = sub {
        let seen = Arc::new(Mutex::new(Seen {
            subs: vec![sub],
            ..Seen::default()
        }));
        let shared = seen.clone();
        let root = checkout.root.clone();
        let has_base = base.is_some();
        let watch = Watch::start(checkout, base, move |read| deliver(&shared, read));
        left.extend(all.insert(
            root,
            Watched {
                seen,
                watch,
                has_base,
            },
        ));
    }
    drop(all);
    drop_async(left);
    // Its card is opening: the PRs it keeps show now, read again after [D200].
    if is_session && gitting.load(Ordering::SeqCst) == mine {
        super::prs::shown(&[name]);
    }
}

/// The connection closed, or its watch was asked to end. Drops watchers off-thread.
pub(super) fn leave(conn: u64) {
    let left = sweep(&mut lock(&WATCHED), conn);
    drop_async(left);
}

fn take_under(prefix: &Path) -> Vec<Watched> {
    let canon = brigadier_frames::canonical(prefix).unwrap_or_else(|_| prefix.to_path_buf());
    let mut all = lock(&WATCHED);
    let doomed: Vec<PathBuf> = all
        .keys()
        .filter(|root| {
            brigadier_core::os::path_starts_with(root, prefix)
                || brigadier_core::os::path_starts_with(root, &canon)
        })
        .cloned()
        .collect();
    doomed.iter().filter_map(|k| all.remove(k)).collect()
}

/// Immediately tears down any git watcher rooted at or under `prefix` (e.g. a session directory
/// being deleted or archived). Releases Windows `ReadDirectoryChangesW` directory handles BEFORE
/// `set_aside` rename / `remove_tree` so deletion never fails with `ERROR_ACCESS_DENIED`.
pub(super) fn drop_under(prefix: &Path) {
    drop(take_under(prefix));
}

/// Non-blocking teardown for already-gone sessions on the daemon's main tick loop.
pub(super) fn drop_under_async(prefix: &Path) {
    drop_async(take_under(prefix));
}

/// Proposed: auto-fetch's least gap, however often the window takes focus.
const FETCH_GAP: std::time::Duration = std::time::Duration::from_secs(30);
const FETCH_EVERY: std::time::Duration = std::time::Duration::from_secs(5 * 60);
static FOCUS: Mutex<Option<Sender<()>>> = Mutex::new(None);

/// Auto-fetch [D1026]: every published branch's remote on window focus and every 5 minutes, so the
/// counts stay honest without hammering the remote. The watches then read the moved refs.
pub(super) fn auto_fetch(data: PathBuf) {
    let (tx, rx) = std::sync::mpsc::channel();
    *lock(&FOCUS) = Some(tx);
    std::thread::spawn(move || {
        let never = std::sync::atomic::AtomicBool::new(false);
        let mut last: Option<std::time::Instant> = None;
        loop {
            let focused = match rx.recv_timeout(FETCH_EVERY) {
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return,
                Ok(()) if last.is_some_and(|at| at.elapsed() < FETCH_GAP) => continue,
                Ok(()) => true,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => false,
            };
            // Skip periodic background fetches only when truly idle/disconnected (no watched
            // checkout and no subscribed desktop or phone client).
            if !focused && lock(&WATCHED).is_empty() && !super::prs::has_subscribers() {
                continue;
            }
            git::sync::fetch_published(&data, &never);
            while rx.try_recv().is_ok() {}
            last = Some(std::time::Instant::now());
            for w in lock(&WATCHED).values() {
                w.watch.poke();
            }
        }
    });
}

/// Window focus: reads `conn`'s checkout again now, and fetches [D1026].
pub(super) fn refresh(conn: u64) {
    if let Some(focus) = lock(&FOCUS).as_ref() {
        let _ = focus.send(());
    }
    for w in lock(&WATCHED).values() {
        let found = (lock(&w.seen).subs.iter())
            .find(|sub| sub.conn == conn)
            .map(|sub| (sub.name.clone(), sub.is_session));
        if let Some((name, is_session)) = found {
            // Its PRs too [D200] (sessions only, never project IDs).
            if is_session {
                super::prs::shown(&[&name]);
            }
            w.watch.poke();
        }
    }
}

/// A turn began or ended in these sessions: the checkouts they work in are read again, whoever
/// watches them [D48].
pub(super) fn turned(data: &Path, sessions: &[&str]) {
    if sessions.is_empty() || lock(&WATCHED).is_empty() {
        return;
    }
    fn push_folder(data: &Path, target: &Target, folders: &mut Vec<PathBuf>) {
        if let Ok(folder) = git::folder(data, target)
            && let Ok(canon) = brigadier_frames::canonical(folder)
        {
            folders.push(canon);
        }
    }
    let mut folders: Vec<PathBuf> = Vec::new();
    for id in sessions.iter().copied().filter(|id| !id.is_empty()) {
        let target = Target::session(id);
        push_folder(data, &target, &mut folders);
        if matches!(target, Target::Session(_)) {
            for (name, _) in brigadier_core::folder::claims(&brigadier_core::session_dir(data, id))
            {
                push_folder(data, &Target::Repo(id, &name), &mut folders);
            }
        }
    }
    if folders.is_empty() {
        return;
    }
    for (root, w) in lock(&WATCHED).iter() {
        if folders.iter().any(|folder| folder.starts_with(root)) {
            w.watch.poke();
        }
    }
}
