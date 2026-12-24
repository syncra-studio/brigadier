//! What a file tab shows of a file.

use super::{Checkout, err, inside};
use serde_json::{Value, json};
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::Path;

/// Proposed: the viewer reads this much of a file, as the old app did.
const FILE_MAX: u64 = 1024 * 1024;
/// A table is read whole up to this much, so its last rows are there too; a reply holds 64 MB at most.
const TABLE_MAX: u64 = 16 * 1024 * 1024;

/// A checkout file as the viewer shows it [D1002], as [`read_shown`] gives it. `whole` reads a table past the usual
/// cut (never for the phone); `known`, the `stamp` of the read the viewer has, gives `{same: true}` while it's that one.
pub fn read_file(
    checkout: &Checkout,
    rel: &str,
    whole: bool,
    known: Option<&str>,
) -> io::Result<Value> {
    shown(&inside(checkout, rel)?, rel, whole, known)
}

/// Any file as the viewer shows it, `rel` its name in errors: a sent attachment too [D2104].
pub fn read_shown(path: &Path, rel: &str) -> io::Result<Value> {
    shown(path, rel, true, None)
}

/// Why a file couldn't be read, in words anyone reads.
fn unread(e: io::Error) -> io::Error {
    match e.kind() {
        io::ErrorKind::PermissionDenied => {
            io::Error::new(e.kind(), "Brigadier isn't allowed to read it.")
        }
        _ => e,
    }
}

/// `{size, text, truncated, at, stamp}`: text null for a binary file, `at` its place on this computer, `stamp` new once
/// it's written again; `{gone: true}` once it's not there.
fn shown(path: &Path, rel: &str, whole: bool, known: Option<&str>) -> io::Result<Value> {
    let meta = match fs::metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(json!({"gone": true})),
        Err(e) => return Err(unread(e)),
    };
    let stamp = crate::os::stamp(&meta);
    if known == Some(&stamp) {
        return Ok(json!({"same": true}));
    }
    let ext = (path.extension().and_then(|e| e.to_str())).map(str::to_ascii_lowercase);
    let ext = ext.as_deref();
    // A Mac document can be a folder that Finder shows as one file.
    if meta.is_dir() && matches!(ext, Some("pages" | "key" | "numbers" | "rtfd")) {
        return Ok(
            json!({"size": null, "text": null, "truncated": false, "at": path, "stamp": stamp}),
        );
    }
    if !meta.is_file() {
        return err(format!("{rel} is a folder, not a file."));
    }
    let max = if whole && matches!(ext, Some("csv" | "tsv")) {
        TABLE_MAX
    } else {
        FILE_MAX
    };
    let mut bytes = vec![];
    File::open(path)
        .map_err(unread)?
        .take(max)
        .read_to_end(&mut bytes)?;
    let binary = bytes[..bytes.len().min(8000)].contains(&0);
    // A cut can split a character, and a file may not be UTF-8 at all.
    let text = (!binary).then(|| String::from_utf8_lossy(&bytes).into_owned());
    Ok(
        json!({"size": meta.len(), "text": text, "truncated": meta.len() > max, "at": path, "stamp": stamp}),
    )
}
