//! Each direction's page as it was when last whole (`done`), kept in the board's folder: a stop
//! mid-change puts it back, so a frame that was ready stays ready with its last good page.

use brigadier_core::board::{self, Frame};
use brigadier_core::{self as core};
use std::fs;
use std::path::{Path, PathBuf};

/// Where frame `frame`'s page is kept as it was when last whole.
fn kept(dir: &Path, frame: &str) -> PathBuf {
    board::dir(dir).join("good").join(frame)
}

/// Frame `f`'s page whole (`done`): kept as it is, for a stop mid-change to put back.
pub(super) fn keep_page(dir: &Path, f: &Frame) {
    let Some(page) = f.path.as_deref().and_then(|p| Path::new(p).parent()) else {
        return;
    };
    let to = kept(dir, &f.id);
    let _ = fs::remove_dir_all(&to);
    if let Err(e) = copy(page, &to) {
        eprintln!("brigadierd: board page {}: {e}", f.id);
    }
}

/// The pages of frames gone from the board, kept and drawn: a new direction may take a frame's id,
/// and so its folder, and starts with none of its files.
pub(super) fn forget(dir: &Path, gone: &[Frame]) {
    for f in gone {
        let _ = fs::remove_dir_all(kept(dir, &f.id));
        let page = f.path.as_deref().and_then(|p| Path::new(p).parent());
        if let Some(page) = page.filter(|p| p.ends_with(&f.id)) {
            let _ = fs::remove_dir_all(page);
        }
    }
}

/// Frames stopped mid-change: each page as it was when last whole, its picture taken again.
pub(super) fn put_back(data: &Path, owner: &str, frames: &[String]) {
    let dir = core::session_dir(data, owner);
    for id in frames {
        // Under the board's lock, only while still ready: never over a frame drawing again.
        let restored = board::update_on(
            &dir,
            |b| b.has(id),
            |b| {
                let f = b.frame_mut(id).filter(|f| f.state == "ready").ok_or("")?;
                let (from, page) = (kept(&dir, &f.id), f.path.as_deref().map(Path::new));
                let Some(page) = page.and_then(Path::parent).filter(|_| from.is_dir()) else {
                    return Err(String::new());
                };
                // What the change added goes; the rest is written over.
                for e in fs::read_dir(page).into_iter().flatten().flatten() {
                    if !from.join(e.file_name()).exists() {
                        let p = e.path();
                        let _ = fs::remove_dir_all(&p).or_else(|_| fs::remove_file(&p));
                    }
                }
                if let Err(e) = copy(&from, page) {
                    eprintln!("brigadierd: board page {}: {e}", f.id);
                    return Err(String::new());
                }
                // Loaded again: a page that threw mid-change doesn't hot-reload back.
                f.at = brigadier_frames::log::now_ms();
                Ok(())
            },
        );
        if restored.is_ok() {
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
