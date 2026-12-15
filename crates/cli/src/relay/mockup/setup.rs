//! `brigadier mockup setup`: a folder for mockup pages inside the real app, kept out of git, with
//! the app's own theme ready to import.

use super::detect::{App, detect_app, detect_at};
use crate::agent::refuse;
use crate::workers::git;
use serde_json::{Value, json};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

const FOLDER: &str = "mockup-fixtures";
/// In the session's own folder: what its last `setup --dir` was given.
const CHOSEN: &str = "mockup-app";

fn chosen(session: &Path, cwd: &Path) -> Option<PathBuf> {
    let dir = fs::read_to_string(session.join(CHOSEN)).ok()?;
    Some(cwd.join(dir))
}

/// The web app in the folder `--dir` gave this session, else the one found in `cwd`.
pub(super) fn app(session: &Path, cwd: &Path) -> Option<App> {
    (chosen(session, cwd).and_then(|root| detect_at(&root, cwd))).or_else(|| detect_app(cwd))
}

/// The fixtures folder already in the folder `--dir` gave, else in the app, else in `cwd`.
pub(super) fn existing(session: &Path, cwd: &Path, app: Option<&App>) -> Option<PathBuf> {
    let roots = [chosen(session, cwd), app.map(|a| a.root.clone())];
    (roots.into_iter().flatten().chain([cwd.to_path_buf()]))
        .map(|root| root.join(FOLDER))
        .find(|p| p.is_dir())
}

pub(super) fn run(session: &Path, cwd: &Path, dir: Option<&str>) -> Value {
    let app = match dir {
        Some(d) => detect_at(&cwd.join(d), cwd),
        None => self::app(session, cwd),
    };
    let root = match (dir, &app) {
        (Some(d), _) => cwd.join(d),
        (None, Some(app)) => app.root.clone(),
        (None, None) => cwd.to_path_buf(),
    };
    let made = make(cwd, &root, app.as_ref()).and_then(|v| {
        if let Some(d) = dir {
            brigadier_core::write_atomic(&session.join(CHOSEN), d.as_bytes())?;
        }
        Ok(v)
    });
    match made {
        Ok(v) => v,
        Err(e) => refuse(&format!("Could not set up mockups: {e}")),
    }
}

fn make(cwd: &Path, root: &Path, app: Option<&App>) -> io::Result<Value> {
    // Any agent may run this without asking, so it writes only inside its own folder.
    let inside = |p: &Path| Ok::<_, io::Error>(p.canonicalize()?.starts_with(cwd.canonicalize()?));
    let outside = || io::Error::other("the folder must be inside your session's folder.");
    if !root.is_dir() {
        return Err(io::Error::other(format!(
            "no folder at {}.",
            root.display()
        )));
    }
    if !inside(root)? {
        return Err(outside());
    }
    let fixtures = root.join(FOLDER);
    fs::create_dir_all(&fixtures)?;
    if !inside(&fixtures)? {
        return Err(outside());
    }
    let (exclude, excluded) = exclude(&fixtures)?;
    let css = match app.filter(|a| a.tailwind4).and_then(|a| a.css.as_ref()) {
        Some(theme) => Some(stylesheet(&fixtures, root, theme)?),
        None => None,
    };

    let mut text = match app {
        Some(a) => format!(
            "Found this app's UI kit in {}: {}.\n",
            a.root.display(),
            a.kit
        ),
        None => "Found no web app here. If there is one, pass its folder with --dir.\n".into(),
    };
    text += &format!("Fixtures folder: {}\n", fixtures.display());
    text += &match &exclude {
        Some(file) if excluded => format!("Out of git by {}.\n", file.display()),
        None if excluded => "Already out of git.\n".into(),
        _ => "Not kept out of git: never commit it.\n".into(),
    };
    text += &match (&css, app.and_then(|a| a.css.as_ref())) {
        (Some(css), _) => format!(
            "Import {} in each page: the app's theme, with your pages' Tailwind classes.\n",
            css.display()
        ),
        (None, Some(theme)) => {
            format!(
                "Import the app's own CSS in each page: {}\n",
                theme.display()
            )
        }
        (None, None) => String::new(),
    };
    text += super::words::STEPS;
    Ok(json!({
        "ok": true,
        "fixtures": fixtures,
        "app": app.map(|a| json!({"root": a.root, "kit": a.kit, "tailwind4": a.tailwind4, "css": a.css})),
        "exclude": {"file": exclude, "excluded": excluded},
        "css": css,
        "text": text,
    }))
}

/// Keeps the folder out of git by the repository's own exclude file, which a linked worktree
/// shares: the file it was listed in, if it had to be, and whether git ignores it now.
fn exclude(fixtures: &Path) -> io::Result<(Option<PathBuf>, bool)> {
    let at = fixtures.to_string_lossy();
    let ignored = || git(&at, &["check-ignore", "-q", &at]).is_some();
    if ignored() {
        return Ok((None, true));
    }
    let (Some(file), Some(prefix)) = (
        git(&at, &["rev-parse", "--git-path", "info/exclude"]),
        git(&at, &["rev-parse", "--show-prefix"]),
    ) else {
        return Ok((None, false));
    };
    let file = fixtures.join(file);
    let line = format!("/{prefix}");
    let text = fs::read_to_string(&file).unwrap_or_default();
    if !text.lines().any(|l| l.trim() == line) {
        if let Some(dir) = file.parent() {
            fs::create_dir_all(dir)?;
        }
        let gap = match text.is_empty() || text.ends_with('\n') {
            true => "",
            false => "\n",
        };
        let mut out = OpenOptions::new().create(true).append(true).open(&file)?;
        out.write_all(format!("{gap}{line}\n").as_bytes())?;
    }
    Ok((Some(file), ignored()))
}

/// `mockup.css`: the app's theme, and this folder as a source, since Tailwind 4 skips what git does.
/// One already there is the agent's.
fn stylesheet(fixtures: &Path, root: &Path, theme: &Path) -> io::Result<PathBuf> {
    let css = fixtures.join("mockup.css");
    let theme = theme.strip_prefix(root).map_err(io::Error::other)?;
    let theme = theme.to_string_lossy().replace('\\', "/");
    match OpenOptions::new().write(true).create_new(true).open(&css) {
        Ok(mut out) => {
            write!(out, "@import \"../{theme}\";\n@source \"./\";\n")?;
        }
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e),
    }
    Ok(css)
}
