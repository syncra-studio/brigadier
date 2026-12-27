//! A project folder's own logo, found for any kind of codebase that has one, for its badge when no
//! icon is picked (icon.rs) [D505].

use super::Project;
use super::icon::IMAGE_BYTES;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::thread;

/// Where a project's own icon is, from each of its tops (its folder, then a monorepo's apps/* and
/// packages/*): files named as icons in these folders (web, Next.js, Flutter web, Electron,
/// Tauri), app.json's or app.config's `icon` (Expo, React Native), a web manifest's icons, Xcode's
/// AppIcon beside its project or in ios/ and macos/ (iOS, macOS, React Native, Flutter), and
/// Android's launcher icons. The largest image wins, an SVG counting as `SVG_PX` [D505].
const PLACES: [&str; 19] = [
    "",
    "public",
    "static",
    "web",
    "web/icons",
    "app",
    "src",
    "src/app",
    "assets",
    "assets/images",
    "resources",
    "build",
    "build/icons",
    "src-tauri/icons",
    "public/icons",
    "static/icons",
    "public/favicon",
    "static/favicon",
    "app/favicon",
];
const ANDROID: [&str; 3] = [
    "android/app/src/main/res",
    "app/src/main/res",
    "src/main/res",
];
/// A file named as an icon: one of these, alone or before a dot, dash or underscore.
const NAMES: [&str; 8] = [
    "favicon",
    "icon",
    "logo",
    "apple-touch-icon",
    "apple-icon",
    "app-icon",
    "appicon",
    "android-chrome",
];
const MANIFESTS: [&str; 3] = ["manifest.json", "site.webmanifest", "manifest.webmanifest"];
const CONFIGS: [&str; 5] = [
    "app.json",
    "app.config.ts",
    "app.config.js",
    "app.config.mjs",
    "app.config.json",
];
const SKIP: [&str; 9] = [
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    "vendor",
    "Pods",
    "DerivedData",
    "coverage",
];
/// Proposed: at most this many folders read in one search, and a monorepo's packages looked in.
const FOLDERS: usize = 600;
const PACKAGES: usize = 24;
/// Proposed: an SVG scales, so it counts as this many pixels; a full-size app icon still wins.
const SVG_PX: u32 = 512;
/// Proposed: an app.json, app.config or manifest is read up to this much.
const TEXT_BYTES: u64 = 256 << 10;
/// Proposed: an image claiming more pixels than this a side has a broken header.
const MAX_PX: u64 = 16384;
/// Proposed: at most this many entries of one folder are looked at.
const ENTRIES: usize = 2000;

/// One search at a time, so a daemon's start doesn't walk every project's folder at once.
static SCAN: Mutex<()> = Mutex::new(());

/// The projects looked at since this daemon began, each by its id and folder then.
// shortcut: an icon added later shows after a restart, as before; look again on a pass if that bites.
static LOOKED: Mutex<BTreeSet<(String, String)>> = Mutex::new(BTreeSet::new());

/// Project `p`'s logo, its path from its folder, for the list the app gets: the last one found, so
/// a start shows it at once, null when it has none. Looked for again behind the first ask of each
/// daemon's run; another found is saved with the project and `wake` is called to send it.
pub fn known(data: &Path, p: &Project, wake: fn()) -> Value {
    // An icon picked in its settings shows instead: looked for once it's cleared.
    if p.icon.is_some() {
        return Value::Null;
    }
    let key = (p.id.clone(), p.folder.clone());
    if LOOKED.lock().unwrap().insert(key) {
        let (data, p) = (data.to_path_buf(), p.clone());
        thread::spawn(move || {
            let one = SCAN.lock().unwrap_or_else(|e| e.into_inner());
            let root = brigadier_frames::canonical(&p.folder).ok();
            // A folder that isn't there now (a drive not mounted yet) keeps the one it had.
            let Some(root) = root else { return };
            let logo = find(&root).and_then(|f| {
                let from = f.strip_prefix(&root).ok()?;
                Some(from.to_string_lossy().into_owned())
            });
            drop(one);
            if logo == p.logo {
                return;
            }
            let saved = super::change(&data, |list| {
                let now = super::find(list, &p.id)?;
                if now.folder == p.folder {
                    now.logo = logo;
                }
                Ok(())
            });
            match saved {
                Ok(_) => wake(),
                Err(e) => eprintln!("{}'s logo: {e}", p.id),
            }
        });
    }
    json!(p.logo)
}

