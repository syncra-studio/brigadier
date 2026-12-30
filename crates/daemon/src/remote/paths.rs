//! What names a Mac path (remote design §4.1 "The parts rule" and "Paths outside the project";
//! D57): a message's parts, the folders the phone's file browser lists (`browse`), and power (e)'s
//! check of any path outside the project, which is signed only as its own resolved form
//! [beat-competitors D51]. Every paired phone has the power [D55].

use super::allow::{Ctx, Fail, REFUSED, json_of, plain};
use super::{devices, powers};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// Power (e)'s path named other than as its resolved form; the answer carries that form.
pub(super) const NOT_CANONICAL: &str = "not_canonical";
/// What divides a path in a file's name: on Windows `\\` too, and `:` names a file's hidden stream.
pub(super) const CUTS: &[char] = if cfg!(windows) {
    &['/', '\\', ':']
} else {
    &['/']
};
/// Proposed: the most entries one `browse` lists.
const ENTRIES: usize = 2000;

/// `path` resolved with its links followed, for a paired device (checked before the path is touched), and
/// never in the data folder but for `own` (the session's checkout): the Mac's drafts, the devices'
/// records and its pairing keys are there.
fn resolve(cx: &Ctx, path: &Path, own: Option<PathBuf>) -> Result<PathBuf, Fail> {
    devices::find(cx.data, cx.device).ok_or(REFUSED)?;
    let real = brigadier_frames::canonical(path).map_err(|_| REFUSED)?;
    // A verbatim `\\?\C:\data.` resolves as typed, but its plain form `C:\data.` is `C:\data`.
    let again = brigadier_frames::canonical(&real).map_err(|_| REFUSED)?;
    let data = brigadier_frames::canonical(cx.data).map_err(|_| REFUSED)?;
    if again.as_os_str() != real.as_os_str()
        || in_dir(&real, &data) && !own.is_some_and(|c| real.starts_with(c))
    {
        return Err(REFUSED);
    }
    Ok(real)
}

/// Whether `path` is `dir` or in it, also by another name for it (a share's, a firmlink's): by the
/// file itself, and taken as in it wherever that can't be told.
fn in_dir(path: &Path, dir: &Path) -> bool {
    let Some(dir_id) = id(dir) else {
        return true;
    };
    path.starts_with(dir)
        || path
            .ancestors()
            .any(|a| id(a).is_none_or(|it| it == dir_id))
}

/// A file's identity: its device and inode.
#[cfg(unix)]
fn id(path: &Path) -> Option<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata(path).ok().map(|m| (m.dev(), m.ino()))
}

/// A file's identity: its volume's serial number and its index there (std's own is unstable).
#[cfg(windows)]
fn id(path: &Path) -> Option<(u64, u64)> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS, GetFileInformationByHandle,
    };
    // No access asked, as std's `metadata`; a folder opens only with backup semantics.
    let file = (std::fs::OpenOptions::new().access_mode(0))
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)
        .ok()?;
    // SAFETY: a plain-data struct, filled by the call on a handle open for its length.
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    let ok = unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } != 0;
    let index = (info.nFileIndexHigh as u64) << 32 | info.nFileIndexLow as u64;
    ok.then_some((info.dwVolumeSerialNumber.into(), index))
}

/// Power (e)'s path in a command: absolute, as the CLI takes it (`attach::named`), and its own
/// resolved form. One that isn't is answered with that form, which the phone can't work out, to
/// show and sign; the answer grants nothing.
pub(super) fn outside(cx: &Ctx, path: &str, own: Option<PathBuf>) -> Result<(), Fail> {
    // "/…" here, a drive's "C:\…" or a share's "\\host\share\…" on Windows.
    if !Path::new(path).is_absolute() {
        return Err(REFUSED);
    }
    let real = resolve(cx, Path::new(path), own)?;
    // As spelled, not as compared: `C:/x/./y` is equal to `C:\x\y` as a `Path`.
    if real.to_str() != Some(path) {
        cx.resolved.set(Some(real.to_str().ok_or(REFUSED)?.into()));
        return Err(NOT_CANONICAL);
    }
    Ok(())
}

