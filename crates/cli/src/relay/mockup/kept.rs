//! Finished versions of each direction's page, kept under `sessions/<id>/board/versions/<frame>/`:
//! each finished change appends a new version (capped at `MAX_VERSIONS`, dropping oldest only past
//! that), stepping back puts that version's files back so the page reloads normally, and a change
//! made from an older version becomes the newest. Delete goes with the session.

use super::kept_tree::{self, TreeErr};
use brigadier_core::board::{self, Board, Frame};
use brigadier_core::{self as core};
use serde_json::Value;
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
    (fs::read_dir(versions_dir(dir, frame))
        .into_iter()
        .flatten()
        .flatten())
    .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
    .filter_map(|e| e.file_name().to_str()?.parse::<u32>().ok())
    .max()
    .unwrap_or(0)
}

pub(super) fn enrich_board(data: &Path, b: &Board) -> Value {
    kept_tree::enrich_board(data, b)
}

pub(super) fn gone_mask(data: &Path, b: &Board) -> Vec<(String, bool)> {
    kept_tree::gone_mask(data, b)
}

/// Source path/URL for a builder worker to read the currently selected version of `f`.
pub(super) fn build_source(dir: &Path, f: &Frame) -> String {
    if let Some(p) = f.path.as_deref() {
        return p.to_string();
    }
    let ver = if f.version > 0 { f.version } else { f.versions };
    if ver >= 1
        && let Some(src) = kept_tree::build_source(&version_dir(dir, &f.id, ver), f)
    {
        return src;
    }
    f.url.clone()
}

/// A new version's number, the oldest dropped to make room past the cap.
fn next_slot(dir: &Path, frame: &str) -> u32 {
    let count = latest_on_disk(dir, frame);
    if count >= MAX_VERSIONS {
        let _ = fs::remove_dir_all(version_dir(dir, frame, 1));
        let _ = fs::remove_file(version_shot(dir, frame, 1));
        for i in 2..=count {
            let _ = fs::rename(version_dir(dir, frame, i), version_dir(dir, frame, i - 1));
            let old_shot = version_shot(dir, frame, i);
            if old_shot.is_file() {
                let _ = fs::rename(old_shot, version_shot(dir, frame, i - 1));
            }
        }
        MAX_VERSIONS
    } else {
        count + 1
    }
}

/// Frame `f`'s finished page: appended as the newest version (so a change from an older version
/// becomes the newest without losing any version). Returns the new version number (and count).
pub(super) fn keep_page(
    data: &Path,
    owner: &str,
    b: &Board,
    f: &Frame,
    png: Option<&[u8]>,
) -> Option<u32> {
    let dir = core::session_dir(data, owner);
    let page = f.path.as_deref().and_then(|p| Path::new(p).parent());
    if page.is_some_and(|p| !p.is_dir()) {
        return None;
    }
    let tree = match page {
        Some(_) => None,
        None => Some(kept_tree::designer_tree(data, owner, b, &f.id).ok()?),
    };
    let root = versions_dir(&dir, &f.id);
    if !root.exists() && legacy(&dir, &f.id).is_dir() {
        let _ = copy(&legacy(&dir, &f.id), &version_dir(&dir, &f.id, 1));
    }
    // Saved whole before an older version makes room for it: a failed save loses none.
    let new = root.join(".new");
    let _ = fs::remove_dir_all(&new);
    let saved = match (page, &tree) {
        (Some(page), _) => copy(page, &new),
        (_, Some(tree)) => kept_tree::snapshot(tree, &new),
        _ => return None,
    };
    let kept = saved.and_then(|()| {
        let next = next_slot(&dir, &f.id);
        let to = version_dir(&dir, &f.id, next);
        let _ = fs::remove_file(version_shot(&dir, &f.id, next));
        fs::rename(&new, &to).map(|()| next)
    });
    let next = match kept {
        Ok(next) => next,
        Err(e) => {
            let _ = fs::remove_dir_all(&new);
            eprintln!("brigadierd: board page {}'s version: {e}", f.id);
            return None;
        }
    };
    if let Some(png) = png {
        let _ = core::write_atomic(&version_shot(&dir, &f.id, next), png);
    }
    Some(next)
}