/// `folder`'s icon (canonical): the largest image of `PLACES`' kinds, else the largest file named
/// as an icon four folders down at most. Plain files and folders only, never a link, and only a
/// file inside `folder`; `FOLDERS` folders read at most.
pub(super) fn find(folder: &Path) -> Option<PathBuf> {
    let folder = &brigadier_frames::canonical(folder).ok()?;
    let mut search = Search {
        folder: folder.clone(),
        budget: FOLDERS,
        best: None,
    };
    let mut tops = vec![folder.to_path_buf()];
    for group in ["apps", "packages"] {
        let mut more = search.dirs(&folder.join(group));
        more.sort();
        tops.extend(more);
    }
    tops.truncate(1 + PACKAGES);
    for top in &tops {
        search.top(top);
    }
    // None where they're kept: a file named as one, the shallowest levels first.
    let mut level = vec![folder.to_path_buf()];
    for _ in 0..=4 {
        if search.best.is_some() || level.is_empty() {
            break;
        }
        let mut next = vec![];
        for dir in level {
            for (name, path, kind) in search.list(&dir) {
                if kind.is_file() && named(&name.to_ascii_lowercase()) {
                    search.offer(&path, false);
                } else if kind.is_dir() && !skipped(&name) {
                    next.push(path);
                }
            }
        }
        level = next;
    }
    search.best.map(|(_, best)| best)
}

struct Search {
    /// The project's folder, canonical: a file outside it, through a link, never counts.
    folder: PathBuf,
    budget: usize,
    /// The largest image yet, by its longer side in pixels.
    best: Option<(u32, PathBuf)>,
}

