//! A CLI's config file, edited under the CLI's own lock (`lock.rs`): read, written beside it and
//! renamed in.

#[cfg(windows)]
use super::linked;
use super::lock::{Lock, busy};
use super::{Entry, doc, err};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Under the CLI's own lock: reads the file (None: missing), lets `f` make its new text, and
/// writes it beside the file and renames it in, only if the file still reads the same right
/// before the rename. Five tries; a live lock is waited for up to `wait`.
pub(super) fn edit(
    data: &Path,
    e: &Entry,
    wait: Duration,
    mut f: impl FnMut(Option<&str>, &doc::Doc) -> io::Result<Option<String>>,
) -> io::Result<()> {
    let lock = e
        .lock
        .as_deref()
        .map(|l| Lock::take(&e.file, l, wait))
        .transpose()?;
    for _ in 0..5 {
        let text = read(data, &e.file)?;
        let doc = doc::parse(text.as_deref(), e.toml)?;
        let Some(new) = f(text.as_deref(), &doc)? else {
            return Ok(());
        };
        let temp = temp(&e.file, &new)?;
        if lock.as_ref().is_some_and(Lock::old) {
            let _ = fs::remove_file(&temp);
            return busy(format!(
                "saving {} took too long, so it was left as it was",
                e.file.display()
            ));
        }
        if read(data, &e.file)? == text {
            // Windows shares a file with the accounts' homes by hard link (port.md), which a
            // rename would cut, leaving each account its own copy: written in place there instead.
            #[cfg(windows)]
            if crate::os::linked(&e.file) {
                return linked::write(data, &e.file, &temp, e.toml)
                    .inspect_err(|_| drop(fs::remove_file(&temp)));
            }
            return fs::rename(&temp, &e.file).inspect_err(|_| drop(fs::remove_file(&temp)));
        }
        let _ = fs::remove_file(&temp);
    }
    busy(format!(
        "another program kept changing {} while Brigadier saved it",
        e.file.display()
    ))
}

pub(super) fn read(_data: &Path, file: &Path) -> io::Result<Option<String>> {
    #[cfg(windows)]
    linked::recover(_data, file)?;
    match fs::read_to_string(file) {
        Ok(t) => Ok(Some(t)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => err(format!("{}: {e}", file.display())),
    }
}

/// `text` in a new file beside `file`, synced, with `file`'s mode (a new one: the user's only).
pub(super) fn temp(file: &Path, text: &str) -> io::Result<PathBuf> {
    let dir = file.parent().unwrap_or(Path::new("/"));
    let at = |e: io::Error| io::Error::other(format!("{}: {e}", dir.display()));
    fs::create_dir_all(dir).map_err(at)?;
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let temp = dir.join(format!(".{name}.brigadier-{}.tmp", std::process::id()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    let mode = {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let mode = fs::metadata(file).map_or(0o600, |m| m.permissions().mode() & 0o7777);
        options.mode(mode);
        fs::Permissions::from_mode(mode)
    };
    let mut out = options.open(&temp).map_err(at)?;
    let done = out.write_all(text.as_bytes());
    #[cfg(unix)]
    let done = done.and_then(|()| out.set_permissions(mode));
    let done = done.and_then(|()| out.sync_all());
    done.inspect_err(|_| drop(fs::remove_file(&temp)))
        .map_err(|e| io::Error::other(format!("{}: {e}", temp.display())))?;
    Ok(temp)
}
