//! One clean-up of the empty chats the sign-in check once left in agy's own folders, one a minute.
//! It removes files only: agy drops the summary rows of missing empty chats itself at its next start
//! (1.6.4), and neither its list nor its search shows a chat without a step.

use super::worker;
use crate::{account, adapters::own_home};
use brigadier_frames::{canonical, log::now_ms, system::home_path};
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use std::fs;
use std::io::ErrorKind::NotFound;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// How long a chat must lie unchanged to be a leftover, in ms.
const DAY: u64 = 24 * 60 * 60 * 1000;
/// The rest after each chat, so the computer stays smooth.
const REST: Duration = Duration::from_millis(10);

/// Goes over the chats once now and once a day after the first pass, when the last ones from before
/// it are old enough, then never again. A stop goes on at the next start.
pub(super) fn start(data: PathBuf, stop: &'static AtomicBool) {
    std::thread::spawn(move || {
        let mark = data.join("antigravity-leftovers.json");
        let first = match fs::read(&mark) {
            Ok(b) => {
                let saved: Value = serde_json::from_slice(&b).unwrap_or_default();
                match saved["first"].as_u64() {
                    Some(first) if saved["done"] != true => first,
                    _ => return,
                }
            }
            Err(e) if e.kind() == NotFound => {
                let now = now_ms();
                // Unsaved, a later start would take chats made since for older ones.
                if save(&mark, &json!({"first": now})).is_err() {
                    return;
                }
                now
            }
            Err(_) => return,
        };
        loop {
            let now = now_ms();
            let before = UNIX_EPOCH + Duration::from_millis(first.min(now.saturating_sub(DAY)));
            let mut whole = true;
            for app in apps(&data) {
                whole &= sweep(&app, &data, before, stop);
            }
            if stop.load(Ordering::Relaxed) {
                return;
            }
            if now >= first + DAY {
                // What couldn't be reached or removed waits for the next start.
                if whole {
                    let _ = save(&mark, &json!({"first": first, "done": true}));
                }
                return;
            }
            let left = (first + DAY).saturating_sub(now_ms());
            std::thread::sleep(Duration::from_millis(left + 1000));
        }
    });
}

fn save(mark: &Path, v: &Value) -> std::io::Result<()> {
    crate::write_atomic(mark, v.to_string().as_bytes())
}

/// The agy folders the check wrote in: the computer's login's and each added account's. A test
/// copy's are only those really inside its own data folder, whatever `GEMINI_HOME` it was passed.
fn apps(data: &Path) -> Vec<PathBuf> {
    let own = Some(own_home(".gemini")).filter(|h| h.symlink_metadata().is_ok());
    let slots = fs::read_dir(data.join("accounts"));
    let slots = (slots.into_iter().flatten().flatten().map(|e| e.path())).filter(|p| p.is_dir());
    let linked = account::linked_homes(data, "antigravity");
    let real = data == crate::default_data_dir();
    let inside = |app: &Path| {
        let (chats, data) = (canonical(app.join("conversations")), canonical(data));
        chats.is_ok_and(|c| data.is_ok_and(|d| c.starts_with(d)))
    };
    (own.into_iter().map(|h| h.join("antigravity-cli")))
        .chain((slots.chain(linked)).map(|h| h.join("antigravity-acp")))
        .filter(|app| real || inside(app))
        .collect()
}

/// Whether every chat could be looked at, and each leftover removed.
fn sweep(app: &Path, data: &Path, before: SystemTime, stop: &AtomicBool) -> bool {
    eprintln!("empty chats: looking in {}", app.display());
    let both = |p: PathBuf| [canonical(&p).unwrap_or_else(|_| p.clone()), p];
    let (homes, sessions) = (both(home_path("")), both(data.join("sessions")));
    let ours = |p: &PathBuf| homes.contains(p) || sessions.iter().any(|s| p.starts_with(s));
    let chats = match fs::read_dir(app.join("conversations")) {
        Ok(chats) => chats,
        // None were made, unless the whole home is away, as on a drive that's unplugged.
        Err(e) => return e.kind() == NotFound && app.parent().is_some_and(Path::is_dir),
    };
    let (mut removed, mut whole) = (0, true);
    for e in chats {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        let Ok(e) = e else {
            whole = false;
            continue;
        };
        let name = e.file_name();
        let Some(id) = name.to_str().and_then(|n| n.strip_suffix(".db")) else {
            continue;
        };
        if e.path().symlink_metadata().is_err() {
            whole = false;
        } else if leftover(app, id, before, ours) == Some(true) {
            match fs::remove_file(e.path()) {
                Ok(()) => {
                    worker::remove(app, id);
                    removed += 1;
                }
                Err(_) => whole = false,
            }
        }
        std::thread::sleep(REST);
    }
    eprintln!("empty chats: removed {removed} from {}", app.display());
    whole
}

