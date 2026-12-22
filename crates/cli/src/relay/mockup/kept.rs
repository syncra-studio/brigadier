//! Finished versions of each direction's page, kept under `sessions/<id>/board/versions/<frame>/`:
//! each finished change appends a new version (capped at `MAX_VERSIONS`, dropping oldest only past
//! that), stepping back puts that version's files back so the page reloads normally, and a change
//! made from an older version becomes the newest. Delete goes with the session.

use brigadier_core::board::{self, Frame};
use brigadier_core::{self as core};
use std::fs;
use std::path::{Path, PathBuf};

/// Maximum finished versions kept per frame.
pub(super) const MAX_VERSIONS: u32 = 25;

/// Legacy single good-page folder from before versions.
fn legacy(dir: &Path, frame: &str) -> PathBuf {
    board::dir(dir).join("good").join(frame)
}

/// Folder holding numbered versions (`1/`, `2/`, …) and optional PNG shots (`1.png`, …) for `frame`.
fn versions_dir(dir: &Path, frame: &str) -> PathBuf {
    board::dir(dir).join("versions").join(frame)
}

fn version_dir(dir: &Path, frame: &str, n: u32) -> PathBuf {
    versions_dir(dir, frame).join(n.to_string())
}

fn version_shot(dir: &Path, frame: &str, n: u32) -> PathBuf {
    versions_dir(dir, frame).join(format!("{n}.png"))
}

/// Highest numbered version folder currently on disk for `frame`.
fn latest_on_disk(dir: &Path, frame: &str) -> u32 {
    (fs::read_dir(versions_dir(dir, frame)).into_iter().flatten().flatten())
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|e| e.file_name().to_str()?.parse::<u32>().ok())
        .max()
        .unwrap_or(0)
}

/// Frame `f`'s finished page: appended as the newest version (so a change from an older version
/// becomes the newest without losing any version). Returns the new version number (and count).
pub(super) fn keep_page(dir: &Path, f: &Frame, png: Option<&[u8]>) -> Option<u32> {
    let page = f.path.as_deref().and_then(|p| Path::new(p).parent())?;
    if !page.is_dir() {
        return None;
    }
    let root = versions_dir(dir, &f.id);
    // Preserve an existing pre-versions good page as version 1 before appending version 2.
    if !root.exists() && legacy(dir, &f.id).is_dir() {
        let _ = copy(&legacy(dir, &f.id), &version_dir(dir, &f.id, 1));
    }
    let mut count = latest_on_disk(dir, &f.id);
    let next = if count >= MAX_VERSIONS {
        let _ = fs::remove_dir_all(version_dir(dir, &f.id, 1));
        let _ = fs::remove_file(version_shot(dir, &f.id, 1));
        for i in 2..=count {
            let _ = fs::rename(version_dir(dir, &f.id, i), version_dir(dir, &f.id, i - 1));
            let old_shot = version_shot(dir, &f.id, i);
            if old_shot.is_file() {
                let _ = fs::rename(old_shot, version_shot(dir, &f.id, i - 1));
            }
        }
        count = MAX_VERSIONS - 1;
        count + 1
    } else {
        count + 1
    };
    let to = version_dir(dir, &f.id, next);
    let _ = fs::remove_dir_all(&to);
    if let Err(e) = copy(page, &to) {
        eprintln!("brigadierd: board page {} v{next}: {e}", f.id);
        return None;
    }
    if let Some(png) = png {
        let _ = core::write_atomic(&version_shot(dir, &f.id, next), png);
    }
    Some(next)
}

/// Restores version `to` (1-indexed) into `f`'s page folder and updates `f.at`, `f.url` (for
/// `mockup://` pages) and `f.shot` (when that version's PNG was saved). Returns whether `f.shot`
/// was restored from disk.
pub(super) fn restore_version(
    dir: &Path,
    owner: &str,
    f: &mut Frame,
    to: u32,
) -> Result<bool, String> {
    let page = f
        .path
        .as_deref()
        .and_then(|p| Path::new(p).parent())
        .ok_or("This drawing has no saved files to restore.")?;
    let from = {
        let v = version_dir(dir, &f.id, to);
        if v.is_dir() {
            v
        } else if to == 1 && legacy(dir, &f.id).is_dir() {
            legacy(dir, &f.id)
        } else {
            return Err(format!("Version {to} of {} isn't saved on disk.", f.id));
        }
    };
    fs::create_dir_all(page).map_err(|e| format!("Could not restore {}: {e}", f.id))?;
    // What later edits added goes; the rest is written over so Vite's watcher reloads it.
    for e in fs::read_dir(page).into_iter().flatten().flatten() {
        if !from.join(e.file_name()).exists() {
            let p = e.path();
            let _ = fs::remove_dir_all(&p).or_else(|_| fs::remove_file(&p));
        }
    }
    copy(&from, page).map_err(|e| format!("Could not restore {} v{to}: {e}", f.id))?;
    let at = brigadier_frames::log::now_ms();
    f.at = at;
    if f.url.starts_with("mockup://") {
        let base = f.url.split('?').next().unwrap_or(&f.url);
        f.url = format!("{base}?{at}");
    }
    let shot_file = version_shot(dir, &f.id, to);
    if let Ok(png) = fs::read(&shot_file)
        && let Ok((shot, _)) = super::cmd::keep(dir, owner, &f.id, &png)
    {
        f.shot = Some(shot);
        return Ok(true);
    }
    Ok(false)
}

/// The pages of frames gone from the board, kept versions and drawn files: a new direction may
/// take a frame's id, and so its folder, and starts with none of its files.
pub(super) fn forget(dir: &Path, gone: &[Frame]) {
    for f in gone {
        let _ = fs::remove_dir_all(versions_dir(dir, &f.id));
        let _ = fs::remove_dir_all(legacy(dir, &f.id));
        let page = f.path.as_deref().and_then(|p| Path::new(p).parent());
        if let Some(page) = page.filter(|p| p.ends_with(&f.id)) {
            let _ = fs::remove_dir_all(page);
        }
    }
}

/// Frames stopped mid-change: each page put back to the version that was shown before the change.
pub(super) fn put_back(data: &Path, owner: &str, frames: &[String]) {
    let dir = core::session_dir(data, owner);
    for id in frames {
        // Under the board's lock, only while still ready: never over a frame drawing again.
        let restored = board::update_on(
            &dir,
            |b| b.has(id),
            |b| {
                let f = b.frame_mut(id).filter(|f| f.state == "ready").ok_or("")?;
                let target = if f.version > 0 {
                    f.version
                } else {
                    f.versions.max(1)
                };
                restore_version(&dir, owner, f, target)
            },
        );
        if let Ok((_, false)) = restored {
            super::live::check(data, owner, id);
        }
    }
}

fn copy(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for e in fs::read_dir(from)?.flatten() {
        let (src, dst) = (e.path(), to.join(e.file_name()));
        if e.file_type()?.is_dir() {
            copy(&src, &dst)?;
        } else {
            fs::copy(&src, &dst)?;
        }
    }
    Ok(())
}
