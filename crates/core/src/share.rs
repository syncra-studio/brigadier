//! Sessions sharing one folder: an "Existing worktree" session works in another's worktree, and
//! archived sessions keep a Local checkout. Who else uses it, archived sessions too [D1080, D1089].

use crate::projects::Project;
use crate::{Spec, ids, load, worktrees};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// A folder as the same place: canonical while it exists, as recorded while it's freed.
pub fn key(folder: &Path) -> PathBuf {
    brigadier_frames::canonical(folder).unwrap_or_else(|_| folder.into())
}

/// Every other session working in `folder`, archived ones too, oldest first.
pub fn in_folder(data: &Path, folder: &Path, except: Option<&str>) -> Vec<Spec> {
    let mine = key(folder);
    let mut all: Vec<Spec> = (ids(data).iter())
        .filter(|id| Some(id.as_str()) != except)
        .filter_map(|id| load(data, id).ok())
        .filter(|o| key(Path::new(&o.cwd)) == mine)
        .collect();
    all.sort_by(|a, b| (a.created, &a.id).cmp(&(b.created, &b.id)));
    all
}

/// The folders in `dir`, itself too, that sessions other than `except` work in.
pub fn within(data: &Path, dir: &Path, except: &str) -> Vec<PathBuf> {
    let dir = key(dir);
    (ids(data).iter().filter(|id| *id != except))
        .filter_map(|id| load(data, id).ok())
        .map(|o| key(Path::new(&o.cwd)))
        .filter(|cwd| cwd.starts_with(&dir))
        .collect()
}

/// Empties `dir` of all but `keep`, folders in it or itself.
pub fn prune(dir: &Path, keep: &[PathBuf]) -> io::Result<()> {
    if keep.iter().any(|k| k == dir) || !dir.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(dir)?.flatten() {
        let path = entry.path();
        match entry.file_type()?.is_dir() {
            true if keep.iter().any(|k| k.starts_with(&path)) => prune(&path, keep)?,
            true => crate::os::remove_tree(&path)?,
            false => fs::remove_file(path)?,
        }
    }
    Ok(())
}

/// Whether a project's session works in a scratch folder of its own (`--scratch`): no checkout there.
pub fn apart(spec: &Spec) -> bool {
    spec.project.is_some() && Path::new(&spec.cwd) == spec.dir.join("scratch")
}

/// Refuses new session `spec` in its project's own folder while another unarchived session works
/// there: one Local checkout session at a time [D306].
pub fn one_local(data: &Path, project: Option<&Project>, spec: &Spec) -> io::Result<()> {
    let Some(folder) = project.map(|p| Path::new(&p.folder)) else {
        return Ok(());
    };
    if key(folder) != key(Path::new(&spec.cwd)) {
        return Ok(());
    }
    let mut others = in_folder(data, folder, Some(&spec.id)).into_iter();
    match others.find(|o| crate::session::lifecycle(&o.dir).0.is_none()) {
        Some(o) => Err(io::Error::other(format!(
            "\"{}\" ({}) works in this project's local checkout. Start in a new worktree, or archive it first.",
            title(&o),
            o.id
        ))),
        None => Ok(()),
    }
}

/// Sessions in archive's Undo grace that still occupy `project`'s own folder.
pub fn archiving_local(data: &Path, project: Option<&Project>, spec: &Spec) -> Vec<String> {
    let Some(folder) = project.map(|p| Path::new(&p.folder)) else {
        return vec![];
    };
    if key(folder) != key(Path::new(&spec.cwd)) {
        return vec![];
    }
    in_folder(data, folder, Some(&spec.id))
        .into_iter()
        .filter(|o| {
            crate::session::lifecycle(&o.dir).0.is_none() && crate::session::archiving(&o.dir)
        })
        .map(|o| o.id)
        .collect()
}

/// Whether `spec` holds its project's own folder, unarchived, so no other session may start there
/// [D306].
pub fn holds_local(spec: Option<&Spec>, projects: &[Project]) -> bool {
    spec.is_some_and(|s| {
        (projects.iter())
            .any(|p| s.project.as_ref() == Some(&p.id) && Path::new(&p.folder) == Path::new(&s.cwd))
            && crate::session::lifecycle(&s.dir).0.is_none()
            && !crate::session::archiving(&s.dir)
    })
}

pub fn others(data: &Path, spec: &Spec) -> Vec<Spec> {
    in_folder(data, Path::new(&spec.cwd), Some(&spec.id))
}

/// The session whose record holds `spec`'s folder as its worktree: its own, or another user's
/// [D263, D1080]. None in a Local checkout.
pub fn holder(data: &Path, spec: &Spec) -> Option<Spec> {
    if worktrees::made(&spec.dir) {
        return Some(spec.clone());
    }
    let folder = key(Path::new(&spec.cwd));
    others(data, spec).into_iter().find(|o| {
        worktrees::made(&o.dir) && worktrees::folder(&o.dir).is_some_and(|f| key(&f) == folder)
    })
}

/// The base its worktree started from: its folder's holder's for an "Existing worktree" session.
pub fn base(data: &Path, spec: &Spec) -> Option<String> {
    worktrees::base(&holder(data, spec).map_or_else(|| spec.dir.clone(), |h| h.dir))
}

/// The session's name in a sentence: as its row's, the name given, else its first message's.
pub fn title(spec: &Spec) -> String {
    fs::read_to_string(spec.dir.join("title"))
        .ok()
        .filter(|t| !t.trim().is_empty())
        .or_else(|| {
            let sent = [crate::message::sent(&spec.dir)];
            let mut found = String::new();
            let _ = crate::read(&spec.dir, |item| {
                if found.is_empty()
                    && item["kind"] == "input"
                    && item["origin"] == "user"
                    && !item["control"].is_object()
                {
                    let text = item["text"].as_str().unwrap_or("");
                    found = crate::title::of(text, &item["parts"], &sent);
                }
            });
            (!found.is_empty()).then_some(found)
        })
        .unwrap_or_else(|| "Another chat".into())
}
