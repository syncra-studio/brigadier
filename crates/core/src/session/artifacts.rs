//! Where a session and its workers keep what they make: a screenshot, a recording, a page's or an
//! app's capture, its checkout's files.

use crate::git::{self, Target};
use crate::{check_id, session_dir};
use std::fs;
use std::path::Path;

/// Whether `path` is in one of session `id`'s own artifact roots, or one of its workers' (theirs
/// too): its folder's `tmp`, `simulator`, `browser` and `computer`, and its checkout. Taken as it
/// resolves on disk, so a link or `..` can't lead out; a path that isn't there isn't in one.
pub fn own_artifact(data: &Path, id: &str, path: &Path) -> bool {
    let Ok(path) = path.canonicalize() else {
        return false;
    };
    let inside = |root: &Path| root.canonicalize().is_ok_and(|r| path.starts_with(r));
    let mut ids = vec![id.to_string()];
    let mut next = 0;
    while let Some(id) = ids.get(next).cloned() {
        next += 1;
        let dir = session_dir(data, &id);
        let roots = ["tmp", "simulator", "browser", "computer"];
        if roots.iter().any(|r| inside(&dir.join(r)))
            || git::checkout(data, &Target::Session(&id)).is_ok_and(|c| inside(&c.root))
        {
            return true;
        }
        // Its workers, each a `workers/<id>.json` record.
        let workers = (fs::read_dir(dir.join("workers"))
            .into_iter()
            .flatten()
            .flatten())
        .filter_map(|e| Some(e.file_name().to_str()?.strip_suffix(".json")?.to_string()))
        .filter(|w| check_id(w).is_ok() && !ids.contains(w));
        ids.extend(workers.collect::<Vec<_>>());
    }
    false
}