/// Whether chat `id` has no message, no file and no change since `before`, and was opened in a
/// folder that's `ours`. None: it can't be told, so it stays.
fn leftover(
    app: &Path,
    id: &str,
    before: SystemTime,
    ours: impl Fn(&PathBuf) -> bool,
) -> Option<bool> {
    if !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return None;
    }
    let db = app.join("conversations").join(format!("{id}.db"));
    for side in ["", "-wal", "-shm", "-journal"] {
        match fs::symlink_metadata(db.with_file_name(format!("{id}.db{side}"))) {
            Ok(m) => {
                let unsaved = matches!(side, "-wal" | "-journal") && m.len() > 0;
                if !m.is_file() || unsaved || m.modified().ok()? >= before {
                    return Some(false);
                }
            }
            Err(e) if e.kind() == NotFound && !side.is_empty() => {}
            Err(_) => return None,
        }
    }
    if !bare(&app.join("brain").join(id)) {
        return Some(false);
    }
    // Immutable: reading takes no lock and leaves no file beside it.
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI;
    let c = Connection::open_with_flags(uri(&db)?, flags).ok()?;
    let sql =
        "SELECT EXISTS(SELECT 1 FROM steps), data FROM trajectory_metadata_blob WHERE id = 'main'";
    let (steps, about): (bool, Vec<u8>) =
        c.query_row(sql, [], |r| Ok((r.get(0)?, r.get(1)?))).ok()?;
    let folders = folders(&about)?;
    Some(!steps && !folders.is_empty() && folders.iter().all(ours))
}

/// Whether `dir` holds nothing but folders, or isn't there.
fn bare(dir: &Path) -> bool {
    match fs::read_dir(dir) {
        Ok(mut all) => {
            all.all(|e| e.is_ok_and(|e| e.file_type().is_ok_and(|t| t.is_dir()) && bare(&e.path())))
        }
        Err(e) => e.kind() == NotFound,
    }
}

fn uri(db: &Path) -> Option<String> {
    let path = match cfg!(windows) {
        true => format!("/{}", db.to_str()?.replace('\\', "/")),
        false => db.to_str()?.into(),
    };
    let safe = |b: u8| b.is_ascii_alphanumeric() || b"/:._-".contains(&b);
    let path: String = (path.bytes())
        .map(|b| match safe(b) {
            true => char::from(b).to_string(),
            false => format!("%{b:02X}"),
        })
        .collect();
    Some(format!("file://{path}?immutable=1"))
}

/// Every folder a chat's metadata (protobuf) says it was opened in: field 1's own field 1, and 7.
fn folders(about: &[u8]) -> Option<Vec<PathBuf>> {
    let mut all = vec![];
    for (n, v) in fields(about)? {
        match n {
            1 => all.extend((fields(v)?.into_iter()).filter_map(|(n, v)| (n == 1).then_some(v))),
            7 => all.push(v),
            _ => {}
        }
    }
    all.into_iter().map(folder).collect()
}

/// The folder a `file://` address names; None for any other, or one with a `..`.
fn folder(address: &[u8]) -> Option<PathBuf> {
    let mut rest = address.strip_prefix(b"file://")?;
    let mut path = vec![];
    while let Some((&b, tail)) = rest.split_first() {
        rest = tail;
        path.push(match b {
            b'%' => {
                let hex = std::str::from_utf8(rest.get(..2)?).ok()?;
                rest = &rest[2..];
                u8::from_str_radix(hex, 16).ok()?
            }
            b => b,
        });
    }
    let path = String::from_utf8(path).ok()?;
    // Windows: `/C:/Users/…`.
    let path = PathBuf::from(match cfg!(windows) {
        true => path.trim_start_matches('/'),
        false => &path,
    });
    (!path.components().any(|c| c == Component::ParentDir)).then_some(path)
}

/// A protobuf message's fields that hold bytes, by number; None where it doesn't read as one.
fn fields(mut b: &[u8]) -> Option<Vec<(u64, &[u8])>> {
    let mut all = vec![];
    while !b.is_empty() {
        let key = varint(&mut b)?;
        let len = match key & 7 {
            0 => {
                varint(&mut b)?;
                continue;
            }
            1 => 8,
            2 => usize::try_from(varint(&mut b)?).ok()?,
            5 => 4,
            _ => return None,
        };
        let (v, rest) = b.split_at_checked(len)?;
        b = rest;
        if key & 7 == 2 {
            all.push((key >> 3, v));
        }
    }
    Some(all)
}

fn varint(b: &mut &[u8]) -> Option<u64> {
    let mut n = 0;
    for shift in (0..64).step_by(7) {
        let (&x, rest) = b.split_first()?;
        *b = rest;
        n |= u64::from(x & 127) << shift;
        if x < 128 {
            return Some(n);
        }
    }
    None
}
