//! Where the owner's captures go: a chat's own `simulator` folder, deleted with it, when taken in
//! its Simulators tab; else the captures cache, swept after a day. Nothing lands on the Desktop
//! till the owner saves it there (app/main/captures.ts).

use super::super::super::{helper, simctl};
use super::part;
use serde_json::{Value, json};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// `req`'s `chat`'s folder, else the cache.
pub(in crate::sim) fn folder(data: &Path, req: &Value) -> PathBuf {
    let plain = |c: &&str| {
        let ok = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
        (1..=128).contains(&c.len()) && !c.starts_with('-') && c.chars().all(ok)
    };
    let chat = (req["chat"].as_str().filter(plain))
        .filter(|c| !c.starts_with("setup-") && !c.starts_with("term-"));
    chat.and_then(|c| brigadier_core::mkdir_in(data, c, "simulator").ok())
        .unwrap_or_else(|| cache(data))
}

/// The captures cache, its day-old captures gone.
pub(in crate::sim) fn cache(data: &Path) -> PathBuf {
    let dir = data.join("sim-records/captures");
    let _ = fs::create_dir_all(&dir);
    let old = SystemTime::now() - Duration::from_secs(86_400);
    for e in fs::read_dir(&dir).into_iter().flatten().flatten() {
        if e.metadata()
            .and_then(|m| m.modified())
            .is_ok_and(|t| t < old)
        {
            let _ = fs::remove_file(e.path());
        }
    }
    dir
}

/// The owner's screenshot of `d`: the helper's live picture at full size (`target`), else `slow`'s
/// (simctl's or adb's), placed in `req`'s folder.
pub(in crate::sim) fn screenshot(
    data: &Path,
    d: &simctl::Device,
    req: &Value,
    target: Result<Value, String>,
    slow: impl FnOnce(&str) -> Result<(), String>,
) -> Result<Value, String> {
    let part = part(data, &d.udid, "png");
    let at = part.to_string_lossy().to_string();
    let fast = target.and_then(|mut call| {
        (call["op"], call["path"]) = ("screenshot".into(), at.clone().into());
        helper::call(data, &|| true, call, Duration::from_secs(10))
    });
    let made = (fast.map(drop).or_else(|_| slow(&at)))
        .and_then(|()| place(&part, "Screenshot", &d.name, &folder(data, req)));
    let _ = fs::remove_file(&part);
    Ok(json!({"path": made?}))
}

/// Links finished `part` into `dir` whole, at a free name as Device Hub names its captures:
/// "<kind> <device> <dd-MM-yyyy> at <HH.mm.ss>[ <n>].<ext>".
pub(super) fn place(part: &Path, kind: &str, name: &str, dir: &Path) -> Result<PathBuf, String> {
    let ext = part.extension().unwrap_or_default().to_string_lossy();
    let stamp = stamp();
    let clean = name.replace(|c: char| !c.is_alphanumeric() && !" .()".contains(c), "-");
    let _ = fs::create_dir_all(dir);
    for n in 1u32.. {
        let to = match n {
            1 => dir.join(format!("{kind} {clean} {stamp}.{ext}")),
            n => dir.join(format!("{kind} {clean} {stamp} {n}.{ext}")),
        };
        match fs::hard_link(part, &to) {
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Ok(()) => {}
            // Another volume.
            Err(_) if !to.exists() => {
                moved(part, &to).map_err(|e| format!("Couldn't save it: {e}"))?
            }
            Err(_) => continue,
        }
        let _ = fs::remove_file(part);
        return Ok(to);
    }
    unreachable!()
}

/// `from` moved to `to` whole: renamed, or from another volume copied in hidden beside it, then
/// renamed in, so a half copy never shows.
pub(super) fn moved(from: &Path, to: &Path) -> std::io::Result<()> {
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    let name = to.file_name().unwrap_or_default().to_string_lossy();
    let hidden = to.with_file_name(format!(".{name}.part"));
    let done = fs::copy(from, &hidden).and_then(|_| fs::rename(&hidden, to));
    let _ = fs::remove_file(&hidden);
    done?;
    let _ = fs::remove_file(from);
    Ok(())
}

/// Now in local time, as "dd-MM-yyyy at HH.mm.ss".
fn stamp() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    let t = brigadier_core::os::local_time(secs as i64);
    let (y, mo, d) = (t.tm_year + 1900, t.tm_mon + 1, t.tm_mday);
    let (h, mi, s) = (t.tm_hour, t.tm_min, t.tm_sec);
    format!("{d:02}-{mo:02}-{y} at {h:02}.{mi:02}.{s:02}")
}
