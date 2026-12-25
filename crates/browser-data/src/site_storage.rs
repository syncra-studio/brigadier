//! Site storage: where single-page apps keep the tokens that aren't cookies. A sign-in whose cookie
//! renews from a token in `Local Storage` or `IndexedDB` ends minutes after an import that brought
//! cookies alone. Chromium keeps these folders unencrypted, and clears what it can't read.
//!
//! Each is one or more LevelDB databases. LevelDB only appends to its logs and manifest, never
//! changes a table once written, and deletes a file after naming what replaces it. So a copy taken
//! while no file came, went or grew holds what a crash at that moment would have left, which LevelDB
//! opens in full.

use std::ffi::OsString;
use std::path::Path;

use crate::sqlite::{io_error, settled};
use crate::{Error, LeftOut, SiteStorage};

/// The folders of a Chromium profile that are copied.
pub const SITE_STORAGE_FOLDERS: [&str; 2] = ["Local Storage", "IndexedDB"];
/// How Chromium names a site's own IndexedDB, and beside it the folder of its large values.
const DATABASE: &str = ".indexeddb.leveldb";
const BLOBS: &str = ".indexeddb.blob";

/// Copies a Chromium profile's site storage from `from` into `target`, which no engine has open.
/// Each database arrives whole or is counted as left; a folder with any that arrived takes the place
/// of what was there. The source browser can be running.
pub fn copy_site_storage(from: &Path, target: &Path) -> Result<SiteStorage, Error> {
    std::fs::create_dir_all(target).map_err(|err| io_error(target, err))?;
    let mut out = SiteStorage::default();
    for folder in SITE_STORAGE_FOLDERS {
        let source = from.join(folder);
        let place = target.join(folder);
        let partial = target.join(format!("{folder}.importing"));
        remove_dir_if_there(&partial)?;
        std::fs::create_dir_all(&partial).map_err(|err| io_error(&partial, err))?;
        let copied = if folder == "IndexedDB" {
            copy_indexed_db(&source, &partial, &mut out.left)?
        } else {
            let database = source.join("leveldb");
            // Chromium is moving this to one SQLite file, which this engine can't be given yet.
            if !database.is_dir() && from.join("LocalStorage").is_file() {
                out.left.add("newer_format", 1);
            }
            usize::from(copy_database(
                &database,
                &partial.join("leveldb"),
                None,
                &mut out.left,
            )?)
        };
        if copied == 0 {
            remove_dir_if_there(&partial)?;
            continue;
        }
        remove_dir_if_there(&place)?;
        std::fs::rename(&partial, &place).map_err(|err| io_error(&place, err))?;
        out.copied += copied;
    }
    // What embedded sites keep per top-level site is filed under numbers only the source knows.
    let embedded = std::fs::read_dir(from.join("WebStorage"))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.path().join("IndexedDB").is_dir())
        .count();
    out.left.add("partitioned", embedded);
    Ok(out)
}

/// Copies every site's IndexedDB in `from` to `to`, and says how many arrived.
fn copy_indexed_db(from: &Path, to: &Path, left: &mut LeftOut) -> Result<usize, Error> {
    let entries = match std::fs::read_dir(from) {
        Ok(entries) => entries,
        Err(err) => return leave(io_error(from, err), left).map(|()| 0),
    };
    let mut copied = 0;
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(err) => {
                leave(io_error(from, err), left)?;
                continue;
            }
        };
        let path = entry.path();
        let file_name = entry.file_name();
        let name = file_name.to_string_lossy();
        if !path.is_dir() || name.ends_with(BLOBS) {
            continue;
        }
        let Some(site) = name.strip_suffix(DATABASE) else {
            // A site's folder with no suffix is the SQLite form Chromium is moving to.
            left.add("newer_format", 1);
            continue;
        };
        let blobs = format!("{site}{BLOBS}");
        let blobs = (from.join(&blobs), to.join(&blobs));
        let blobs = Some((blobs.0.as_path(), blobs.1.as_path()));
        copied += usize::from(copy_database(&path, &to.join(&file_name), blobs, left)?);
    }
    Ok(copied)
}

