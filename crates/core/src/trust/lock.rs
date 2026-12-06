//! A CLI's own lock on its config file, which Brigadier takes around its edit (trust.rs).

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

fn err<T>(m: String) -> io::Result<T> {
    Err(io::Error::other(m))
}

/// A CLI's own lock for its file: the folder `<file><suffix>`, made atomically. Never taken over:
/// after `wait` the edit fails with the reason.
pub(super) struct Lock(PathBuf);

impl Lock {
    pub(super) fn take(file: &Path, suffix: &str, wait: Duration) -> io::Result<Lock> {
        let mut dir = file.as_os_str().to_owned();
        dir.push(suffix);
        let dir = PathBuf::from(dir);
        let start = Instant::now();
        loop {
            match fs::create_dir(&dir) {
                Ok(()) => return Ok(Lock(dir)),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
                Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Lock(PathBuf::new())),
                Err(e) => return err(format!("{}: {e}", dir.display())),
            }
            if start.elapsed() >= wait {
                return err(format!(
                    "{} is being written right now ({} is held). Try again in a moment; if no agent is running and it stays, remove that folder.",
                    file.display(),
                    dir.display()
                ));
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

impl Drop for Lock {
    fn drop(&mut self) {
        if !self.0.as_os_str().is_empty() {
            let _ = fs::remove_dir(&self.0);
        }
    }
}
