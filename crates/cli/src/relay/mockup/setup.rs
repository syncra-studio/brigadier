//! `brigadier mockup setup`: a folder for mockup pages inside the real app, kept out of git, with
//! the app's own theme ready to import.

use super::detect::{App, detect_app, detect_at};
use crate::agent::refuse;
use crate::workers::git;
use serde_json::{Value, json};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

pub(super) const FOLDER: &str = "mockup-fixtures";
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

pub(super) fn make(cwd: &Path, root: &Path, app: Option<&App>) -> io::Result<Value> {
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
    Ok(json!({
        "ok": true,
        "fixtures": fixtures,
        "app": app.map(|a| json!({"root": a.root, "kit": a.kit, "tailwind4": a.tailwind4, "css": a.css})),
        "exclude": {"file": exclude, "excluded": excluded},
        "css": css,
        "text": text,
    }))
}

/// Keeps the folder out of git by a `.gitignore` of its own that ignores all in it, itself too, so
/// nothing outside the folder is written, not the repository's exclude file its worktrees share:
/// the file, if it had to be written, and whether git ignores the folder's files now.
fn exclude(fixtures: &Path) -> io::Result<(Option<PathBuf>, bool)> {
    let at = fixtures.to_string_lossy();
    let ignored = |p: &Path| git(&at, &["check-ignore", "-q", &p.to_string_lossy()]).is_some();
    if ignored(fixtures) {
        return Ok((None, true));
    }
    let file = fixtures.join(".gitignore");
    // One already there is the agent's.
    match OpenOptions::new().write(true).create_new(true).open(&file) {
        Ok(mut out) => out.write_all(b"*\n")?,
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e),
    }
    let excluded = ignored(&file);
    Ok((Some(file), excluded))
}

/// `mockup.css`: the app's theme, and this folder's files as sources: Tailwind 4 skips what git does,
/// a folder named outright too, but never a glob of files.
/// One already there is the agent's.
fn stylesheet(fixtures: &Path, root: &Path, theme: &Path) -> io::Result<PathBuf> {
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
    Ok(css)
}

/// The `class` and `data-*` attributes the app's own index.html gives its `<html>` and `<body>`,
/// ready to go into those tags: its ground, font and colours.
pub(super) fn ground(root: &Path) -> [String; 2] {
    let mut html = fs::read_to_string(root.join("index.html")).unwrap_or_default();
    while let Some(from) = html.find("<!--") {
        let to = html[from..]
            .find("-->")
            .map_or(html.len(), |n| from + n + 3);
        html.replace_range(from..to, "");
    }
    ["<html", "<body"].map(|tag| attributes(&html, tag))
}

/// Those of the first `tag` in `html`, each with a space before it.
fn attributes(html: &str, tag: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let after =
        |at: usize| html[at + tag.len()..].starts_with(|c: char| c.is_whitespace() || c == '>');
    let Some((at, _)) = lower.match_indices(tag).find(|(at, _)| after(*at)) else {
        return String::new();
    };
    let (mut rest, mut out) = (&html[at + tag.len()..], String::new());
    loop {
        rest = rest.trim_start_matches(|c: char| c.is_whitespace() || c == '/');
        let end = rest.find(|c: char| c.is_whitespace() || "=>/".contains(c));
        let Some(end) = end.filter(|_| !rest.starts_with('>')) else {
            return out;
        };
        let name = rest[..end].to_ascii_lowercase();
        rest = rest[end..].trim_start();
        let mut value = "";
        if let Some(v) = rest.strip_prefix('=') {
            let v = v.trim_start();
            let quote = v.chars().next().filter(|c| matches!(c, '"' | '\''));
            let v = &v[quote.map_or(0, char::len_utf8)..];
            let close = v.find(|c: char| match quote {
                Some(q) => c == q,
                None => c.is_whitespace() || c == '>',
            });
            let Some(close) = close else {
                return out;
            };
            value = &v[..close];
            rest = &v[close + quote.map_or(0, char::len_utf8)..];
        }
        let plain = name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
        if plain && (name == "class" || name.starts_with("data-")) {
            out += &format!(" {name}=\"{}\"", value.replace('"', "&quot;"));
        }
    }
}
