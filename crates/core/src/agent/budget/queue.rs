//! A line for checks and preview starts of tools other than Rust: each waits, in arrival order,
//! while the daemon measures every core busy with other tools, then runs unchanged. Entries are
//! files held under a lock in `queue/` (waiting) and `run/` (running); one a killed process left
//! is unlocked, so it counts for none. The daemon publishes busy cores in `busy` while any waits.

use super::unix::{dir, ensure_private_dir};
use brigadier_frames::{lock_held, private};
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Nobody waits longer than this.
const MOST: Duration = Duration::from_secs(300);
const POLL: Duration = Duration::from_millis(500);
/// A measure older than this is none: the pool isn't measuring.
const FRESH_MS: u64 = 3000;
/// A measure this much newer than the last start shows that start's CPU.
const SETTLE_MS: u64 = 2000;
/// With no fresh measure this long into the wait, no pool measures (an older daemon): run.
const UNMEASURED: Duration = Duration::from_secs(6);
/// At most one line this often while it waits.
const SAY_EVERY: Duration = Duration::from_secs(15);

static SEQ: AtomicU64 = AtomicU64::new(0);

/// A locked entry, removed when dropped.
pub(super) struct Entry {
    path: PathBuf,
    _file: File,
}

impl Entry {
    /// Locked before it shows under `name`, so it never reads as a dead one.
    fn make(at: &Path, name: String) -> Option<Self> {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp = at.join(format!(".{}.{seq}.tmp", std::process::id()));
        let mut opts = OpenOptions::new();
        opts.read(true).write(true).create(true).truncate(true);
        let file = private(&mut opts).open(&tmp).ok()?;
        let path = at.join(name);
        if file.try_lock().is_err() || fs::rename(&tmp, &path).is_err() {
            let _ = fs::remove_file(&tmp);
            return None;
        }
        Some(Self { path, _file: file })
    }
}

impl Drop for Entry {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// Live entries' names in `at`, sorted; dead ones are removed.
fn live(at: &Path) -> Vec<String> {
    let mut names: Vec<String> = (fs::read_dir(at).into_iter().flatten().flatten())
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| !n.starts_with('.'))
        .filter(|n| {
            let held = lock_held(&at.join(n));
            if !held {
                let _ = fs::remove_file(at.join(n));
            }
            held
        })
        .collect();
    names.sort();
    names
}

/// Checks and preview starts waiting for a core.
pub(super) fn waiting() -> usize {
    live(&dir().join("queue")).len()
}

/// Writes the daemon's measure: busy cores of `total`, now.
pub(super) fn publish(dir: &Path, busy: usize, total: usize) {
    let tmp = dir.join(format!("busy.{}.tmp", std::process::id()));
    let done = fs::write(&tmp, format!("{busy} {total} {}\n", now_ms()))
        .and_then(|()| fs::rename(&tmp, dir.join("busy")));
    if done.is_err() {
        let _ = fs::remove_file(&tmp);
    }
}

/// The daemon's last measure: busy cores, cores, and when.
fn measure(dir: &Path) -> Option<(usize, usize, u64)> {
    let text = fs::read_to_string(dir.join("busy")).ok()?;
    let mut parts = text.split_ascii_whitespace();
    let mut next = || parts.next()?.parse::<u64>().ok();
    Some((next()? as usize, next()? as usize, next()?))
}

/// `cmd`'s program after any leading `NAME=value` words.
fn program(cmd: &str) -> &str {
    let mut rest = cmd.trim_start();
    loop {
        let (mut quote, mut end) = (None, rest.len());
        for (i, c) in rest.char_indices() {
            match quote {
                Some(q) if c == q => quote = None,
                Some(_) => {}
                None if c == '\'' || c == '"' => quote = Some(c),
                None if c.is_whitespace() => {
                    end = i;
                    break;
                }
                None => {}
            }
        }
        let word = &rest[..end];
        let named =
            |k: &str| !k.is_empty() && k.bytes().all(|b| b == b'_' || b.is_ascii_alphanumeric());
        if !word.split_once('=').is_some_and(|(k, _)| named(k)) {
            return word;
        }
        rest = rest[end..].trim_start();
    }
}

/// Waits its turn to run `cmd` (see `budget::turn`): the entry it holds while it runs.
pub(super) fn wait(cmd: &str, pressed: &dyn Fn() -> bool) -> Option<Entry> {
    // The pool gates each of cargo's rustc already.
    if Path::new(program(cmd))
        .file_name()
        .is_some_and(|n| n == "cargo")
    {
        return None;
    }
    let dir = dir();
    let (queue, run) = (dir.join("queue"), dir.join("run"));
    ensure_private_dir(&queue).ok()?;
    ensure_private_dir(&run).ok()?;
    let start = |go_ms: Option<u64>| {
        if let Some(ms) = go_ms {
            let tmp = dir.join(format!("go.{}.tmp", std::process::id()));
            if fs::write(&tmp, ms.to_string())
                .and_then(|()| fs::rename(&tmp, dir.join("go")))
                .is_err()
            {
                let _ = fs::remove_file(&tmp);
            }
        }
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        Entry::make(&run, format!("r.{}.{seq}", std::process::id()))
    };
    let pool = dir.join("pool.lock");
    if !lock_held(&pool) {
        return start(None);
    }
    let arrived = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    let name = format!("q.{arrived:020}.{}.{seq}", std::process::id());
    let Some(_waiting) = Entry::make(&queue, name.clone()) else {
        return start(None);
    };
    let begun = Instant::now();
    let mut said: Option<(String, Instant)> = None;
    loop {
        let ahead = live(&queue).iter().filter(|n| **n < name).count();
        let running = live(&run).len();
        let others = running > 0;
        let now = now_ms();
        let go_ms = fs::read_to_string(dir.join("go"))
            .ok()
            .and_then(|t| t.trim().parse().ok());
        let fresh = measure(&dir).filter(|m| now.saturating_sub(m.2) <= FRESH_MS);
        // A measure from before the last start's CPU shows counts each running check a core more,
        // so checks start together while cores are clearly free and one at a time when they aren't.
        let unseen = |at: u64| go_ms.is_some_and(|g: u64| at < g + SETTLE_MS);
        let room = |(busy, total, at): (usize, usize, u64)| {
            busy + if unseen(at) { running } else { 0 } < total
        };
        let pressing = ahead == 0 && others && pressed();
        let free = fresh.is_some_and(room) && !pressing;
        let floor = begun.elapsed() >= MOST
            || !lock_held(&pool)
            || (fresh.is_none() && begun.elapsed() >= UNMEASURED);
        if floor || (ahead == 0 && (!others || free)) {
            return start(Some(now));
        }
        let line = match (pressing, fresh) {
            (true, _) => format!("Waiting for memory: pressure is critical, {ahead} ahead."),
            (_, Some((busy, total, _))) => {
                format!("Waiting for a free core: {busy} of {total} busy, {ahead} ahead.")
            }
            (_, None) => format!("Waiting for a free core: measuring, {ahead} ahead."),
        };
        if said
            .as_ref()
            .is_none_or(|(l, at)| *l != line && at.elapsed() >= SAY_EVERY)
        {
            let _ = writeln!(std::io::stderr(), "{line}");
            said = Some((line, Instant::now()));
        }
        thread::sleep(POLL);
    }
}
