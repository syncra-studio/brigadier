//! A mockup set's own files: its id's folder, a replaced set's files kept aside, the files beside
//! an HTML option it may load.

use super::{KEYS, record};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// What an HTML option may load from beside it: copied into its set's `assets/` and served there
/// (app/main/browser/mockupCheck.ts).
const ASSETS: [&str; 15] = [
    "css", "js", "mjs", "json", "png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "woff", "woff2",
    "ttf", "otf",
];

/// A new mockup id, claimed by making its folder: another process's claim of the same id fails
/// here, so two workers posting at once never share, or clean up, one folder.
pub(super) fn claim(dir: &Path) -> io::Result<String> {
    fs::create_dir_all(record::dir(dir))?;
    let mut at = brigadier_frames::log::now_ms();
    loop {
        let mid = format!("m-{at}");
        if !record::path(dir, &mid).exists() {
            match fs::create_dir(record::files_dir(dir, &mid)) {
                Ok(()) => return Ok(mid),
                Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
                Err(_) => {}
            }
        }
        at += 1;
    }
}

/// Whether `mid` is a mockup id: it names files.
pub(super) fn valid(mid: &str) -> bool {
    let digits = mid.strip_prefix("m-").unwrap_or("");
    (1..=20).contains(&digits.len()) && digits.bytes().all(|b| b.is_ascii_digit())
}

/// A replaced set's files and pictures, moved aside until its new ones are posted: each
/// `(where it was, where it is now)`.
pub(super) fn set_aside(owner_dir: &Path, mid: &str) -> io::Result<Vec<(PathBuf, PathBuf)>> {
    let pictures = KEYS.map(|k| {
        owner_dir
            .join("attachments")
            .join(format!("mockup-{mid}-{k}"))
    });
    let mut moved = Vec::new();
    for was in [record::files_dir(owner_dir, mid)]
        .into_iter()
        .chain(pictures)
    {
        if !was.exists() {
            continue;
        }
        let aside = was.with_extension("was");
        let _ = fs::remove_dir_all(&aside);
        if let Err(e) = fs::rename(&was, &aside) {
            put_back(&moved);
            return Err(e);
        }
        moved.push((was, aside));
    }
    Ok(moved)
}

/// A replaced set's files and pictures back where they were: its new set wasn't posted.
pub(super) fn put_back(moved: &[(PathBuf, PathBuf)]) {
    for (was, aside) in moved {
        let _ = fs::remove_dir_all(was);
        let _ = fs::rename(aside, was);
    }
}

/// Copies the files beside an HTML option that it may load (stylesheets, scripts, images,
/// fonts) into `to`, under the names its page asks for them by.
pub(super) fn copy_assets(page: &Path, to: &Path) -> io::Result<()> {
    let Some(folder) = page.parent() else {
        return Ok(());
    };
    for entry in fs::read_dir(folder)?.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let served = !name.starts_with('.')
            && name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
            && name
                .rsplit_once('.')
                .is_some_and(|(_, ext)| ASSETS.contains(&ext));
        if served && entry.file_type()?.is_file() {
            fs::create_dir_all(to)?;
            fs::copy(entry.path(), to.join(name))?;
        }
    }
    Ok(())
}