/// Restores version `to` (1-indexed) into `f`'s page folder or its designer's worktree and updates
/// `f.at`, `f.url` (for `mockup://` pages) and `f.shot` (when that version's PNG was saved).
pub(super) fn restore_version(
    data: &Path,
    owner: &str,
    b: &Board,
    frame_id: &str,
    to: u32,
) -> Result<(u64, Option<String>, Option<String>), String> {
    let dir = core::session_dir(data, owner);
    let f = b.frame(frame_id).ok_or("That frame is gone.")?;
    let from = {
        let v = version_dir(&dir, &f.id, to);
        if v.is_dir() {
            v
        } else if to == 1 && legacy(&dir, &f.id).is_dir() {
            legacy(&dir, &f.id)
        } else {
            return Err(format!("Version {to} of {} isn't saved on disk.", f.id));
        }
    };
    if let Some(page) = f.path.as_deref().and_then(|p| Path::new(p).parent()) {
        let html = f
            .path
            .as_deref()
            .and_then(|p| Path::new(p).file_name())
            .map(|n| from.join(n));
        super::gate::placeholders(html.as_deref().and_then(Path::to_str))?;
        fs::create_dir_all(page).map_err(|e| format!("Could not restore {}: {e}", f.id))?;
        prune(&from, page);
        copy(&from, page).map_err(|e| format!("Could not restore {} v{to}: {e}", f.id))?;
        // Keep a standalone page's source file in the designer's own worktree in sync too.
        if let Ok(src_raw) = fs::read_to_string(page.join(".source"))
            && let Ok(tree) = kept_tree::designer_tree(data, owner, b, &f.id)
            && !tree.busy
            && let Ok(src_canon) = brigadier_frames::canonical(Path::new(src_raw.trim()))
            && core::os::path_starts_with(&src_canon, &tree.wt)
            && from.join("page.html").is_file()
        {
            // The files beside it too, or its next edit brings the later ones back.
            let html = from.join("page.html");
            if let Some(beside) = src_canon.parent() {
                let _ = super::files::copy_assets(&html, beside);
            }
            let _ = fs::copy(html, src_canon);
        }
    } else if kept_tree::is_tree_snapshot(&from) {
        let tree = match kept_tree::designer_tree(data, owner, b, &f.id) {
            Ok(t) => t,
            Err(TreeErr::Gone) => {
                return Err(
                    "Its designer's worktree is gone, so other versions can't be restored.".into(),
                );
            }
            Err(TreeErr::NoDesigner) => {
                return Err("This drawing has no saved files to restore.".into());
            }
        };
        kept_tree::restore(&tree, &from)?;
    } else {
        return Err("This drawing has no saved files to restore.".into());
    }
    let at = brigadier_frames::log::now_ms();
    let new_url = f
        .url
        .starts_with("mockup://")
        .then(|| f.url.split('?').next().unwrap_or(&f.url).to_string());
    let shot_file = version_shot(&dir, &f.id, to);
    let restored_shot = if let Ok(png) = fs::read(&shot_file)
        && super::gate::ready_png(&png).is_ok()
        && let Ok((shot, _)) = super::cmd::keep(&dir, owner, &f.id, &png)
    {
        Some(shot)
    } else {
        None
    };
    Ok((at, new_url, restored_shot))
}

/// Applies `restore_version` onto `b`'s frame `frame_id`.
pub(super) fn restore_on_board(
    data: &Path,
    owner: &str,
    b: &mut Board,
    frame_id: &str,
    to: u32,
) -> Result<bool, String> {
    let (at, new_url, restored_shot) = restore_version(data, owner, b, frame_id, to)?;
    let f = b.frame_mut(frame_id).ok_or("That frame is gone.")?;
    f.at = at;
    if let Some(u) = new_url {
        f.url = u;
    }
    if let Some(shot) = restored_shot {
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
        let restored = board::update_on(
            &dir,
            |b| b.has(id),
            |b| {
                let target = {
                    let f = b.frame(id).filter(|f| f.state == "ready").ok_or("")?;
                    if f.version > 0 {
                        f.version
                    } else {
                        f.versions.max(1)
                    }
                };
                restore_on_board(data, owner, b, id, target)
            },
        );
        if restored.is_ok() {
            check(data, owner, id, false);
        }
    }
}

