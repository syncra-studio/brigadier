//! The files beside a standalone page that it may load.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// Where a copied standalone page records the designer's file it came from.
const SOURCE: &str = ".source";

/// What a standalone page may load from beside it: copied into its frame's folder and served there.
const ASSETS: [&str; 15] = [
    "css", "js", "mjs", "json", "png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "woff", "woff2",
    "ttf", "otf",
];

fn served_name(name: &str) -> bool {
    !name.starts_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
        && name
            .rsplit_once('.')
            .is_some_and(|(_, ext)| ASSETS.contains(&ext))
}

/// Copies a standalone `.html` page and its sibling assets into `to`, remembering its source path.
pub(super) fn install_page(page: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    fs::copy(page, to.join("page.html"))?;
    copy_assets(page, to)?;
    let full = fs::canonicalize(page).unwrap_or_else(|_| page.to_path_buf());
    fs::write(to.join(SOURCE), full.to_string_lossy().as_bytes())
}

fn same(a: &Path, b: &Path) -> bool {
    matches!((fs::read(a), fs::read(b)), (Ok(x), Ok(y)) if x == y)
}

/// Refreshes `to/page.html` and its assets when the remembered standalone source file changed on disk.
pub(super) fn sync_source(to: &Path) -> bool {
    let Ok(raw) = fs::read_to_string(to.join(SOURCE)) else {
        return false;
    };
    let src = PathBuf::from(raw.trim());
    if !src.is_file() {
        return false;
    }
    let dst = to.join("page.html");
    let html_changed = !same(&src, &dst);
    let asset_changed = src.parent().is_some_and(|dir| {
        (fs::read_dir(dir).into_iter().flatten().flatten()).any(|e| {
            e.file_name().to_str().is_some_and(served_name)
                && e.file_type().is_ok_and(|t| t.is_file())
                && !same(&e.path(), &to.join(e.file_name()))
        })
    });
    if !html_changed && !asset_changed {
        return false;
    }
    fs::copy(&src, &dst)
        .and_then(|_| copy_assets(&src, to))
        .is_ok()
}

/// Copies the files beside a standalone page that it may load (stylesheets, scripts, images,
/// fonts) into `to`, under the names its page asks for them by.
pub(super) fn copy_assets(page: &Path, to: &Path) -> io::Result<()> {
    let Some(folder) = page.parent() else {
        return Ok(());
    };
    for entry in fs::read_dir(folder)?.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if served_name(name) && entry.file_type()?.is_file() {
            fs::create_dir_all(to)?;
            fs::copy(entry.path(), to.join(name))?;
        }
    }
    Ok(())
}