/// Copies one LevelDB database, with the folder of large values it points to, as they stood at one
/// moment. False when it isn't there, or couldn't be copied and was counted.
fn copy_database(
    from: &Path,
    to: &Path,
    blobs: Option<(&Path, &Path)>,
    left: &mut LeftOut,
) -> Result<bool, Error> {
    let copy = || {
        remove_dir_if_there(to)?;
        std::fs::create_dir_all(to).map_err(|err| io_error(to, err))?;
        for (name, _) in database_state(from)?.1 {
            let path = from.join(&name);
            std::fs::copy(&path, to.join(&name)).map_err(|err| io_error(&path, err))?;
        }
        // A large value is written before the database names it and deleted after it no longer does.
        if let Some((from, to)) = blobs {
            remove_dir_if_there(to)?;
            copy_tree(from, to)?;
        }
        Ok(())
    };
    match settled(from, || database_state(from), copy) {
        Ok(()) => Ok(true),
        Err(err) => {
            remove_dir_if_there(to)?;
            if let Some((_, to)) = blobs {
                remove_dir_if_there(to)?;
            }
            leave(err, left).map(|()| false)
        }
    }
}

/// Which manifest is current in a LevelDB folder, and its data files with their sizes.
type DatabaseState = (Vec<u8>, Vec<(OsString, u64)>);

/// What a LevelDB folder holds. `LOCK` belongs to whoever has it open, and `LOG` is only messages.
fn database_state(dir: &Path) -> Result<DatabaseState, Error> {
    let current = dir.join("CURRENT");
    let manifest = std::fs::read(&current).map_err(|err| io_error(&current, err))?;
    let mut files = Vec::new();
    for entry in std::fs::read_dir(dir).map_err(|err| io_error(dir, err))? {
        let entry = entry.map_err(|err| io_error(dir, err))?;
        let name = entry.file_name();
        let shown = name.to_string_lossy();
        let is_data = shown == "CURRENT"
            || shown.starts_with("MANIFEST-")
            || [".ldb", ".sst", ".log"]
                .iter()
                .any(|end| shown.ends_with(end));
        if !is_data {
            continue;
        }
        match entry.metadata() {
            Ok(meta) => files.push((name, meta.len())),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => return Err(io_error(&entry.path(), err)),
        }
    }
    files.sort();
    Ok((manifest, files))
}

/// Counts a database that couldn't be copied by why; one that isn't there is no loss. A disk that
/// can't take more ends the whole copy.
fn leave(err: Error, left: &mut LeftOut) -> Result<(), Error> {
    use std::io::ErrorKind::{QuotaExceeded, ReadOnlyFilesystem, StorageFull};
    match err {
        Error::NotFound(_) => {}
        Error::Io(io) if matches!(io.kind(), StorageFull | QuotaExceeded | ReadOnlyFilesystem) => {
            return Err(io.into());
        }
        Error::Locked(_) => left.add("in_use", 1),
        Error::PermissionDenied(_) => left.add("no_access", 1),
        _ => left.add("unreadable", 1),
    }
    Ok(())
}

fn remove_dir_if_there(path: &Path) -> Result<(), Error> {
    match std::fs::remove_dir_all(path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(io_error(path, err)),
    }
}

/// Copies a folder of files that may be deleted as it goes; one that isn't there copies nothing.
fn copy_tree(from: &Path, to: &Path) -> Result<(), Error> {
    let gone = |err: &std::io::Error| err.kind() == std::io::ErrorKind::NotFound;
    let entries = match std::fs::read_dir(from) {
        Ok(entries) => entries,
        Err(err) if gone(&err) => return Ok(()),
        Err(err) => return Err(io_error(from, err)),
    };
    std::fs::create_dir_all(to).map_err(|err| io_error(to, err))?;
    for entry in entries {
        let entry = entry.map_err(|err| io_error(from, err))?;
        let path = entry.path();
        let place = to.join(entry.file_name());
        if path.is_dir() {
            copy_tree(&path, &place)?;
            continue;
        }
        match std::fs::copy(&path, &place) {
            Ok(_) => {}
            Err(err) if gone(&err) => {}
            Err(err) => return Err(io_error(&path, err)),
        }
    }
    Ok(())
}
