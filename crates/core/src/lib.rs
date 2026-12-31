//! Provider-neutral session model: Session (a folder), Backend (an adapter), Turn and Item.
//! Everything here is shared by both owner designs; only how the owner is reached differs.

pub mod account;
pub mod adapters;
pub mod agent;
pub mod allowed;
pub mod answer;
pub mod archive;
pub mod background;
pub mod board;
pub mod checked;
pub mod draw;
pub mod elicitation;
pub mod feedback;
pub mod fold;
pub mod folder;
pub mod fork;
pub mod git;
pub mod handoff;
pub mod host;
pub mod images;
pub mod keeps;
pub mod kept;
pub mod library;
#[cfg(any(target_os = "macos", windows))]
pub mod lid;
#[cfg(not(any(target_os = "macos", windows)))]
#[cfg_attr(target_os = "linux", path = "lid/linux.rs")]
#[cfg_attr(not(target_os = "linux"), path = "lid/hidden.rs")]
pub mod lid;
pub mod message;
pub mod mods;
pub mod norm;
pub mod offer;
pub mod os;
pub mod overnight;
pub mod picks;
pub mod ports;
pub mod projects;
pub mod rebirth;
pub mod removal;
pub mod repos;
pub mod reset;
pub mod rewind;
pub mod rules;
mod send;
pub mod session;
pub mod share;
pub mod spaces;
mod spec;
pub mod standing;
pub mod summary;
pub mod switch;
pub mod thread;
pub mod title;
pub mod tool_rules;
pub mod trust;
mod version;
pub mod worktree_setup;
pub mod worktrees;
pub mod writer;

use brigadier_frames::log::{self, Reader};
use brigadier_frames::procs;
use fold::Fold;
use norm::Norm;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::{fs, io};

pub(crate) use account::starts_on;
pub use account::{account_home, as_run, data_of, gone, leaving, marked, taken};
pub use brigadier_frames::atomic::write_atomic;
pub use kept::{fold, keep};
pub use send::warm::{CLAIMED, SWEPT, WARM, warm};
pub use send::{
    Call, CallIn, Running, applied, level, reconnect, recover, relevel, send, went, with_back,
};
pub use spec::{Check, Ready, Ruled, Run, Spec};
pub use version::{cli_version, cli_version_in};

static AT_EXIT: std::sync::Mutex<Vec<std::thread::JoinHandle<()>>> = std::sync::Mutex::new(vec![]);

/// A thread whose work mustn't be cut off (an edit holding a CLI's lock, a child to reap): a
/// process about to end waits for it (`finish`); the daemon, which stays, never does.
pub fn wait_at_exit(one: std::thread::JoinHandle<()>) {
    let mut all = AT_EXIT.lock().unwrap_or_else(|e| e.into_inner());
    all.retain(|h| !h.is_finished());
    all.push(one);
}

static ENDING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Whether the process is ending (`finish`): work that could go on for long stops at its next turn.
pub fn ending() -> bool {
    ENDING.load(std::sync::atomic::Ordering::Relaxed)
}

/// Waits for each `wait_at_exit` thread still running.
pub fn finish() {
    ENDING.store(true, std::sync::atomic::Ordering::Relaxed);
    let all = std::mem::take(&mut *AT_EXIT.lock().unwrap_or_else(|e| e.into_inner()));
    for one in all {
        let _ = one.join();
    }
}

pub fn data_dir() -> PathBuf {
    std::env::var_os("BRIGADIER_DATA")
        .map(PathBuf::from)
        .unwrap_or_else(default_data_dir)
}

/// The data folder when BRIGADIER_DATA doesn't name another. Linux's is with data, not config:
/// `$XDG_DATA_HOME/Brigadier`, `~/.local/share/Brigadier` by default (proposed).
#[cfg(not(windows))]
pub fn default_data_dir() -> PathBuf {
    if cfg!(target_os = "linux") {
        return (std::env::var_os("XDG_DATA_HOME").map(PathBuf::from))
            .filter(|d| d.is_absolute())
            .unwrap_or_else(|| brigadier_frames::system::home_path(".local/share"))
            .join("Brigadier");
    }
    brigadier_frames::system::home_path("Library/Application Support/Brigadier")
}

/// `%LOCALAPPDATA%\Brigadier`: sessions hold logs and worktrees, which are data, and a roaming
/// profile would sync gigabytes (port.md "Data folder").
#[cfg(windows)]
pub fn default_data_dir() -> PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| brigadier_frames::system::home_path("AppData/Local"))
        .join("Brigadier")
}

/// A session id names one folder under `sessions/`, so it may hold only plain name characters:
/// no separators, no `..`, nothing absolute.
pub fn check_id(id: &str) -> io::Result<()> {
    let plain = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '_';
    // A leading "-" is a flag mistaken for an id, as `start --help`.
    if id.is_empty() || id.len() > 128 || id.starts_with('-') || !id.chars().all(plain) {
        return Err(io::Error::other(format!("invalid session id {id:?}")));
    }
    Ok(())
}

