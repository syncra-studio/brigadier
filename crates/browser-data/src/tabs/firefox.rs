//! Firefox's open tabs, from its session file, and Zen's own beside it with its essentials, spaces and
//! folders.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde_json::Value;

use super::{add, window};
use crate::sqlite::io_error;
use crate::{Error, OpenTab, Readout};

/// Where Firefox looks for the last session, in its order: closed properly, running or crashed, that
/// one's backup, and the one before while it starts.
const SESSIONS: [&str; 4] = [
    "sessionstore.jsonlz4",
    "sessionstore-backups/recovery.jsonlz4",
    "sessionstore-backups/recovery.baklz4",
    "sessionstore-backups/previous.jsonlz4",
];
/// More than any real session takes once unpacked.
const LARGEST: usize = 1 << 29;

pub(super) fn read(dir: &Path) -> Result<Readout<OpenTab>, Error> {
    let zen = match read_mozlz4(&dir.join("zen-sessions.jsonlz4"), "Firefox's session file") {
        Ok(zen) => Some(zen),
        Err(Error::NotFound(_)) => None,
        Err(err) => return Err(err),
    };
    let session = SESSIONS
        .iter()
        .map(|name| read_mozlz4(&dir.join(name), "Firefox's session file"))
        .reduce(|best, next| match (best, next) {
            // One that is there but broken says more than one that isn't.
            (Err(Error::NotFound(_)), next) => next,
            (Err(_), Ok(next)) => Ok(next),
            (best, _) => best,
        });
    let session = match session {
        Some(Ok(session)) => session,
        Some(Err(err)) if zen.is_none() => return Err(err),
        _ => Value::Null,
    };

    let windows = session["windows"].as_array().map_or(&[][..], Vec::as_slice);
    let mut out = Readout::default();
    // Zen keeps each of its tabs in both files.
    let mut seen = HashSet::new();
    if let Some(zen) = &zen {
        collect(zen, "", &mut seen, &mut out);
    }
    for (index, each) in windows.iter().enumerate() {
        collect(each, &window(index, windows.len()), &mut seen, &mut out);
    }
    Ok(out)
}

fn collect<'a>(
    window: &'a Value,
    name: &str,
    seen: &mut HashSet<&'a str>,
    out: &mut Readout<OpenTab>,
) {
    let list = |key: &str| window[key].as_array().map_or(&[][..], Vec::as_slice);
    let by = |key: &str, all: &'a [Value]| -> HashMap<&'a str, &'a Value> {
        all.iter()
            .filter_map(|it| Some((it[key].as_str()?, it)))
            .collect()
    };
    let spaces = by("uuid", list("spaces"));
    let mut folders = by("id", list("groups"));
    folders.extend(by("id", list("folders")));

    let mut tabs: Vec<&'a Value> = list("tabs").iter().collect();
    tabs.sort_by_key(|tab| tab["zenEssential"] != true);
    for tab in tabs {
        if tab["zenSyncId"].as_str().is_some_and(|id| !seen.insert(id)) {
            continue;
        }
        let entries = tab["entries"].as_array().map_or(&[][..], Vec::as_slice);
        // Counted from one.
        let at = tab["index"]
            .as_u64()
            .and_then(|at| usize::try_from(at).ok());
        let shown = at.and_then(|at| entries.get(at.checked_sub(1)?));
        // Nothing opened in it yet.
        let Some(entry) = shown.or(entries.last()) else {
            continue;
        };

        let mut path = Vec::new();
        let mut folder = tab["groupId"].as_str().and_then(|id| folders.get(id));
        // A folder in itself would never end.
        while let Some(it) = folder.filter(|_| path.len() < folders.len()) {
            path.push(it["name"].as_str().unwrap_or_default());
            folder = it["parentId"].as_str().and_then(|id| folders.get(id));
        }
        let loose = path.iter().all(|name| name.is_empty());
        let space = tab["zenWorkspace"].as_str().and_then(|id| spaces.get(id));
        path.push(
            space
                .and_then(|space| space["name"].as_str())
                .unwrap_or(name),
        );
        path.reverse();
        let essential = tab["zenEssential"] == true;
        let text = |key: &str| entry[key].as_str().unwrap_or_default();
        let pinned = essential || (tab["pinned"] == true && loose);
        add(out, text("title"), text("url"), &path, pinned);
    }
}

pub(crate) fn read_mozlz4(path: &Path, what: &str) -> Result<Value, Error> {
    let bytes = std::fs::read(path).map_err(|err| io_error(path, err))?;
    unpack(&bytes)
        .and_then(|json| serde_json::from_slice(&json).ok())
        .ok_or_else(|| Error::Format(what.to_owned()))
}

/// Unpacks Mozilla's `mozLz40`: how long it is unpacked, then one LZ4 block. `None` when it is broken.
fn unpack(data: &[u8]) -> Option<Vec<u8>> {
    let (size, mut rest) = data.strip_prefix(b"mozLz40\0")?.split_first_chunk::<4>()?;
    let size = usize::try_from(u32::from_le_bytes(*size)).ok()?;
    if size > LARGEST {
        return None;
    }
    let mut out = Vec::with_capacity(size);
    while let Some((&token, after)) = rest.split_first() {
        rest = after;
        let plain = length(token >> 4, &mut rest)?;
        let (bytes, after) = rest.split_at_checked(plain)?;
        out.extend_from_slice(bytes);
        // The last part ends with its plain bytes.
        let Some((back, after)) = after.split_first_chunk::<2>() else {
            break;
        };
        rest = after;
        let copied = length(token & 15, &mut rest)?.checked_add(4)?;
        let back = usize::from(u16::from_le_bytes(*back));
        let from = out.len().checked_sub(back).filter(|_| back > 0)?;
        if out.len().checked_add(copied)? > size {
            return None;
        }
        // Byte by byte, as it may run on into what it is writing.
        for at in from..from + copied {
            out.push(out[at]);
        }
    }
    (out.len() == size).then_some(out)
}

/// A length whose first part is `start`, carried on in the bytes after while they are full.
fn length(start: u8, rest: &mut &[u8]) -> Option<usize> {
    let mut length = usize::from(start);
    if start == 15 {
        loop {
            let (&more, after) = rest.split_first()?;
            *rest = after;
            length = length.checked_add(more.into())?;
            if more != 255 {
                break;
            }
        }
    }
    Some(length)
}
