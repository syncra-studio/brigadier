//! The browsers an import can copy from, one per installed browser, in the order Settings lists
//! them.

use std::path::{Path, PathBuf};

use crate::{Family, Layout, Profile, discover_layout};

/// The browsers listed first, by key, in this order; every other browser follows by name, and
/// the stores found only by their shape ("‹App› (Chromium)") come last.
const ORDER: &[&str] = &[
    "chrome",
    "chromium",
    "helium",
    "edge",
    "brave",
    "vivaldi",
    "opera",
    "opera-gx",
    "arc",
    "dia",
    "comet",
    "safari",
    "safari-technology-preview",
    "firefox",
    "firefox-dev",
    "firefox-nightly",
    "zen",
    "librewolf",
    "floorp",
    "waterfox",
    "orion",
    "duckduckgo",
];

/// One installed browser and the profiles found for it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Source {
    /// The browser's key, the part of its profiles' ids before the `/`, e.g. `dia`.
    pub key: String,
    /// Its display name, e.g. "Google Chrome" or "Yandex (Chromium)".
    pub name: String,
    pub family: Family,
    /// Its app (a bundle on macOS, an executable or launcher elsewhere), which exists.
    pub app_path: PathBuf,
    /// Whether this browser is currently the system's default web browser.
    pub is_default: bool,
    /// The most recent activity across this browser's profiles (Unix ms), if known.
    pub last_used_ms: Option<i64>,
    /// Its profiles, the browser's default one first, then most recently used.
    pub profiles: Vec<Profile>,
}

/// Where a browser sorts: its place in the fixed order, then other known browsers, then the
/// ones found by shape.
pub fn browser_rank(key: &str, name: &str) -> (usize, String) {
    // A Linux browser's Snap and Flatpak installs sort with the browser.
    let base = key
        .strip_suffix("-snap")
        .or_else(|| key.strip_suffix("-flatpak"))
        .unwrap_or(key);
    let rank = match ORDER.iter().position(|known| *known == base) {
        Some(at) => at,
        None if name.ends_with(" (Chromium)") => ORDER.len() + 1,
        None => ORDER.len(),
    };
    (rank, name.to_lowercase())
}

/// The installed browsers with profiles for the user whose home is `home`, on this OS, sorted by
/// default browser first, then most recently used, then rank.
pub fn sources(home: &Path) -> Vec<Source> {
    sources_layout(&Layout::current(home))
}

/// [`sources`] over macOS's folders, whichever OS this runs on, with explicit folders to look for
/// app bundles in.
pub fn sources_in(home: &Path, app_dirs: &[&Path]) -> Vec<Source> {
    sources_layout(&Layout::Macos {
        home: home.to_owned(),
        app_dirs: app_dirs.iter().map(|dir| dir.to_path_buf()).collect(),
    })
}

/// [`sources`] over the folders of `layout`, whichever OS this runs on.
pub fn sources_layout(layout: &Layout) -> Vec<Source> {
    let default_bundle = match layout {
        Layout::Macos { home, .. } => crate::default_browser::default_browser_bundle_id(home),
        _ => None,
    };
    let mut sources: Vec<Source> = Vec::new();
    for profile in discover_layout(layout) {
        let Some(app) = profile.app_path.clone().filter(|app| app.exists()) else {
            continue;
        };
        let key = profile.id.split('/').next().unwrap_or_default().to_owned();
        match sources.iter_mut().find(|source| source.key == key) {
            Some(source) => source.profiles.push(profile),
            None => {
                let is_default = default_bundle.as_deref().is_some_and(|want| {
                    crate::default_browser::app_bundle_id(&app).as_deref() == Some(want)
                });
                sources.push(Source {
                    key,
                    name: profile.browser.clone(),
                    family: profile.family,
                    app_path: app,
                    is_default,
                    last_used_ms: None,
                    profiles: vec![profile],
                });
            }
        }
    }
    for source in &mut sources {
        source.last_used_ms = source.profiles.iter().filter_map(|p| p.last_used_ms).max();
        source.profiles.sort_by(|a, b| {
            (
                !a.is_default,
                std::cmp::Reverse(a.last_used_ms.unwrap_or(0)),
                a.name.to_lowercase(),
            )
                .cmp(&(
                    !b.is_default,
                    std::cmp::Reverse(b.last_used_ms.unwrap_or(0)),
                    b.name.to_lowercase(),
                ))
        });
    }
    sources.sort_by_cached_key(|source| {
        (
            !source.is_default,
            std::cmp::Reverse(source.last_used_ms.unwrap_or(0)),
            browser_rank(&source.key, &source.name),
        )
    });
    sources
}
