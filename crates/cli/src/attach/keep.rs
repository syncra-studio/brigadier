//! `attach <id> keep <name> --data BASE64`: a reply's code, to open in a tab. Kept beside the
//! pictures `view` copies, so it goes with the session; the same code again is the same file.

use super::{HOME_DRAFT, arg, flag, too_large};
use brigadier_core::{self as core, message::MAX_BYTES};
use serde_json::{Value, json};
use std::hash::{Hash, Hasher};
use std::path::Path;
use std::{fs, io};

/// A file's own name in what was asked, never a path or a hidden file.
pub fn name_in(asked: &str) -> io::Result<&str> {
    (Path::new(asked).file_name())
        .and_then(|n| n.to_str())
        .filter(|n| !n.starts_with('.'))
        .ok_or_else(|| io::Error::other("This file has no name to keep it by."))
}

pub fn run(data: &Path, args: &[String], device: Option<&str>) -> io::Result<Value> {
    let owner = arg(args, 1)?;
    if device.is_some() || owner == HOME_DRAFT {
        return Err(io::Error::other("Only a session on this Mac keeps code."));
    }
    let name = name_in(arg(args, 3)?)?;
    let bytes = flag(args, "--data")
        .and_then(brigadier_frames::unbase64)
        .ok_or_else(|| io::Error::other(crate::USAGE))?;
    if bytes.len() as u64 > MAX_BYTES {
        return Ok(too_large());
    }
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    (name, &bytes).hash(&mut hash);
    let id = format!("c{:016x}", hash.finish());
    let folder = core::session_dir(data, owner).join("viewed").join(&id);
    fs::create_dir_all(&folder)?;
    core::write_atomic(&folder.join(name), &bytes)?;
    Ok(json!({"ok": true, "id": id}))
}