/// `--parts`: plain text, mentions of a visible chat, a note, a worker of `session`, a tab or a
/// plugin, a file or folder in its checkout, images and pastes by attachment id, command chips and
/// the Mockups board's elements. True when a file or folder is named outside the checkout: power (e), by its resolved path.
pub(super) fn parts(cx: &Ctx, session: Option<&str>, raw: &str) -> Result<bool, Fail> {
    let parts = json_of(raw)?;
    if brigadier_core::answer::is(&parts) {
        return Err(REFUSED);
    }
    let mut wide = false;
    if parts.is_null() {
        return Ok(wide);
    }
    for part in parts["parts"].as_array().into_iter().flatten() {
        let id = part["id"].as_str().unwrap_or("");
        match (part["kind"].as_str(), part["type"].as_str()) {
            (None, _) if part.is_string() => {}
            (Some("mention"), Some("chat")) => drop(cx.visible(id)?),
            (Some("mention"), Some("worker")) => cx.worker_of(id, session.ok_or(REFUSED)?)?,
            // A note's file that leads out of its folder is a path outside: power (e), never echoed.
            (Some("mention"), Some("note")) => {
                wide |= !brigadier_core::message::notes::unlinked(cx.data, id)
            }
            (Some("mention"), Some("tab" | "plugin")) => {}
            // A path in the session's checkout, as its `@` menu gives it: the agent's own folder.
            (Some("mention"), Some("file" | "folder")) if part["label"] == id => {
                if super::rows::inside(id).is_err() {
                    outside(cx, id, None)?;
                    wide = true;
                }
            }
            (Some("pick"), _) if part["attachmentId"].is_null() => {}
            (Some("image" | "paste" | "pick"), _) => {
                plain(part["attachmentId"].as_str().ok_or(REFUSED)?)?
            }
            (Some("command" | "element" | "design" | "quote"), _) => {}
            _ => return Err(REFUSED),
        }
    }
    for id in parts["attachmentIds"].as_array().into_iter().flatten() {
        plain(id.as_str().ok_or(REFUSED)?)?;
    }
    Ok(wide)
}

/// Whether a kept command (a device's book's, run again by `draft … retry`) names a Mac path: a
/// chat's folder, a file attached by its path, or a part outside the checkout, checked as at first.
pub(super) fn kept(cx: &Ctx, session: &str, op: &[String]) -> Result<bool, Fail> {
    let mut wide = false;
    for (at, word) in op.iter().enumerate() {
        match word.as_str() {
            // Its path checked again as at first: a folder may be a link by now.
            "--cwd" | "--path" => {
                outside(cx, op.get(at + 1).ok_or(REFUSED)?, None)?;
                wide = true;
            }
            "--parts" => wide |= parts(cx, Some(session), op.get(at + 1).ok_or(REFUSED)?)?,
            _ => {}
        }
    }
    Ok(wide)
}

/// `side <src> <new> [--parts P]`: refused if the parts carry a Mac path or the Mac's files, the
/// phone's own or those already logged for `new`, which a replay runs in their place unshown. The
/// intent checked goes on as `--kept`: the CLI runs only that one, under its lock.
pub(super) fn side(cx: &Ctx, args: &mut Vec<String>, given: Option<&str>) -> Result<(), Fail> {
    let (src, new) = (args[1].clone(), args[2].clone());
    let intent = brigadier::side_kept(cx.data, &src, &new).map_err(|_| REFUSED)?;
    // A start that fails deletes its target: with none logged, never a session already there.
    if intent.is_none() && brigadier_core::session_dir(cx.data, &new).exists() {
        return Err(REFUSED);
    }
    // An object or none: a message's parts get its files set.
    let bad = |p: &str| -> Result<bool, Fail> {
        let shape = json_of(p).is_ok_and(|v| v.is_null() || v.is_object());
        Ok(!shape || parts(cx, Some(&src), p)? || has_files(p)?)
    };
    let kept = intent.as_ref().map(|i| i["parts"].to_string());
    // Any answer about a logged part is a plain refusal: its path's resolved form is never said.
    if given.map(bad).transpose()? == Some(true) || kept.is_some_and(|p| bad(&p) != Ok(false)) {
        return Err(REFUSED);
    }
    args.extend(["--kept".into(), json!(intent).to_string()]);
    Ok(())
}

