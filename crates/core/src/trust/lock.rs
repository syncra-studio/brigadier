//! A CLI's own lock on its config file, which Brigadier takes around its edit (trust.rs), the
//! way the CLI's lock scheme does.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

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

/// A CLI's own lock for its file: the folder `<file><suffix>`, made atomically, and when it was
/// taken. A stale one is taken over at once; a live one is waited for up to `wait`.
pub(super) struct Lock(PathBuf, Instant);

impl Lock {
    pub(super) fn take(file: &Path, suffix: &str, wait: Duration) -> io::Result<Lock> {
        let mut dir = file.as_os_str().to_owned();
        dir.push(suffix);
        let dir = PathBuf::from(dir);
        let start = Instant::now();
        loop {
            match fs::create_dir(&dir) {
                Ok(()) => return Ok(Lock(dir, Instant::now())),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
                Err(e) if e.kind() == io::ErrorKind::NotFound => {
                    return Ok(Lock(PathBuf::new(), Instant::now()));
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
fn stale(dir: &Path) -> Option<std::time::SystemTime> {
    let at = fs::metadata(dir).and_then(|m| m.modified()).ok()?;
    (at.elapsed().ok()? > STALE).then_some(at)
}

impl Drop for Lock {
    fn drop(&mut self) {
        if !self.0.as_os_str().is_empty() {
            let _ = fs::remove_dir(&self.0);
        }
    }
}
