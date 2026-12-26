//! Opening a browser's database without touching or locking it.
//!
//! The database and its `-wal` or `-journal` sidecar are copied to a private temporary folder first,
//! then copied page by page into an in-memory SQLite database. That way a running browser can stay
//! open without sharing locks or being touched on disk. A copy the browser wrote during is taken
//! again (see [`settled`]).

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime};

use rusqlite::backup::{Backup, StepResult};
use rusqlite::types::ValueRef;
use rusqlite::{Connection, ErrorCode, OpenFlags, Row};

use crate::{Error, LeftOut};

/// Pages copied per backup step.
const PAGES_PER_STEP: i32 = 256;
/// How many busy/locked steps in a row are retried before giving up.
const BUSY_RETRIES: u32 = 20;
/// Pause between retries of a busy step.
const BUSY_PAUSE: Duration = Duration::from_millis(50);

static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

/// A private folder that goes with it.
pub(crate) struct TempDir(pub(crate) PathBuf);

impl TempDir {
    pub(crate) fn create() -> Result<Self, Error> {
        let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("brigadier-browser-db-{}-{seq}", std::process::id()));
        std::fs::create_dir_all(&dir).map_err(|err| io_error(&dir, err))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
        }
        Ok(Self(dir))
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Runs `copy` until what it reads is the same after it as before, by `state`, so a running
/// browser's writes never land half in the copy.
pub(crate) fn settled<S: PartialEq>(
    path: &Path,
    state: impl Fn() -> Result<S, Error>,
    copy: impl Fn() -> Result<(), Error>,
) -> Result<(), Error> {
    for _ in 0..BUSY_RETRIES {
        let before = state()?;
        match copy() {
            Ok(()) if state()? == before => return Ok(()),
            // A file listed a moment ago was replaced.
            Ok(()) | Err(Error::NotFound(_)) => std::thread::sleep(BUSY_PAUSE),
            Err(err) => return Err(err),
        }
    }
    Err(Error::Locked(path.to_owned()))
}

/// `path` with `suffix` added to its file name.
fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

/// The size and last write of a database and each of its sidecars that exists.
fn database_state(path: &Path) -> Result<Vec<Option<(u64, SystemTime)>>, Error> {
    ["", "-wal", "-journal"]
        .iter()
        .map(|suffix| {
            let file = sidecar(path, suffix);
            match std::fs::metadata(&file).and_then(|meta| Ok((meta.len(), meta.modified()?))) {
                Ok(state) => Ok(Some(state)),
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
                Err(err) => Err(io_error(&file, err)),
            }
        })
        .collect()
}

