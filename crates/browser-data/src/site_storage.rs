//! Site storage: where single-page apps keep the tokens that aren't cookies. A sign-in whose cookie
//! renews from a token in `Local Storage` or `IndexedDB` ends minutes after an import that brought
//! cookies alone. Chromium keeps these folders unencrypted, and clears what it can't read.

use std::path::Path;

use crate::Error;
use crate::sqlite::io_error;

/// The folders of a Chromium profile that are copied.
pub const SITE_STORAGE_FOLDERS: [&str; 2] = ["Local Storage", "IndexedDB"];
/// Lock files belong to whoever has the store open, and aren't data.
const NOT_COPIED: [&str; 1] = ["LOCK"];

/// Copies a Chromium profile's site storage from `from` into `target`, which no engine has open.
/// Each folder arrives whole or not at all, in place of what was there. Tolerates transient files
/// vanishing mid-compaction when the source browser is still open on macOS/Linux.
pub fn copy_site_storage(from: &Path, target: &Path) -> Result<usize, Error> {
    std::fs::create_dir_all(target).map_err(|err| io_error(target, err))?;
    let mut copied = 0;
    for folder in SITE_STORAGE_FOLDERS {
        let source = from.join(folder);
        if !source.is_dir() {
            continue;
        }
        let place = target.join(folder);
        let partial = target.join(format!("{folder}.importing"));
        remove_dir_if_there(&partial)?;
        copied += copy_tree(&source, &partial)?;
        remove_dir_if_there(&place)?;
        std::fs::rename(&partial, &place).map_err(|err| io_error(&place, err))?;
    }
    Ok(copied)
}

fn remove_dir_if_there(path: &Path) -> Result<(), Error> {
    match std::fs::remove_dir_all(path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(io_error(path, err)),
    }
}

fn copy_tree(from: &Path, to: &Path) -> Result<usize, Error> {
    std::fs::create_dir_all(to).map_err(|err| io_error(to, err))?;
    let mut copied = 0;
    let entries = match std::fs::read_dir(from) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(err) => return Err(io_error(from, err)),
    };
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(err) => return Err(io_error(from, err)),
        };
        let path = entry.path();
        let kind = match entry.file_type() {
            Ok(kind) => kind,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(err) => return Err(io_error(&path, err)),
        };
        let name = entry.file_name();
        if kind.is_dir() {
            // Skip Google/YouTube IndexedDB origin stores so client-side state doesn't desync or
            // collide with the source browser's GAIA sessions.
            let lower = name.to_string_lossy().to_ascii_lowercase();
            if lower.contains("google.com") || lower.contains("youtube.com") {
                continue;
            }
            copied += copy_tree(&path, &to.join(&name))?;
        } else if kind.is_file() && !NOT_COPIED.iter().any(|skip| name == *skip) {
            match std::fs::copy(&path, to.join(&name)) {
                Ok(_) => copied += 1,
                // A running browser's LevelDB can compact and unlink an old `.ldb`/`.log` file.
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
                Err(err) => return Err(io_error(&path, err)),
            }
        }
    }
    Ok(copied)
}