/// A setup run (an install or sign-in in a terminal [D45]) is a session folder of its own under
/// `setup/`, off the session list, so the host, log and terminal serve it unchanged [D45, D60].
pub const SETUP: &str = "setup-";
/// A terminal, a tab's or a `!` command's, is a folder of its own under `terminals/`, named by its
/// tab's or command's id, which a draft's tab keeps when it becomes a session's [D315]. Whose it
/// is lives with its owner (`cli::terminal`), so a host, log and terminal serve it unchanged.
pub const TERM: &str = "term-";

pub fn session_dir(data: &Path, id: &str) -> PathBuf {
    if let Some(agent) = id.strip_prefix(SETUP) {
        data.join("setup").join(agent)
    } else if let Some(term) = id.strip_prefix(TERM) {
        data.join("terminals").join(term)
    } else {
        data.join("sessions").join(id)
    }
}

/// `sub` in session `id`'s folder, made only while its record is there: a late write for one
/// deleted never brings back a folder with no session in it, listed blank (#928).
pub fn mkdir_in(data: &Path, id: &str, sub: impl AsRef<Path>) -> io::Result<PathBuf> {
    let dir = session_dir(data, id);
    if !dir.join("session.json").exists() {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            format!("no session {id:?}"),
        ));
    }
    let sub = dir.join(sub);
    fs::create_dir_all(&sub)?;
    Ok(sub)
}

pub fn ids(data: &Path) -> Vec<String> {
    let mut ids: Vec<String> = fs::read_dir(data.join("sessions"))
        .into_iter()
        .flatten()
        .flatten()
        // A deleted session's folder kept only for a worktree another uses isn't one [D1080].
        .filter(|e| {
            let p = e.path();
            // Nor is a file: older writer runs left some here.
            p.is_dir() && !p.join(worktrees::RETAINED).exists() || p.join("session.json").exists()
        })
        .filter_map(|e| e.file_name().into_string().ok())
        .collect();
    ids.sort();
    ids
}

/// The ids with a session record: what's listed. A folder with none (one being made, or a removal
/// cut short) isn't a session, though `ids` keeps it for deletes and sweeps (#928); nor is one
/// opened ahead of its first message till Enter takes it (`WARM`).
pub fn sessions(data: &Path) -> Vec<String> {
    let mut ids = ids(data);
    let dir = |id: &String| session_dir(data, id);
    ids.retain(|id| dir(id).join("session.json").exists() && !send::warm::hidden(&dir(id)));
    ids
}

/// How the daemon keeps the Mac awake [D30, D36]: never, while a session works (the default, as in
/// the old app), or always while it runs. Set by `brigadier awake`, kept in the data folder.
pub const AWAKE_MODES: [&str; 3] = ["off", "work", "always"];

pub fn awake_mode(data: &Path) -> &'static str {
    let set = fs::read_to_string(data.join("awake")).unwrap_or_default();
    AWAKE_MODES
        .into_iter()
        .find(|m| *m == set.trim())
        .unwrap_or("work")
}

pub fn create(data: &Path, spec: &Spec) -> io::Result<Spec> {
    check_id(&spec.id)?;
    let dir = session_dir(data, &spec.id);
    // A deleted session's folder still holding a worktree another uses keeps its id [D1080].
    if dir.join(worktrees::RETAINED).exists() {
        return Err(io::Error::other(
            "That id still holds a folder another chat uses.",
        ));
    }
    // Windows: the profile's own ACL keeps the data folder the user's.
    #[cfg(windows)]
    fs::create_dir_all(&dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&dir)?;
        fs::set_permissions(data, fs::Permissions::from_mode(0o700))?;
    }
    let mut spec = spec.clone();
    if spec.start_commit.is_none() && !spec.cwd.is_empty() && Path::new(&spec.cwd).is_dir() {
        spec.start_commit = worktrees::head_commit(Path::new(&spec.cwd));
    }
    write_atomic(
        &dir.join("session.json"),
        serde_json::to_string_pretty(&spec)?.as_bytes(),
    )?;
    load(data, &spec.id)
}

pub fn load(data: &Path, id: &str) -> io::Result<Spec> {
    let dir = session_dir(data, id);
    // Kept NotFound for callers that test the kind; the words name the session [C6].
    let bytes = fs::read(dir.join("session.json")).map_err(|e| match e.kind() {
        io::ErrorKind::NotFound => io::Error::new(e.kind(), format!("no session {id:?}")),
        _ => e,
    })?;
    let mut spec: Spec = serde_json::from_slice(&bytes)?;
    spec.dir = dir;
    spec.cwd = brigadier_frames::plain(&spec.cwd);
    Ok(spec)
}