/// Copies `path` (and any SQLite WAL/journal sidecar) into a private temp folder, then copies
/// that snapshot into an in-memory SQLite connection so the live browser database is never locked.
pub(crate) fn open_copy(path: &Path) -> Result<Connection, Error> {
    // Opening the file first gives the precise OS error (SQLite reports any failure to open as
    // CANTOPEN), so a missing file and a Full Disk Access refusal can be told apart.
    match std::fs::File::open(path) {
        Ok(_) => {}
        Err(err) => return Err(io_error(path, err)),
    }
    let stage = TempDir::create()?;
    let target = stage.0.join("db.sqlite");
    settled(
        path,
        || database_state(path),
        || copy_database(path, &target),
    )?;
    // Open the private temp copy directly by OS path (works identically on Windows, macOS and
    // Linux without `file:` URI encoding quirks, and lets SQLite replay any copied `-wal` cleanly).
    let source = Connection::open_with_flags(
        &target,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .or_else(|_| {
        Connection::open_with_flags(
            &target,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
    })
    .map_err(|err| sqlite_error(path, err))?;
    let mut copy = Connection::open_in_memory()?;
    {
        let backup = Backup::new(&source, &mut copy).map_err(|err| sqlite_error(path, err))?;
        let mut busy = 0;
        loop {
            match backup
                .step(PAGES_PER_STEP)
                .map_err(|err| sqlite_error(path, err))?
            {
                StepResult::Done => break,
                StepResult::More => busy = 0,
                StepResult::Busy | StepResult::Locked => {
                    busy += 1;
                    if busy > BUSY_RETRIES {
                        return Err(Error::Locked(path.to_owned()));
                    }
                    std::thread::sleep(BUSY_PAUSE);
                }
                _ => return Err(Error::Format("unknown backup step result".to_owned())),
            }
        }
    }
    Ok(copy)
}

/// Copies a database file and its sidecars to `target`, in place of an earlier try.
fn copy_database(path: &Path, target: &Path) -> Result<(), Error> {
    let clear_ro = |p: &Path| {
        if let Ok(mut perms) = std::fs::metadata(p).map(|m| m.permissions())
            && perms.readonly()
        {
            #[allow(clippy::permissions_set_readonly_false)]
            perms.set_readonly(false);
            let _ = std::fs::set_permissions(p, perms);
        }
    };
    std::fs::copy(path, target).map_err(|err| io_error(path, err))?;
    clear_ro(target);
    // Not `-shm`: SQLite builds it again from the `-wal`, and Windows locks it while it's in use.
    for suffix in ["-wal", "-journal"] {
        let from = sidecar(path, suffix);
        let dest = sidecar(target, suffix);
        match std::fs::copy(&from, &dest) {
            Ok(_) => clear_ro(&dest),
            // Not there, or checkpointed away: an earlier try's copy goes too.
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                let _ = std::fs::remove_file(&dest);
            }
            Err(err) => return Err(io_error(&from, err)),
        }
    }
    Ok(())
}

/// Hands every row of `sql` to `each`. A row it can't make sense of counts as `malformed`, and when
/// the database itself is broken partway, the rows past that point count as `damaged`.
pub(crate) fn each_row(
    conn: &Connection,
    sql: &str,
    left: &mut LeftOut,
    mut each: impl FnMut(&Row<'_>, &mut LeftOut) -> rusqlite::Result<()>,
) -> Result<(), Error> {
    let mut stmt = conn.prepare(sql)?;
    let mut rows = stmt.query([])?;
    let mut seen = 0usize;
    loop {
        match rows.next() {
            Ok(Some(row)) => {
                seen += 1;
                if each(row, left).is_err() {
                    left.add("malformed", 1);
                }
            }
            Ok(None) => return Ok(()),
            Err(err) if seen == 0 => return Err(err.into()),
            Err(_) => {
                let all = conn
                    .query_row(&format!("SELECT COUNT(*) FROM ({sql})"), [], |row| {
                        row.get::<_, i64>(0)
                    })
                    .ok()
                    .and_then(|all| usize::try_from(all).ok())
                    .unwrap_or(0);
                left.add("damaged", all.saturating_sub(seen).max(1));
                return Ok(());
            }
        }
    }
}

/// A text column for showing: empty for null, and with any bytes that aren't UTF-8 replaced.
pub(crate) fn text(row: &Row<'_>, index: usize) -> rusqlite::Result<String> {
    Ok(match row.get_ref(index)? {
        ValueRef::Text(bytes) => String::from_utf8_lossy(bytes).into_owned(),
        _ => String::new(),
    })
}

/// The column names of `table`, empty when the table doesn't exist. Browsers add and rename
/// columns across versions, so queries are built from what is actually there.
pub(crate) fn columns(conn: &Connection, table: &str) -> Result<HashSet<String>, Error> {
    let mut stmt = conn.prepare("SELECT name FROM pragma_table_info(?1)")?;
    let names = stmt
        .query_map([table], |row| row.get::<_, String>(0))?
        .collect::<Result<HashSet<_>, _>>()?;
    Ok(names)
}

/// Maps an I/O error opening `path` to the crate's error.
pub(crate) fn io_error(path: &Path, err: std::io::Error) -> Error {
    match err.kind() {
        std::io::ErrorKind::NotFound => Error::NotFound(path.to_owned()),
        std::io::ErrorKind::PermissionDenied => Error::PermissionDenied(path.to_owned()),
        // ERROR_SHARING_VIOLATION and ERROR_LOCK_VIOLATION: a running browser holds it shut.
        _ if cfg!(windows) && matches!(err.raw_os_error(), Some(32 | 33)) => {
            Error::Locked(path.to_owned())
        }
        _ => Error::Io(err),
    }
}

/// Maps a SQLite error on `path` to the crate's error.
pub(crate) fn sqlite_error(path: &Path, err: rusqlite::Error) -> Error {
    match err.sqlite_error_code() {
        Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) => Error::Locked(path.to_owned()),
        Some(ErrorCode::PermissionDenied) => Error::PermissionDenied(path.to_owned()),
        _ => Error::Sqlite(err),
    }
}
