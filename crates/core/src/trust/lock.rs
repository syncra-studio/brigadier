//! A CLI's own lock on its config file, which Brigadier takes around its edit (trust.rs), the
//! way the CLI's lock scheme does.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

fn err<T>(m: String) -> io::Result<T> {
    Err(io::Error::other(m))
}

/// The lock scheme of proper-lockfile, which the CLIs that lock this way use (their logs carry its
/// errors): its holder refreshes the folder's mtime every half window, so one older than the
/// window (its default, 10 s) was left by a holder that ended mid-write, and is taken over.
const STALE: Duration = Duration::from_secs(10);
/// A busy file: a lock still held after the wait, or a file that kept changing. Remove leaves
/// such an entry recorded and puts it back later (`settle`).
pub(super) fn busy<T>(m: String) -> io::Result<T> {
    Err(io::Error::new(io::ErrorKind::WouldBlock, m))
}

/// A CLI's own lock for its file: the folder `<file><suffix>`, made atomically, when it was
/// taken, and its `Stamp`. A stale one is taken over at once; a live one is waited for up to `wait`.
pub(super) struct Lock(PathBuf, Instant, Option<Stamp>);

impl Lock {
    pub(super) fn take(file: &Path, suffix: &str, wait: Duration) -> io::Result<Lock> {
        let mut dir = file.as_os_str().to_owned();
        dir.push(suffix);
        let dir = PathBuf::from(dir);
        let start = Instant::now();
        loop {
            match fs::create_dir(&dir) {
                Ok(()) => {
                    let mine = stamp(&dir);
                    return Ok(Lock(dir, Instant::now(), mine));
                }
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
                Err(e) if e.kind() == io::ErrorKind::NotFound => {
                    return Ok(Lock(PathBuf::new(), Instant::now(), None));
                }
                Err(e) => return err(format!("{}: {e}", dir.display())),
            }
            // Read again right before it goes, so a lock refreshed or made anew since stays; the
            // folder is then made atomically above, and another taker's wins.
            if let Some(seen) = stale(&dir)
                && stale(&dir) == Some(seen)
            {
                match fs::remove_dir(&dir) {
                    Err(e) if e.kind() != io::ErrorKind::NotFound => {
                        return err(format!(
                            "{} is an old lock Brigadier couldn't clear: {e}",
                            dir.display()
                        ));
                    }
                    _ => continue,
                }
            }
            if start.elapsed() >= wait {
                return busy(format!(
                    "another program is saving {} right now",
                    file.display()
                ));
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// Held long enough that its owner may count it stale: Brigadier's own write, a read and a
    /// rename, is milliseconds, so this only trips on a stalled machine.
    pub(super) fn old(&self) -> bool {
        self.1.elapsed() > STALE / 2
    }
}

/// A lock folder's mtime, when it's older than the stale window.
fn stale(dir: &Path) -> Option<SystemTime> {
    let at = fs::metadata(dir).and_then(|m| m.modified()).ok()?;
    (at.elapsed().ok()? > STALE).then_some(at)
}

/// What tells a lock folder from one made at its path after it was taken over: its mtime (the
/// scheme's holders refresh only their own), its birth time and, on Unix, its inode. The scheme
/// removes the folder with rmdir, so no mark can go inside it.
type Stamp = (Option<SystemTime>, Option<SystemTime>, u64);

fn stamp(dir: &Path) -> Option<Stamp> {
    let m = fs::metadata(dir).ok()?;
    #[cfg(unix)]
    let inode = std::os::unix::fs::MetadataExt::ino(&m);
    #[cfg(not(unix))]
    let inode = 0;
    Some((m.modified().ok(), m.created().ok(), inode))
}

impl Drop for Lock {
    /// Releases the lock only while its folder is still this one: held past the stale window (a
    /// stalled machine), it may have been taken over, and the new holder's stays.
    fn drop(&mut self) {
        if !self.0.as_os_str().is_empty() && self.2.is_some() && stamp(&self.0) == self.2 {
            let _ = fs::remove_dir(&self.0);
        }
    }
}
