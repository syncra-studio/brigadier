//! Replaces one whole file, with each concurrent writer owning its own temporary file.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

pub fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).expect("the system's random source");
    let tmp = path.with_file_name(format!(".{:032x}.tmp", u128::from_ne_bytes(b)));
    write_atomic_through(path, &tmp, bytes)
}

/// `write_atomic` through a new file the caller names, for one whose leftovers are swept by name.
pub fn write_atomic_through(path: &Path, tmp: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut options = OpenOptions::new();
    replace(path, tmp, bytes, options.write(true).create_new(true))
}

/// `write_atomic` for a file only its user may read: made so before it holds a byte. One writer at
/// a time: `tmp` is the same each save, so what a crash left there goes before the next.
pub fn write_atomic_private(path: &Path, tmp: &Path, bytes: &[u8]) -> io::Result<()> {
    let _ = fs::remove_file(tmp);
    let mut options = OpenOptions::new();
    replace(
        path,
        tmp,
        bytes,
        crate::private(options.write(true).create_new(true)),
    )
}

fn replace(path: &Path, tmp: &Path, bytes: &[u8], options: &OpenOptions) -> io::Result<()> {
    let mut file = options.open(tmp)?;
    let wrote = file.write_all(bytes);
    drop(file);
    let done = wrote.and_then(|()| rename_with_retry(tmp, path));
    if done.is_err() {
        let _ = fs::remove_file(tmp);
    }
    done
}

/// Rename with short backoff on Windows transient access/sharing locks (Defender, indexers).
pub fn rename_with_retry(from: &Path, to: &Path) -> io::Result<()> {
    #[cfg(not(windows))]
    {
        fs::rename(from, to)
    }
    #[cfg(windows)]
    {
        let mut last = None;
        for delay in [0u64, 10, 25, 50, 100, 150, 200] {
            if delay > 0 {
                std::thread::sleep(std::time::Duration::from_millis(delay));
            }
            match fs::rename(from, to) {
                Ok(()) => return Ok(()),
                Err(e) if is_transient_win(&e) => last = Some(e),
                Err(e) => return Err(e),
            }
        }
        Err(last.unwrap_or_else(|| io::Error::other("rename failed")))
    }
}

#[cfg(windows)]
fn is_transient_win(e: &io::Error) -> bool {
    matches!(e.raw_os_error(), Some(5 | 32 | 33))
}
