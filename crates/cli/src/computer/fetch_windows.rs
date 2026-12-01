//! The download's Windows side: the zip holds a folder `Brigadier Computer Use` with the helper
//! exe and the driver's files, and computer-use.json pins each file's sha256 by its path there,
//! `files: {"brigadier-computer.exe": "<sha256>", "cua-driver.exe": …}`. No signature is needed: a
//! launch runs only a folder holding exactly those files with exactly those hashes.

use super::fetch::MISMATCH;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

pub(super) const APP: &str = "Brigadier Computer Use";
pub(super) const OFFLINE: &str =
    "Couldn't download Brigadier Computer Use. Check that this computer is online, then try again.";
/// The helper's exe in APP, which the daemon starts.
pub(super) const HELPER: &str = "brigadier-computer.exe";

/// A launch found the cached helper changed and dropped it: the download that replaces it, should
/// it fail, says that too, not only why the download failed.
static CHANGED: AtomicBool = AtomicBool::new(false);

pub(super) fn changed() {
    CHANGED.store(true, Ordering::SeqCst);
}

/// A finished download's outcome, with the dropped cache's words when it failed after one.
pub(super) fn after_changed(done: Result<(), String>) -> Result<(), String> {
    let was = CHANGED.swap(false, Ordering::SeqCst);
    done.map_err(|why| match was && why != MISMATCH {
        true => format!(
            "Brigadier Computer Use on this computer didn't match the one this Brigadier expects, so it wasn't used. {why}"
        ),
        false => why,
    })
}

/// Each file's path in APP, `/` between folders, and its sha256; sorted by path.
pub(super) type Pin = Vec<(String, String)>;

/// The json's `files`: plain relative paths only, the helper and driver among them.
pub(super) fn pin(m: &Value) -> Option<Pin> {
    let mut files: Pin = (m["files"].as_object()?.iter())
        .map(|(path, sha)| Some((path.clone(), sha.as_str()?.to_ascii_lowercase())))
        .collect::<Option<_>>()?;
    let plain = |p: &str| {
        !p.is_empty()
            && p.split('/')
                .all(|c| !matches!(c, "" | "." | "..") && !c.contains(['\\', ':']))
    };
    let hex = |s: &str| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit());
    if !files.iter().all(|(p, s)| plain(p) && hex(s)) {
        return None;
    }
    let has = |name: &str| files.iter().any(|(p, _)| p == name);
    if !has(HELPER) || !has("cua-driver.exe") {
        return None;
    }
    files.sort();
    Some(files)
}

/// Unpacks the zip with Windows' own tar (Windows 10 1803 on), which refuses paths leaving `stage`.
pub(super) fn unpack(part: &Path, stage: &Path, no_space: &str) -> Result<(), String> {
    fs::create_dir_all(stage).map_err(|e| e.to_string())?;
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
    let tar = brigadier_frames::spawn::windowless(Path::new(&root).join(r"System32\tar.exe"))
        .arg("-xf")
        .arg(part)
        .arg("-C")
        .arg(stage)
        .output();
    match tar {
        Ok(o) if o.status.success() => Ok(()),
        Ok(o) if String::from_utf8_lossy(&o.stderr).contains("space") => Err(no_space.into()),
        _ => Err("Couldn't unpack Brigadier Computer Use. Try again.".into()),
    }
}

/// The folder, `<data>\computer\<folder>\APP`, holds exactly the pinned files, each with its pinned
/// sha256, and nothing else: no link or junction anywhere from `computer` down, no extra file a
/// program there could load, and each file read is the one at its own path there.
pub(super) fn verify(app: &Path, pin: &Pin) -> Result<(), String> {
    let folder = app.parent().ok_or(MISMATCH)?;
    let computer = folder.parent().ok_or(MISMATCH)?;
    if ![computer, folder, app].iter().all(|p| plain_dir(p)) {
        return Err(MISMATCH.into());
    }
    let mut found = vec![];
    walk(app, "", &mut found).ok_or(MISMATCH)?;
    found.sort();
    let same = found.len() == pin.len() && found.iter().zip(pin).all(|(f, (p, _))| f == p);
    if !same {
        return Err(MISMATCH.into());
    }
    // Where each file must truly be: `computer`'s real path, then the names known here.
    let real = brigadier_frames::canonical(computer).map_err(|_| MISMATCH)?;
    let real = real.join(folder.file_name().ok_or(MISMATCH)?).join(APP);
    for (path, sha) in pin {
        let at = real.join(path.replace('/', "\\"));
        if sha256(&app.join(path), &at).as_deref() != Some(sha.as_str()) {
            return Err(MISMATCH.into());
        }
    }
    Ok(())
}

/// No reparse point: a symlink, a junction or a mount point.
fn plain(meta: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
    meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
}

fn plain_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_dir() && plain(&m))
}

/// The cache can be absent on first use, but if present it must be a plain directory.
pub(super) fn cache_root(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() && plain(&m) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        _ => Err(MISMATCH.into()),
    }
}

fn walk(dir: &Path, at: &str, found: &mut Vec<String>) -> Option<()> {
    for entry in fs::read_dir(dir).ok()? {
        let entry = entry.ok()?;
        let name = format!("{at}{}", entry.file_name().to_str()?);
        let meta = fs::symlink_metadata(entry.path()).ok()?;
        if !plain(&meta) {
            return None;
        } else if meta.is_dir() {
            walk(&entry.path(), &format!("{name}/"), found)?;
        } else if meta.is_file() {
            found.push(name);
        } else {
            return None;
        }
    }
    Some(())
}

/// The file at `path`, read only when the file opened is truly at `at`.
fn sha256(path: &Path, at: &Path) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
    if !final_path(&file)?.eq_ignore_ascii_case(at.to_str()?) {
        return None;
    }
    let mut hash = Sha256::new();
    let mut buf = vec![0; 1 << 16];
    loop {
        match file.read(&mut buf).ok()? {
            0 => break,
            n => hash.update(&buf[..n]),
        }
    }
    Some(hash.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// Where an open file truly is, as Windows resolved it: no `\?\`.
fn final_path(file: &fs::File) -> Option<String> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::GetFinalPathNameByHandleW;
    let mut buf = vec![0u16; 32768];
    let handle = file.as_raw_handle();
    let n = unsafe { GetFinalPathNameByHandleW(handle, buf.as_mut_ptr(), buf.len() as u32, 0) };
    let n = usize::try_from(n)
        .ok()
        .filter(|n| *n > 0 && *n < buf.len())?;
    Some(brigadier_frames::plain(
        &String::from_utf16(&buf[..n]).ok()?,
    ))
}