/// Whether `--parts` carries files: taken from the Mac's own draft by a command with no slot.
pub(super) fn has_files(raw: &str) -> Result<bool, Fail> {
    let p = json_of(raw)?;
    // Any part's `attachmentId` or note `kept` is taken as a file (`message::ids`, `notes::kept`).
    Ok(p["attachmentIds"].as_array().is_some_and(|a| !a.is_empty())
        || (p["parts"].as_array().into_iter().flatten()).any(|x| {
            matches!(x["kind"].as_str(), Some("image" | "paste"))
                || !x["attachmentId"].is_null()
                || !x["kept"].is_null()
        }))
}

/// `browse {path}`: a Mac folder's entries for the phone's file browser, power (e) on: `~`, `~/…`
/// or an absolute path, listed as resolved. Hidden ones left out, as Finder's; each entry's `path`
/// its own resolved form (a link's, where it leads), so a pick is signed as it is.
/// Runs on a background thread off `STATE.lock()`.
pub(super) fn browse(cx: &Ctx, req: &Value) -> Value {
    let allowed = ["id", "op", "path"];
    let fields = req.as_object().into_iter().flat_map(|m| m.keys());
    let home = std::env::home_dir().unwrap_or_default();
    let asked = match req["path"].as_str() {
        _ if fields.into_iter().any(|k| !allowed.contains(&k.as_str())) => None,
        Some("~") => Some(home),
        Some(p) if p.starts_with("~/") => Some(home.join(&p[2..])),
        Some(p) if Path::new(p).is_absolute() => Some(p.into()),
        _ => None,
    };
    let dir = match asked.ok_or(REFUSED).and_then(|p| resolve(cx, &p, None)) {
        Ok(dir) => dir,
        Err(why) => return json!({"ok": false, "error": why}),
    };
    let read = match std::fs::read_dir(&dir) {
        Ok(read) => read,
        Err(e) => return json!({"ok": false, "error": e.to_string()}),
    };
    let data = brigadier_frames::canonical(cx.data).unwrap_or_else(|_| cx.data.into());
    let data_id = id(&data);
    let mut entries: Vec<(bool, String, PathBuf)> = vec![];
    let mut cut = false;
    for (n, entry) in read.flatten().enumerate() {
        if n == ENTRIES * 4 {
            cut = true;
            break;
        }
        // One not in UTF-8 can't go in the answer, by its name or its path.
        let Some(name) = entry.file_name().to_str().map(String::from) else {
            continue;
        };
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        // A link where it leads, or left out when that's nowhere.
        let path = match kind.is_symlink() {
            true => brigadier_frames::canonical(entry.path()).ok(),
            false => Some(entry.path()),
        };
        // The data folder is left out by the file itself (a share's name for it too), and a link
        // into it; `dir` passed `resolve`, so a plain entry is in it only by being it. One not
        // in UTF-8 can't go in the answer.
        let data_here = |p: &PathBuf| match kind.is_symlink() {
            true => in_dir(p, &data),
            false => data_id.zip(id(p)).is_none_or(|(d, it)| d == it),
        };
        let path = path.filter(|p| !name.starts_with('.') && !data_here(p) && p.to_str().is_some());
        if let Some(path) = path {
            entries.push((!path.is_dir(), name, path));
        }
    }
    entries.sort_by_key(|(file, name, _)| (*file, name.to_lowercase()));
    let truncated = cut || entries.len() > ENTRIES;
    entries.truncate(ENTRIES);
    let shown: Vec<Value> = (entries.iter())
        .map(|(file, name, path)| json!({"name": name, "folder": !file, "path": path}))
        .collect();
    let up = dir.parent().and_then(Path::to_str).map(String::from);
    let path = dir.display().to_string();
    powers::log(
        cx.data,
        cx.device,
        "paths",
        &["browse".into(), path.clone()],
    );
    json!({"ok": true, "path": path, "up": up, "entries": shown, "truncated": truncated})
}
