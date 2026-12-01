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

pub(super) const APP: &str = "Brigadier Computer Use";
pub(super) const OFFLINE: &str =
    "Couldn't download Brigadier Computer Use. Check that this computer is online, then try again.";
/// The helper's exe in APP, which the daemon starts.
pub(super) const HELPER: &str = "brigadier-computer.exe";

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

/// The folder holds exactly the pinned files, each with its pinned sha256, and nothing else: no
/// link, no extra file a program there could load.
pub(super) fn verify(app: &Path, pin: &Pin) -> Result<(), String> {
    let mut found = vec![];
    walk(app, "", &mut found).ok_or(MISMATCH)?;
    found.sort();
    let same = found.len() == pin.len() && found.iter().zip(pin).all(|(f, (p, _))| f == p);
    if !same {
        return Err(MISMATCH.into());
    }
    for (path, sha) in pin {
        if sha256(&app.join(path)).as_deref() != Some(sha.as_str()) {
            return Err(MISMATCH.into());
        }
    }
    Ok(())
}

fn walk(dir: &Path, at: &str, found: &mut Vec<String>) -> Option<()> {
    for entry in fs::read_dir(dir).ok()? {
        let entry = entry.ok()?;
        let name = format!("{at}{}", entry.file_name().to_str()?);
        let kind = entry.file_type().ok()?;
        if kind.is_symlink() {
            return None;
        } else if kind.is_dir() {
            walk(&entry.path(), &format!("{name}/"), found)?;
        } else {
            found.push(name);
        }
    }
    Some(())
}

fn sha256(path: &Path) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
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