impl Search {
    /// `dir`'s entries, by name, path and kind: none for a link, one outside the project, a missing
    /// folder or past the budget.
    fn list(&mut self, dir: &Path) -> Vec<(String, PathBuf, fs::FileType)> {
        if self.budget == 0 || !fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir()) {
            return vec![];
        }
        // A folder under a linked one (src/ linked away, then src/app) is outside: never read, so
        // no manifest or app.json there steers the pick.
        if !brigadier_frames::canonical(dir).is_ok_and(|d| d.starts_with(&self.folder)) {
            return vec![];
        }
        self.budget -= 1;
        let entries = fs::read_dir(dir).into_iter().flatten().flatten();
        entries
            .take(ENTRIES)
            .filter_map(|e| {
                let kind = e.file_type().ok()?;
                Some((e.file_name().to_string_lossy().into_owned(), e.path(), kind))
            })
            .collect()
    }

    /// `dir`'s folders, past hidden, dependency and build ones.
    fn dirs(&mut self, dir: &Path) -> Vec<PathBuf> {
        let all = self.list(dir).into_iter();
        all.filter(|(name, _, kind)| kind.is_dir() && !skipped(name))
            .map(|(_, path, _)| path)
            .collect()
    }

    fn offer(&mut self, file: &Path, half: bool) {
        let real = brigadier_frames::canonical(file).ok();
        let Some(real) = real.filter(|r| r.starts_with(&self.folder)) else {
            return;
        };
        let Some(px) = pixels(file) else { return };
        let px = if half { px / 2 } else { px };
        if self.best.as_ref().is_none_or(|(best, _)| px > *best) {
            self.best = Some((px, real));
        }
    }

    /// Every place one top keeps an icon.
    fn top(&mut self, top: &Path) {
        for place in PLACES {
            let dir = top.join(place);
            let icons = place.ends_with("icons") || place.ends_with("favicon");
            for (name, path, kind) in self.list(&dir) {
                let lower = name.to_ascii_lowercase();
                if !kind.is_file() {
                    continue;
                } else if icons || named(&lower) {
                    self.offer(&path, false);
                } else if MANIFESTS.contains(&lower.as_str()) {
                    self.manifest(top, &dir, &path);
                } else if place.is_empty() && CONFIGS.contains(&lower.as_str()) {
                    let Some(text) = text(&path) else { continue };
                    // JSON read as such, the app's own `icon`; a script's first `icon:` as text.
                    let json: Value = match lower.ends_with(".json") {
                        true => serde_json::from_str(&text).unwrap_or_default(),
                        false => Value::Null,
                    };
                    let icon = match lower.ends_with(".json") {
                        true => json["expo"]["icon"].as_str().or(json["icon"].as_str()),
                        false => declared(&text),
                    };
                    if let Some(icon) = icon {
                        self.relative(&dir, icon, false);
                    }
                }
            }
        }
        // Xcode's asset catalogue sits beside its project or one folder in, by its target's name.
        for at in [top.to_path_buf(), top.join("ios"), top.join("macos")] {
            let entries = self.list(&at);
            let project =
                |name: &str| name.ends_with(".xcodeproj") || name.ends_with(".xcworkspace");
            if at == top && !entries.iter().any(|(name, ..)| project(name)) {
                continue;
            }
            for (name, path, kind) in entries {
                if !kind.is_dir() || project(&name) {
                    continue;
                } else if name.ends_with(".xcassets") {
                    self.catalogue(&path);
                } else if !skipped(&name) {
                    for (inner, path, kind) in self.list(&path) {
                        if kind.is_dir() && inner.ends_with(".xcassets") {
                            self.catalogue(&path);
                        }
                    }
                }
            }
        }
        // Android's launcher icons, each density's; an adaptive icon's foreground alone counts half.
        for res in ANDROID {
            for (name, path, kind) in self.list(&top.join(res)) {
                if !kind.is_dir() || !name.starts_with("mipmap-") {
                    continue;
                }
                for (name, path, kind) in self.list(&path) {
                    let launcher = name.starts_with("ic_launcher")
                        && !name.contains("monochrome")
                        && !name.contains("background");
                    if kind.is_file() && launcher {
                        self.offer(&path, name.contains("foreground"));
                    }
                }
            }
        }
    }

    fn catalogue(&mut self, dir: &Path) {
        for (name, path, kind) in self.list(dir) {
            if kind.is_dir() && name.starts_with("AppIcon") && name.ends_with(".appiconset") {
                for (_, file, kind) in self.list(&path) {
                    if kind.is_file() {
                        self.offer(&file, false);
                    }
                }
            }
        }
    }

    /// A web manifest's icons, each from the site's top: its folder when that's served as is
    /// (public/, static/, web/, the top), else public/ (Next.js serves app/manifest.json at /).
    fn manifest(&mut self, top: &Path, dir: &Path, file: &Path) {
        let served = dir == top
            || (dir.file_name())
                .is_some_and(|n| ["public", "static", "web"].contains(&&*n.to_string_lossy()));
        let root = if served {
            dir.to_path_buf()
        } else {
            top.join("public")
        };
        let manifest: Value = text(file)
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();
        for icon in manifest["icons"].as_array().into_iter().flatten() {
            if let Some(src) = icon["src"].as_str() {
                let src = src.split(['?', '#']).next().unwrap_or_default();
                self.relative(&root, src.trim_start_matches('/'), false);
            }
        }
    }

    /// `path` as a file names it, from `dir`: never a URL, nor up out of it.
    fn relative(&mut self, dir: &Path, path: &str, half: bool) {
        let path = Path::new(path);
        let plain = path
            .components()
            .all(|c| matches!(c, Component::Normal(_) | Component::CurDir));
        if plain && !path.as_os_str().is_empty() {
            self.offer(&dir.join(path), half);
        }
    }
}

