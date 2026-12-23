//! A design from before packed pages: it gets one from its source the next time it's opened or built.

use super::{gate, pages};
use brigadier_core as core;
use brigadier_core::board::{self, Frame};
use std::fs;
use std::path::{Path, PathBuf};

/// Gives design `frame` from before packed pages one of its own, from its source: it opens and is
/// built with no server. False: it has one, is one plain page already, or has no source left, so
/// its picture is all there is.
pub(super) fn renew(data: &Path, owner: &str, frame: &str) -> Result<bool, String> {
    let dir = core::session_dir(data, owner);
    let b = board::read_on(&dir, |b| b.has(frame)).ok_or(super::cmd::NONE)?;
    let f = b.frame(frame).ok_or("That design is gone.")?;
    if f.kind != "direction" || !gate::loopback(&f.url) {
        return Ok(false);
    }
    let Some(page) = source(data, owner, &dir, f) else {
        return Ok(false);
    };
    let made = pages::make(data, owner, &page)?;
    let src =
        pages::keep(&dir, &page, made.n).map_err(|e| format!("Could not keep its source: {e}"))?;
    board::update_on(
        &dir,
        |b| b.has(frame),
        |b| {
            let f = b.frame_mut(frame).ok_or("That design is gone.")?;
            (f.url, f.path) = (made.url.clone(), Some(src.to_string_lossy().into_owned()));
            (f.server, f.error) = (None, None);
            Ok(())
        },
    )?;
    Ok(true)
}

/// The page an old design was drawn in: where it still is, else its kept copy, back in the app.
fn source(data: &Path, owner: &str, dir: &Path, f: &Frame) -> Option<PathBuf> {
    let page = |d: &Path| {
        let mut pages = ["index.html", "page.html"].iter().map(|n| d.join(n));
        pages.find(|p| p.is_file())
    };
    let path = f.path.as_deref().map(Path::new);
    if let Some(p) = path.and_then(|p| {
        if p.is_dir() {
            page(p)
        } else {
            p.is_file().then(|| p.into())
        }
    }) {
        return Some(p);
    }
    let cwd = core::load(data, owner).ok()?.cwd;
    let (folder, _) = super::setup::folder(Path::new(&cwd), None, &f.id).ok()?;
    if let Some(p) = page(&folder) {
        return Some(p);
    }
    let versions = board::dir(dir).join("versions").join(&f.id);
    let n = f.version.max(f.versions).to_string();
    let shown = if f.version > 0 {
        f.version.to_string()
    } else {
        n
    };
    let version = versions.join(shown);
    // One drawn in a tree of its own is kept as that tree's changed files.
    let kept = [
        version.join("files"),
        version,
        board::dir(dir).join("good").join(&f.id),
    ];
    let from = kept.iter().find_map(|k| within(k, &page));
    let back = from.and_then(|from| pages::copy(&from, &folder).ok());
    // Nothing kept: the empty folder just made goes again.
    if back.is_none() {
        let _ = fs::remove_dir(&folder);
    }
    page(&folder)
}

/// The first folder in `dir` that holds a page.
fn within(dir: &Path, page: &dyn Fn(&Path) -> Option<PathBuf>) -> Option<PathBuf> {
    if page(dir).is_some() {
        return Some(dir.into());
    }
    let inner = fs::read_dir(dir).ok()?.flatten().map(|e| e.path());
    inner.filter(|p| p.is_dir()).find_map(|p| within(&p, page))
}
