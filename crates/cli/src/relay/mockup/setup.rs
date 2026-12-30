//! The folder a set is drawn in: inside the real app where there is one, kept out of git, with the
//! app's own theme ready to import.

use super::detect::{App, detect_app, detect_at};
use crate::workers::git;
use brigadier_core as core;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

pub(super) const FOLDER: &str = "mockup-fixtures";

/// Refuses a `--dir` that `owner`'s set can't be drawn in, before anything of the set is made.
pub(super) fn check(data: &Path, owner: &str, dir: Option<&str>) -> Result<(), String> {
    let Some(dir) = dir else { return Ok(()) };
    let spec = core::load(data, owner).map_err(|_| "Could not load your session.")?;
    let cwd = Path::new(&spec.cwd);
    inside(cwd, &cwd.join(dir)).map_err(|e| e.to_string())
}

/// Any agent may run this without asking, so it writes only inside its own folder, `cwd`.
fn inside(cwd: &Path, p: &Path) -> io::Result<()> {
    let cwd = cwd.canonicalize()?;
    match p.canonicalize() {
        Ok(at) if at.is_dir() && at.starts_with(&cwd) => Ok(()),
        _ => Err(io::Error::other(format!(
            "{} must be a folder that is there, inside {}.",
            p.display(),
            cwd.display()
        ))),
    }
}

/// The folder `name` to draw a set in, made in the web app in `dir`, else in the one found in
/// `cwd`, else in `cwd` itself; and what its agent is to know of the app.
pub(super) fn folder(
    cwd: &Path,
    dir: Option<&str>,
    name: &str,
) -> Result<(PathBuf, String), String> {
    let app = match dir {
        Some(d) => detect_at(&cwd.join(d), cwd),
        None => detect_app(cwd),
    };
    let root = match (dir, &app) {
        (Some(d), _) => cwd.join(d),
        (None, Some(app)) => app.root.clone(),
        (None, None) => cwd.to_path_buf(),
    };
    make(cwd, &root, app.as_ref(), name)
        .map_err(|e| format!("Could not make the folder to draw in: {e}"))
}

fn make(cwd: &Path, root: &Path, app: Option<&App>, name: &str) -> io::Result<(PathBuf, String)> {
    inside(cwd, root)?;
    let fixtures = root.join(FOLDER);
    fs::create_dir_all(&fixtures)?;
    inside(cwd, &fixtures)?;
    let folder = fixtures.join(name);
    fs::create_dir_all(&folder)?;
    inside(cwd, &folder)?;
    let kept_out = exclude(&fixtures)?;
    let mut text = match app {
        Some(a) => format!("The project's app: {} ({}).", a.root.display(), a.kit),
        None => "No web app found here: draw plain HTML.".into(),
    };
    if let Some(theme) = app.and_then(|a| a.css.as_ref()) {
        let own = app.is_some_and(|a| a.tailwind4);
        text += &match own {
            true => {
                stylesheet(&fixtures, root, theme)?;
                " Import \"../mockup.css\": its theme, with your own Tailwind classes too.".into()
            }
            false => format!(" Its styles: {}.", theme.display()),
        };
    }
    if !kept_out {
        text += " Git doesn't ignore this folder: never commit it.";
    }
    Ok((folder, text))
}

/// Keeps the folder out of git by a `.gitignore` of its own that ignores all in it, itself too, so
/// nothing outside the folder is written, not the repository's exclude file its worktrees share:
/// whether git ignores the folder's files now.
fn exclude(fixtures: &Path) -> io::Result<bool> {
    let at = fixtures.to_string_lossy();
    let ignored = |p: &Path| git(&at, &["check-ignore", "-q", &p.to_string_lossy()]).is_some();
    if ignored(fixtures) {
        return Ok(true);
    }
    let file = fixtures.join(".gitignore");
    // One already there is the agent's.
    match OpenOptions::new().write(true).create_new(true).open(&file) {
        // Ignore every file, but let Tailwind walk the set folders for @source globs.
        Ok(mut out) => out.write_all(b"*\n!*/\n")?,
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e),
    }
    Ok(ignored(&file))
}

/// `mockup.css`: the app's theme, and this folder's files as sources: Tailwind 4 skips what git does,
/// a folder named outright too, but never a glob of files.
/// One already there is the agent's.
fn stylesheet(fixtures: &Path, root: &Path, theme: &Path) -> io::Result<()> {
    let css = fixtures.join("mockup.css");
    let theme = theme.strip_prefix(root).map_err(io::Error::other)?;
    let theme = theme.to_string_lossy().replace('\\', "/");
    match OpenOptions::new().write(true).create_new(true).open(&css) {
        Ok(mut out) => {
            let files = "*.{html,js,jsx,ts,tsx,vue,svelte,astro,mdx}";
            write!(
                out,
                "@import \"../{theme}\";\n@source \"./{files}\";\n@source \"./*/{files}\";\n"
            )?;
        }
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e),
    }
    Ok(())
}
