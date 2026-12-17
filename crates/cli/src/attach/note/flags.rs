//! Safe sequential flag parsing for `note` commands and cached symlink verification for `own_notes`.

use brigadier_core::check_id;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};
use std::{fs, io};

const OWN_TTL: Duration = Duration::from_secs(2);
const OWN_CAP: usize = 256;

/// Parsed flags from the flag tail of a `note` command (strictly after positional arguments).
pub(super) struct Flags<'a> {
    bools: Vec<&'a str>,
    values: Vec<(&'a str, &'a str)>,
}

impl<'a> Flags<'a> {
    /// Parses `args`: skips `"note" <owner> <verb> <positionals...>` when called with a full command,
    /// or parses `args` directly when called with a bare flag slice (e.g. `["--project", p]`).
    pub(super) fn parse(args: &'a [String]) -> io::Result<Self> {
        let slice = if args.first().map(String::as_str) == Some("note") {
            let verb = args
                .get(2)
                .map(String::as_str)
                .ok_or_else(|| io::Error::other(crate::USAGE))?;
            let start = 3 + positional_count(verb).ok_or_else(|| io::Error::other(crate::USAGE))?;
            if args.len() < start {
                return Err(io::Error::other(crate::USAGE));
            }
            &args[start..]
        } else {
            args
        };
        let (mut bools, mut values, mut i) = (vec![], vec![], 0);
        while i < slice.len() {
            let token = slice[i].as_str();
            match token {
                "--here" | "--first" | "--open" | "--new" => {
                    bools.push(token);
                    i += 1;
                }
                "--project" | "--q" | "--base" | "--from" | "--path" | "--data" | "--backend"
                | "--model" | "--effort" => {
                    let val = slice
                        .get(i + 1)
                        .map(String::as_str)
                        .ok_or_else(|| io::Error::other(crate::USAGE))?;
                    values.push((token, val));
                    i += 2;
                }
                _ => return Err(io::Error::other(crate::USAGE)),
            }
        }
        Ok(Self { bools, values })
    }

    pub(super) fn has(&self, name: &str) -> bool {
        self.bools.contains(&name)
    }

    pub(super) fn get(&self, name: &str) -> Option<&'a str> {
        self.values
            .iter()
            .find(|(k, _)| *k == name)
            .map(|(_, v)| *v)
    }
}

/// Fixed positional argument count after `note <owner> <verb>`.
pub(super) fn positional_count(verb: &str) -> Option<usize> {
    match verb {
        "list" | "chats" => Some(0),
        "read" | "delete" => Some(1),
        "pin" | "rename" | "move" | "image" | "chat" => Some(2),
        "write" => Some(3),
        _ => None,
    }
}

/// Returns the single target note id when `args` is a single-note verb (`read`, `write`, etc.).
pub(super) fn target_note(args: &[String]) -> Option<&str> {
    if args.first().map(String::as_str) != Some("note") {
        return None;
    }
    match args.get(2).map(String::as_str)? {
        "read" | "write" | "delete" | "pin" | "rename" | "image" | "chat" => args
            .get(3)
            .map(String::as_str)
            .filter(|n| check_id(n).is_ok()),
        _ => None,
    }
}

type OwnCache = HashMap<PathBuf, (Instant, Option<SystemTime>)>;
static OWN_CACHE: OnceLock<Mutex<OwnCache>> = OnceLock::new();

fn own_cache() -> &'static Mutex<OwnCache> {
    OWN_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn is_link(p: &Path) -> bool {
    fs::symlink_metadata(p).is_ok_and(|m| m.is_symlink())
}

fn within(d: &Path) -> Option<Vec<PathBuf>> {
    match fs::read_dir(d) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Some(vec![]),
        listed => listed.ok()?.map(|e| e.map(|e| e.path()).ok()).collect(),
    }
}

/// Verifies `dir` has no symlinks from `data` down to it, and either checks only `single_note`'s
/// paths or verifies the full directory (short-TTL cached by mtime to avoid scanning every `.images/`
/// dir on every 256 KiB image chunk).
pub(super) fn dir_safe(data: &Path, dir: &Path, single_note: Option<&str>) -> bool {
    let mut at = data.to_path_buf();
    let Ok(down) = dir.strip_prefix(data) else {
        return false;
    };
    if down.components().any(|c| (at.push(c), is_link(&at)).1) {
        return false;
    }
    if let Some(note) = single_note {
        let images = dir.join(format!("{note}.images"));
        for p in [
            dir.join(format!("{note}.md")),
            dir.join(format!("{note}.chat")),
            dir.join(".pins"),
            dir.join(".lock"),
            images.clone(),
        ] {
            if is_link(&p) {
                return false;
            }
        }
        if images.is_dir()
            && !within(&images).is_some_and(|entries| !entries.iter().any(|q| is_link(q)))
        {
            return false;
        }
        return true;
    }
    let meta = match fs::symlink_metadata(dir) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return true,
        Ok(m) if !m.is_symlink() => m,
        _ => return false,
    };
    let mtime = meta.modified().ok();
    if let Ok(cache) = own_cache().lock()
        && let Some((at_time, cached_mtime)) = cache.get(dir)
        && *cached_mtime == mtime
        && at_time.elapsed() < OWN_TTL
    {
        return true;
    }
    let Some(entries) = within(dir) else {
        return false;
    };
    for p in entries {
        if is_link(&p)
            || (p.is_dir() && !within(&p).is_some_and(|sub| !sub.iter().any(|q| is_link(q))))
        {
            if let Ok(mut cache) = own_cache().lock() {
                cache.remove(dir);
            }
            return false;
        }
    }
    if let Ok(mut cache) = own_cache().lock() {
        if cache.len() >= OWN_CAP {
            cache.retain(|_, (t, _)| t.elapsed() < OWN_TTL);
            if cache.len() >= OWN_CAP {
                cache.clear();
            }
        }
        cache.insert(dir.to_path_buf(), (Instant::now(), mtime));
    }
    true
}
