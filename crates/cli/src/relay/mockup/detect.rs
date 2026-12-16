//! Finds the web app a session's folder already has: its UI kit, its theme CSS, and whether
//! Tailwind 4 builds it, which scans only folders its CSS names.

use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

/// Where a repository keeps its web app, its own folder first.
const ROOTS: [&str; 8] = [
    "",
    "app/ui",
    "apps/web",
    "web",
    "frontend",
    "client",
    "packages/ui",
    "ui",
];
const KITS: [&str; 11] = [
    "react",
    "next",
    "vite",
    "vue",
    "nuxt",
    "svelte",
    "solid-js",
    "astro",
    "@angular/core",
    "tailwindcss",
    "storybook",
];
const COMPONENTS: [&str; 5] = [
    "components",
    "src/components",
    "app/components",
    "lib/components",
    "src/lib/components",
];
const CSS: [&str; 20] = [
    "src/theme.css",
    "src/index.css",
    "src/globals.css",
    "src/app.css",
    "src/main.css",
    "src/style.css",
    "src/styles.css",
    "src/styles/globals.css",
    "src/styles/global.css",
    "src/styles/theme.css",
    "src/styles/index.css",
    "src/app/globals.css",
    "src/assets/main.css",
    "app/globals.css",
    "app/app.css",
    "app/assets/css/main.css",
    "assets/css/main.css",
    "styles/globals.css",
    "globals.css",
    "theme.css",
];

pub(super) struct App {
    pub root: PathBuf,
    /// What gave it away, in words: `react, vite`, or its components folder.
    pub kit: String,
    pub tailwind4: bool,
    /// Its theme or global CSS.
    pub css: Option<PathBuf>,
}

/// The web app in `cwd`, a usual subfolder of it, or a folder right under `apps` or `packages`: the
/// first with its theme, else the first.
pub(super) fn detect_app(cwd: &Path) -> Option<App> {
    let mut found: Vec<App> = (ROOTS.iter())
        .filter_map(|r| detect_at(&cwd.join(r), cwd))
        .collect();
    for group in ["apps", "packages"] {
        let entries = fs::read_dir(cwd.join(group)).into_iter().flatten();
        let mut dirs: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
        dirs.sort();
        // Vite alone also builds servers and libraries.
        let apps = dirs.iter().filter_map(|d| detect_at(d, cwd));
        found.extend(apps.filter(|a| a.kit != "vite" || a.css.is_some()));
    }
    let at = found.iter().position(|a| a.css.is_some()).unwrap_or(0);
    (!found.is_empty()).then(|| found.swap_remove(at))
}

/// The web app right in `root`, in the repository at `cwd`, whose package.json may hold its packages.
pub(super) fn detect_at(root: &Path, cwd: &Path) -> Option<App> {
    let (own, top) = (packages(root), packages(cwd));
    let css = theme(root);
    let components = COMPONENTS.iter().find(|d| root.join(d).is_dir());
    let mut kits = kits(&own);
    if kits.is_empty() {
        let components = components.filter(|_| css.is_some())?;
        kits = self::kits(&top);
        kits.push(components);
    }
    let version = |name| own.iter().chain(&top).find(|(n, _)| n == name);
    let major = version("tailwindcss").and_then(|(_, v)| v.chars().find(char::is_ascii_digit));
    let tailwind4 = match major {
        Some('4') => true,
        Some('1'..='3') => false,
        // `latest`, a catalog's, or none: its plugin or its CSS tells.
        _ => {
            version("@tailwindcss/vite").is_some()
                || version("@tailwindcss/postcss").is_some()
                || css.as_deref().is_some_and(imports_tailwind)
        }
    };
    Some(App {
        root: root.to_path_buf(),
        kit: kits.join(", "),
        tailwind4,
        css,
    })
}

/// A package.json's packages with their versions.
fn packages(dir: &Path) -> Vec<(String, String)> {
    let read = fs::read(dir.join("package.json")).ok();
    let json: Value = read
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    ["dependencies", "devDependencies", "peerDependencies"]
        .iter()
        .filter_map(|k| json[k].as_object())
        .flatten()
        .map(|(name, v)| (name.clone(), v.as_str().unwrap_or("").to_string()))
        .collect()
}

fn kits(packages: &[(String, String)]) -> Vec<&'static str> {
    let has = |name: &str| packages.iter().any(|(n, _)| n == name);
    // A phone app's kit draws no web page.
    if has("react-native") && !has("react-dom") && !has("react-native-web") {
        return Vec::new();
    }
    KITS.into_iter()
        .filter(|k| match *k {
            "storybook" => has(k) || packages.iter().any(|(n, _)| n.starts_with("@storybook/")),
            _ => has(k),
        })
        .collect()
}

/// The CSS the app loads: the one that brings Tailwind in, as its classes come only from there.
fn theme(root: &Path) -> Option<PathBuf> {
    let found: Vec<PathBuf> = (CSS.iter().map(|c| root.join(c)))
        .filter(|p| p.is_file())
        .collect();
    let tailwind = found.iter().find(|p| imports_tailwind(p));
    tailwind.or(found.first()).cloned()
}

fn imports_tailwind(css: &Path) -> bool {
    fs::read_to_string(css).is_ok_and(|text| {
        text.lines().any(|l| {
            let l = l.trim_start();
            l.starts_with("@import \"tailwindcss") || l.starts_with("@import 'tailwindcss")
        })
    })
}