fn skipped(name: &str) -> bool {
    name.starts_with('.') || SKIP.contains(&name)
}

/// Whether a file's name (lower case) is an icon's: `NAMES` alone or before `.`, `-` or `_`.
fn named(name: &str) -> bool {
    NAMES.iter().any(|n| {
        name.strip_prefix(n)
            .is_some_and(|rest| rest.starts_with(['.', '-', '_']))
    })
}

/// The first `icon` an app.json or app.config gives as text: `"icon": "./a.png"`, `icon: './a.png'`.
fn declared(text: &str) -> Option<&str> {
    let mut rest = text;
    while let Some(at) = rest.find("icon") {
        let before = rest[..at].chars().next_back();
        rest = &rest[at + 4..];
        if before.is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '-') {
            continue;
        }
        let after = rest.trim_start_matches(['"', '\'']).trim_start();
        let Some(value) = after.strip_prefix(':').map(str::trim_start) else {
            continue;
        };
        let Some(quote) = value
            .chars()
            .next()
            .filter(|c| matches!(c, '"' | '\'' | '`'))
        else {
            continue;
        };
        if let Some(end) = value[1..].find(quote) {
            return Some(&value[1..1 + end]);
        }
    }
    None
}

/// A small text file, never through a link.
fn text(file: &Path) -> Option<String> {
    let meta = fs::symlink_metadata(file).ok()?;
    if !meta.is_file() || meta.len() > TEXT_BYTES {
        return None;
    }
    fs::read_to_string(file).ok()
}

/// An image's longer side in pixels, from its header: PNG, WebP or ICO, an SVG as `SVG_PX`. None:
/// not one of them, a link, too big to show, or far from square.
fn pixels(file: &Path) -> Option<u32> {
    let meta = fs::symlink_metadata(file).ok()?;
    if !meta.is_file() || meta.len() > IMAGE_BYTES {
        return None;
    }
    let kind = file.extension()?.to_str()?.to_ascii_lowercase();
    if kind == "svg" {
        return Some(SVG_PX);
    }
    let mut b = Vec::new();
    fs::File::open(file)
        .ok()?
        .take(512)
        .read_to_end(&mut b)
        .ok()?;
    let at = |i: usize, n: usize| b.get(i..i + n);
    let le =
        |i: usize, n: usize| at(i, n).map(|s| s.iter().rev().fold(0u32, |v, x| v << 8 | *x as u32));
    let be = |i: usize| at(i, 4).map(|s| u32::from_be_bytes([s[0], s[1], s[2], s[3]]));
    let sides = match kind.as_str() {
        "png" if b.starts_with(b"\x89PNG\r\n\x1a\n") => (be(16)?, be(20)?),
        "webp" if b.starts_with(b"RIFF") && at(8, 4) == Some(b"WEBP") => match at(12, 4)? {
            b"VP8 " => (le(26, 2)? & 0x3fff, le(28, 2)? & 0x3fff),
            b"VP8L" => {
                let v = le(21, 4)?;
                (1 + (v & 0x3fff), 1 + (v >> 14 & 0x3fff))
            }
            b"VP8X" => (1 + le(24, 3)?, 1 + le(27, 3)?),
            _ => return None,
        },
        // Its directory: each image's width and height, a byte each, 0 for 256.
        "ico" if b.starts_with(&[0, 0, 1, 0]) => {
            let side = |i: usize| b.get(i).map(|&s| if s == 0 { 256 } else { s as u32 });
            let all = (0..le(4, 2)? as usize)
                .map_while(|i| side(6 + 16 * i))
                .max()?;
            (all, all)
        }
        _ => return None,
    };
    let (long, short) = (sides.0.max(sides.1) as u64, sides.0.min(sides.1) as u64);
    // Not square enough for an icon (a share card, a banner, a wordmark), or a broken header.
    (short > 0 && long <= MAX_PX && long * 4 <= short * 5).then_some(long as u32)
}