/// Verifies a restored version through `gate::ready` off the board lock: refreshes its picture
/// (caching `<version>.png` when missing), or marks the frame failed if the page isn't ready.
pub(super) fn check(data: &Path, owner: &str, frame: &str, by_user: bool) {
    let (data, owner, frame) = (data.to_path_buf(), owner.to_string(), frame.to_string());
    std::thread::spawn(move || {
        let asleep = super::live::wake(&data, &owner, &frame, by_user).is_err();
        let dir = core::session_dir(&data, &owner);
        let on = |b: &board::Board| b.has(&frame);
        let Some(f) = board::read_on(&dir, on).and_then(|b| b.frame(&frame).cloned()) else {
            return;
        };
        if f.state == "drawing" || f.url.is_empty() {
            return;
        }
        let (ver, at) = (f.version, f.at);
        // No server to look at it through: the version isn't broken, and its kept picture stands.
        if asleep
            && fs::read(version_shot(&dir, &frame, ver))
                .is_ok_and(|png| super::gate::ready_png(&png).is_ok())
        {
            return;
        }
        match super::gate::ready(&f.url, f.w < 600.0, f.path.as_deref()) {
            Ok((png, _)) => {
                let _ = board::update_on(&dir, on, |b| {
                    let f = b
                        .frame_mut(&frame)
                        .filter(|f| f.state != "drawing" && f.version == ver && f.at == at)
                        .ok_or("")?;
                    // Only now: another version picked meanwhile keeps its own picture.
                    if ver >= 1 {
                        let shot_file = version_shot(&dir, &frame, ver);
                        if fs::read(&shot_file)
                            .ok()
                            .is_none_or(|old| super::gate::ready_png(&old).is_err())
                        {
                            let _ = core::write_atomic(&shot_file, &png);
                        }
                    }
                    let (shot, _) = super::cmd::keep(&dir, &owner, &frame, &png)?;
                    (f.shot, f.error, f.step) = (Some(shot), None, None);
                    Ok(())
                });
            }
            Err(e) => {
                let _ = board::update_on(&dir, on, |b| {
                    let f = b
                        .frame_mut(&frame)
                        .filter(|f| f.state != "drawing" && f.version == ver && f.at == at)
                        .ok_or("")?;
                    // "Didn't open" tells the app it's this kept version, not a new drawing, that failed.
                    (f.state, f.step, f.error) =
                        ("failed".into(), Some(format!("Didn't open: {e}")), Some(e));
                    super::designed(b);
                    Ok(())
                });
            }
        }
    });
}

/// Removes from `page` what version `from` doesn't have, in its subfolders too.
fn prune(from: &Path, page: &Path) {
    for e in fs::read_dir(page).into_iter().flatten().flatten() {
        if e.file_name().to_str() == Some(".source") {
            continue;
        }
        let (kept, p) = (from.join(e.file_name()), e.path());
        let folder = e.file_type().is_ok_and(|t| t.is_dir());
        if folder && kept.is_dir() {
            prune(&kept, &p);
        } else if folder || !kept.is_file() {
            let _ = fs::remove_dir_all(&p).or_else(|_| fs::remove_file(&p));
        }
    }
}

fn copy(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for e in fs::read_dir(from)?.flatten() {
        if e.file_name().to_str() == Some(".source") {
            continue;
        }
        let (src, dst) = (e.path(), to.join(e.file_name()));
        if e.file_type()?.is_dir() {
            copy(&src, &dst)?;
        } else {
            fs::read(&src).and_then(|b| fs::write(&dst, b))?;
        }
    }
    Ok(())
}