/// A fold with the reader position it reached.
/// A checkpoint's version: the normaliser's, and the fold's own shape (1: `limit_on`, [C40]; 2: a
/// pick card is no turn's, [C78]; 3: the guard's new work, [D144]; 4: a child gone before printing
/// fails its turn; 5: one open turn, messages waiting [D75]; 7: `heard` [N6]; 8: the first input's retry
/// lineage; 9: the compaction cycle [D31]; 10: each end's edits, a background exit [#923]; 11: test exits [D17]; 12: cost [D74]; 13: `users`; 14: no widgets;
/// 15: a fork never launched resumes nothing).
pub const FOLDED: u32 = norm::VERSION | 15 << 24;

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct Folded {
    pub v: u32,
    pub pos: u64,
    pub seq: u64,
    pub fold: Fold,
    pub norm: Norm,
}

/// Carries a fold on from where `f` stopped, handing each new item to `each`. `pos` moves only at
/// frames where the normaliser is clean, so when it ends unclean the fold holds items past `pos`:
/// keep such a result for status, but resume only from a clean one. A fold from another
/// normaliser version starts over.
pub fn fold_from(dir: &Path, mut f: Folded, mut each: impl FnMut(&Value)) -> io::Result<Folded> {
    if f.v != FOLDED {
        f = Folded {
            v: FOLDED,
            ..Default::default()
        };
    }
    if f.fold.cids.is_empty() {
        starts_on(dir, &mut f.fold);
    }
    let log_len = fs::metadata(dir.join("log")).map(|m| m.len()).unwrap_or(0);
    if log_len > f.pos {
        let mut reader = Reader::open(&dir.join("log"), f.pos, f.seq)?;
        let (mut items, mut replan, mut seq) = (vec![], false, 0);
        let removed = account::removed(dir);
        while let Some(frame) = reader.frame()? {
            seq = frame.seq;
            f.norm.push(&frame, &mut items);
            for item in items.drain(..) {
                each(&item);
                account::drop_removed(&mut f.fold, &removed, &item);
                f.fold.push(&item);
                replan |= item["kind"] == "note"
                    && matches!(item["event"].as_str(), Some("rewound" | "forked"));
            }
            // Any output is a sign of life, even bytes that make no item (heartbeats).
            if matches!(frame.kind, log::OUT | log::ERR) {
                f.fold.last_out = frame.ts;
            }
            if f.norm.clean() {
                f.pos = reader.pos;
                f.seq = reader.seq;
            }
        }
        if replan {
            f.fold.replay_active(dir, seq)?;
        }
    }
    account::drop_gone(dir, &mut f.fold);
    Ok(f)
}

/// Every item from the start, in order.
pub fn read(dir: &Path, mut each: impl FnMut(&Value)) -> io::Result<()> {
    let mut norm = Norm::default();
    let mut reader = Reader::open(&dir.join("log"), 0, 0)?;
    let mut items = vec![];
    while let Some(frame) = reader.frame()? {
        norm.push(&frame, &mut items);
        for item in items.drain(..) {
            each(&item);
        }
    }
    Ok(())
}

/// `f` of each of `ids`, 16 at a time, in their order: a check of many sessions, each a few git
/// processes and a log, takes about its slowest one's time instead of their sum.
pub fn at_once<T: Send>(ids: &[String], f: impl Fn(&String) -> T + Sync) -> Vec<T> {
    let f = &f;
    (ids.chunks(16))
        .flat_map(|chunk| {
            std::thread::scope(|s| {
                let each: Vec<_> = chunk.iter().map(|id| s.spawn(move || f(id))).collect();
                (each.into_iter().map(|h| h.join().unwrap())).collect::<Vec<_>>()
            })
        })
        .collect()
}

/// Roughly the last `n` items, read from the end only: what a long thread shows when opened.
pub fn tail(dir: &Path, spec: &Spec, n: usize) -> io::Result<Vec<Value>> {
    let path = dir.join("log");
    let len = fs::metadata(&path)?.len();
    let mut window = 256u64 << 10;
    loop {
        let mut reader = Reader::open(&path, 0, 0)?;
        reader.sync_to(len.saturating_sub(window))?;
        let mut norm = Norm::default();
        norm.backend = spec.backend.clone();
        let (mut items, mut out) = (vec![], vec![]);
        while let Some(frame) = reader.frame()? {
            norm.push(&frame, &mut items);
            out.append(&mut items);
        }
        if out.len() >= n || window >= len {
            let skip = out.len().saturating_sub(n);
            return Ok(out.split_off(skip));
        }
        window *= 4;
    }
}

/// Kills remaining process groups this session recorded under `dir` (checked by start time) [D220].
pub fn sweep(f: &Fold, dir: &Path) -> usize {
    let here = brigadier_frames::canonical(dir).unwrap_or_else(|_| dir.into());
    fold::live_groups(f, &procs::all())
        .iter()
        .filter(|g| here.to_str() == Some(&brigadier_frames::plain(&g.2)))
        .map(|&&(g, s, _)| procs::kill_group(g, s))
        .sum()
}
