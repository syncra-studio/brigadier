//! The files beside a standalone page that it may load.

use std::fs;
use std::io;
use std::path::Path;

/// What a standalone page may load from beside it: copied into its frame's folder and served there.
const ASSETS: [&str; 15] = [
    "css", "js", "mjs", "json", "png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "woff", "woff2",
    "ttf", "otf",
];

/// Copies the files beside a standalone page that it may load (stylesheets, scripts, images,
/// fonts) into `to`, under the names its page asks for them by.
pub(super) fn copy_assets(page: &Path, to: &Path) -> io::Result<()> {
    let Some(folder) = page.parent() else {
        return Ok(());
    };
    for entry in fs::read_dir(folder)?.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let served = !name.starts_with('.')
            && name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
            && name
                .rsplit_once('.')
                .is_some_and(|(_, ext)| ASSETS.contains(&ext));
        if served && entry.file_type()?.is_file() {
            fs::create_dir_all(to)?;
            fs::copy(entry.path(), to.join(name))?;
        }
    }
    Ok(())
}
