//! All hard-link names share one recovery record; completed external edits always win.

use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, Write};
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize)]
struct Pending {
    before: String,
    after: String,
    toml: bool,
}

fn backup(data: &Path, file: &File) -> io::Result<PathBuf> {
    let (volume, index) = crate::os::open_id(file)
        .ok_or_else(|| io::Error::other("Can't identify the linked settings file"))?;
    Ok(data
        .join("trust-recovery")
        .join(format!("{volume:x}-{index:x}.json")))
}

pub fn read(data: &Path, file: &Path) -> io::Result<String> {
    let _lock = crate::projects::lock(data, "trust.lock")?;
    recover(data, file)?;
    fs::read_to_string(file)
}

pub fn write(data: &Path, file: &Path, temp: &Path, toml: bool) -> io::Result<()> {
    recover(data, file)?;
    let mut out = OpenOptions::new().read(true).write(true).open(file)?;
    let backup = backup(data, &out)?;
    let mut before = String::new();
    out.read_to_string(&mut before)?;
    let pending = Pending {
        before,
        after: fs::read_to_string(temp)?,
        toml,
    };
    let saved = super::file::temp(&backup, &serde_json::to_string(&pending)?)?;
    fs::rename(&saved, &backup).inspect_err(|_| drop(fs::remove_file(&saved)))?;
    fs::remove_file(temp)?;
    if let Err(error) = replace(&mut out, pending.after.as_bytes()) {
        replace(&mut out, pending.before.as_bytes()).map_err(|restore| {
            io::Error::other(format!(
                "{}: {error}; recovery failed: {restore}; copy kept at {}",
                file.display(),
                backup.display()
            ))
        })?;
        fs::remove_file(backup)?;
        return Err(error);
    }
    fs::remove_file(backup)
}

pub fn recover(data: &Path, file: &Path) -> io::Result<()> {
    let mut input = match File::open(file) {
        Ok(input) => input,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    let backup = backup(data, &input)?;
    match fs::read(&backup) {
        Ok(bytes) => {
            let pending: Pending = serde_json::from_slice(&bytes)?;
            let mut now = vec![];
            input.read_to_end(&mut now)?;
            let after = pending.after.as_bytes();
            let before = pending.before.as_bytes();
            let restore = now != after
                && (partial(&now, after, pending.toml)
                    || (now.len() < before.len() && before.starts_with(&now)));
            if restore {
                let mut out = OpenOptions::new().write(true).open(file)?;
                replace(&mut out, before)?;
            }
            if now == after || restore {
                fs::remove_file(backup)?;
            } else {
                keep(file, &backup)?;
            }
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    // Older builds saved only the intended contents beside the alias used for the write.
    let mut legacy = file.as_os_str().to_owned();
    legacy.push(".brigadier-backup");
    let legacy = PathBuf::from(legacy);
    match fs::read(&legacy) {
        Ok(after) => {
            let now = fs::read(file)?;
            if partial(&now, &after, true) && partial(&now, &after, false) {
                let mut out = OpenOptions::new().write(true).open(file)?;
                replace(&mut out, &after)?;
            } else if now != after {
                return keep(file, &legacy);
            }
            fs::remove_file(legacy)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

fn keep(file: &Path, backup: &Path) -> io::Result<()> {
    let kept = backup.with_added_extension(format!("{}.kept", brigadier_frames::system::uuid()));
    fs::rename(backup, &kept)?;
    eprintln!(
        "brigadier: ambiguous settings recovery for {}; keeping {}",
        file.display(),
        kept.display()
    );
    Ok(())
}

fn partial(now: &[u8], after: &[u8], toml: bool) -> bool {
    now != after
        && (now.is_empty()
            || (now.len() < after.len() && after.starts_with(now))
            || std::str::from_utf8(now)
                .ok()
                .and_then(|text| super::doc::parse(Some(text), toml).ok())
                .is_none())
}

fn replace(out: &mut File, text: &[u8]) -> io::Result<()> {
    // With the recovery record synced first, every interrupted write is a prefix, never a mix.
    out.set_len(0)?;
    out.rewind()?;
    out.write_all(text)?;
    out.sync_all()
}
