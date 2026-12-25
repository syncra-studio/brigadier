//! Finds Firefox and the browsers built on it, with every profile of theirs.
//!
//! Folders come from each browser's own source: `nsXREDirProvider.cpp`, its installer and its
//! Flatpak or Snap recipe.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use super::passwords;
use crate::layout::join_rel;
use crate::sqlite::{each_row, open_copy};
use crate::{Error, Family, Layout, LeftOut, Profile, app_path, probe};

/// Browsers sharing one data folder.
struct Gecko {
    /// Under `~/Library/Application Support`.
    macos: &'static str,
    /// Under `%APPDATA%`.
    windows: &'static str,
    /// Under the home folder.
    linux: &'static str,
    /// Under `$XDG_CONFIG_HOME`, where newer versions start when the older folder isn't there.
    linux_config: Option<&'static str>,
    /// The snap's name; its home folder is `~/snap/<name>/common`.
    snap: Option<&'static str>,
    flatpak: &'static str,
    /// The first is the one a profile counts as when nothing says otherwise.
    editions: &'static [Edition],
}

struct Edition {
    browser: &'static str,
    key: &'static str,
    /// App bundles on macOS.
    bundles: &'static [&'static str],
    /// The executable on Windows, under a Program Files folder.
    windows: &'static str,
    /// Launchers on Linux's `$PATH`, which name the package folder too.
    bins: &'static [&'static str],
}

const KNOWN: &[Gecko] = &[
    Gecko {
        macos: "Firefox",
        windows: "Mozilla/Firefox",
        linux: ".mozilla/firefox",
        linux_config: Some("mozilla/firefox"),
        snap: Some("firefox"),
        flatpak: "org.mozilla.firefox",
        editions: &[
            Edition {
                browser: "Firefox",
                key: "firefox",
                bundles: &["Firefox.app"],
                windows: "Mozilla Firefox/firefox.exe",
                bins: &["firefox", "firefox-esr"],
            },
            Edition {
                browser: "Firefox Developer Edition",
                key: "firefox-dev",
                bundles: &["Firefox Developer Edition.app"],
                windows: "Firefox Developer Edition/firefox.exe",
                bins: &["firefox-devedition", "firefox-developer-edition"],
            },
            Edition {
                browser: "Firefox Nightly",
                key: "firefox-nightly",
                bundles: &["Firefox Nightly.app"],
                windows: "Firefox Nightly/firefox.exe",
                bins: &["firefox-nightly"],
            },
        ],
    },
    Gecko {
        macos: "zen",
        windows: "zen",
        linux: ".zen",
        linux_config: Some("zen"),
        snap: None,
        flatpak: "app.zen_browser.zen",
        editions: &[Edition {
            browser: "Zen",
            key: "zen",
            bundles: &["Zen.app", "Twilight.app"],
            windows: "Zen Browser/zen.exe",
            bins: &["zen", "zen-browser"],
        }],
    },
    Gecko {
        macos: "librewolf",
        windows: "librewolf",
        linux: ".librewolf",
        linux_config: Some("librewolf/librewolf"),
        snap: None,
        flatpak: "io.gitlab.librewolf-community",
        editions: &[Edition {
            browser: "LibreWolf",
            key: "librewolf",
            bundles: &["LibreWolf.app"],
            windows: "LibreWolf/librewolf.exe",
            bins: &["librewolf"],
        }],
    },
    Gecko {
        macos: "Floorp",
        windows: "Floorp",
        linux: ".floorp",
        linux_config: Some("floorp"),
        snap: None,
        flatpak: "one.ablaze.floorp",
        editions: &[Edition {
            browser: "Floorp",
            key: "floorp",
            bundles: &["Floorp.app"],
            windows: "Ablaze Floorp/floorp.exe",
            bins: &["floorp"],
        }],
    },
    Gecko {
        macos: "Waterfox",
        windows: "Waterfox",
        linux: ".waterfox",
        linux_config: None,
        snap: None,
        flatpak: "net.waterfox.waterfox",
        editions: &[Edition {
            browser: "Waterfox",
            key: "waterfox",
            bundles: &["Waterfox.app"],
            windows: "Waterfox/waterfox.exe",
            bins: &["waterfox"],
        }],
    },
];

/// Whether `key` is one of these browsers'.
pub(crate) fn is_known_key(key: &str) -> bool {
    KNOWN
        .iter()
        .flat_map(|gecko| gecko.editions)
        .any(|edition| edition.key == key)
}

/// The browser a profile belongs to, and its app when that's installed.
struct Owner {
    browser: String,
    key: String,
    app: Option<PathBuf>,
}

pub(crate) fn discover(layout: &Layout) -> Vec<Profile> {
    let mut out = Vec::new();
    for gecko in KNOWN {
        let mut seen = HashSet::new();
        let mut native = |root: PathBuf| {
            add_root(&root, &mut seen, &mut out, &|dir| {
                native_owner(gecko, layout, dir)
            });
        };
        match layout {
            Layout::Macos { home, .. } => {
                native(home.join("Library/Application Support").join(gecko.macos));
            }
            Layout::Windows {
                roaming_app_data, ..
            } => native(join_rel(roaming_app_data, gecko.windows)),
            Layout::Linux {
                home,
                config_home,
                snap_bin,
                flatpak_bin,
                ..
            } => {
                native(home.join(gecko.linux));
                if let Some(config) = gecko.linux_config {
                    native(config_home.join(config));
                }
                let first = &gecko.editions[0];
                let mut packed = |roots: Vec<PathBuf>, kind: &str, bin: &[PathBuf], name: &str| {
                    for root in roots {
                        add_root(&root, &mut seen, &mut out, &|_| Owner {
                            browser: format!("{} ({kind})", first.browser),
                            key: format!("{}-{}", first.key, kind.to_lowercase()),
                            app: installed(bin, &[name]),
                        });
                    }
                };
                if let Some(snap) = gecko.snap {
                    let home = home.join("snap").join(snap).join("common");
                    packed(vec![home.join(gecko.linux)], "Snap", snap_bin, snap);
                }
                let home = home.join(".var/app").join(gecko.flatpak);
                let mut roots = vec![home.join(gecko.linux)];
                roots.extend(gecko.linux_config.map(|dir| home.join("config").join(dir)));
                packed(roots, "Flatpak", flatpak_bin, gecko.flatpak);
            }
        }
    }
    out
}

fn installed(dirs: &[PathBuf], names: &[&str]) -> Option<PathBuf> {
    let dirs: Vec<&Path> = dirs.iter().map(PathBuf::as_path).collect();
    app_path(&dirs, names).filter(|path| path.exists())
}

/// Which edition last opened the profile at `dir`: it leaves its own folder in the profile. When
/// that one is gone, the first edition installed can open the profile instead.
fn native_owner(gecko: &Gecko, layout: &Layout, dir: &Path) -> Owner {
    let find = |edition: &Edition| match layout {
        Layout::Macos { app_dirs, .. } => installed(app_dirs, edition.bundles),
        Layout::Windows { app_dirs, .. } => installed(app_dirs, &[edition.windows]),
        Layout::Linux { path_dirs, .. } => installed(path_dirs, edition.bins),
    };
    let last = sections(&dir.join("compatibility.ini"))
        .iter()
        .find_map(|section| section.get("LastPlatformDir").map(PathBuf::from));
    // Its app, and the name of the bundle or folder it's in.
    let (last_app, last_name) = match (layout, &last) {
        (Layout::Macos { .. }, Some(last)) => {
            let app = last
                .ancestors()
                .find(|dir| dir.extension().is_some_and(|ext| ext == "app"));
            (app.map(Path::to_owned), app.and_then(Path::file_name))
        }
        (_, Some(last)) => (None, last.file_name()),
        (_, None) => (None, None),
    };
    let matches = |edition: &Edition, name: &str| match layout {
        Layout::Macos { .. } => edition.bundles.contains(&name),
        Layout::Windows { .. } => edition
            .windows
            .split('/')
            .next()
            .is_some_and(|folder| folder.eq_ignore_ascii_case(name)),
        Layout::Linux { .. } => edition.bins.contains(&name),
    };
    let last_name = last_name.map(|name| name.to_string_lossy());
    let opened = last_name
        .as_deref()
        .and_then(|name| gecko.editions.iter().find(|edition| matches(edition, name)));
    let foreign = opened.is_none()
        && last_name.as_deref().is_some_and(|name| {
            KNOWN
                .iter()
                .flat_map(|other| other.editions)
                .any(|edition| matches(edition, name))
        });
    let own = opened.unwrap_or(&gecko.editions[0]);
    // The real install, which the user may keep somewhere else.
    let own_app = (!foreign)
        .then(|| match (layout, &last) {
            (Layout::Windows { .. }, Some(last)) => {
                Path::new(own.windows).file_name().map(|exe| last.join(exe))
            }
            _ => last_app,
        })
        .flatten()
        .filter(|app| app.exists())
        .or_else(|| find(own));
    let (edition, app) = match own_app {
        Some(app) => (own, Some(app)),
        None => gecko
            .editions
            .iter()
            .find_map(|edition| Some((edition, Some(find(edition)?))))
            .unwrap_or((own, None)),
    };
    Owner {
        browser: edition.browser.to_owned(),
        key: edition.key.to_owned(),
        app,
    }
}

/// One profile a browser lists.
struct Listed {
    name: String,
    dir: PathBuf,
    is_default: bool,
}

/// Adds the profiles listed in the data folder `root`, each folder once.
fn add_root(
    root: &Path,
    seen: &mut HashSet<PathBuf>,
    out: &mut Vec<Profile>,
    owner: &dyn Fn(&Path) -> Owner,
) {
    // macOS shuts some browsers' folders to other apps. The browser still shows, as one that needs
    // Full Disk Access.
    if probe(&root.join("profiles.ini")) == (true, false) {
        let refused = Listed {
            name: "Default".to_owned(),
            dir: root.join("default"),
            is_default: true,
        };
        out.push(profile(refused, owner(root), true));
        return;
    }
    for listed in listed(root) {
        let same = std::fs::canonicalize(&listed.dir).unwrap_or_else(|_| listed.dir.clone());
        if listed.dir.is_dir() && seen.insert(same) {
            let owner = owner(&listed.dir);
            let found = profile(listed, owner, false);
            if found.has_cookies || found.has_history || found.has_passwords {
                out.push(found);
            }
        }
    }
}

fn profile(listed: Listed, owner: Owner, refused: bool) -> Profile {
    let Listed {
        name,
        dir,
        is_default,
    } = listed;
    let stores = [
        dir.join("cookies.sqlite"),
        dir.join("places.sqlite"),
        passwords::store(&dir),
    ];
    let [cookies, places, logins] = stores.each_ref().map(|path| probe(path));
    let last_used_ms = stores
        .iter()
        .filter_map(|path| std::fs::metadata(path).ok()?.modified().ok())
        .filter_map(|at| at.duration_since(UNIX_EPOCH).ok())
        .filter_map(|at| i64::try_from(at.as_millis()).ok())
        .max();
    let dir_name = dir.file_name().unwrap_or_default().to_string_lossy();
    Profile {
        id: format!("{}/{dir_name}", owner.key),
        browser: owner.browser,
        name,
        family: Family::Firefox,
        app_path: owner.app,
        keychain_service: None,
        keychain_account: None,
        local_state: None,
        linux_secret_application: None,
        has_cookies: refused || cookies.0,
        has_history: refused || places.0,
        has_bookmarks: refused || places.0,
        has_passwords: refused || logins.0,
        readable: !refused && [cookies, places, logins].iter().all(|(is, ok)| !is || *ok),
        is_default,
        last_used_ms,
        dir,
    }
}

/// Every profile `profiles.ini` names, and those of its profile groups, which newer versions
/// list in a database of their own.
fn listed(root: &Path) -> Vec<Listed> {
    let sections = sections(&root.join("profiles.ini"));
    // An absolute path stays as it is.
    let place = |path: &str| root.join(path);
    // Each installed edition has its own default; older versions had one for all.
    let defaults: Vec<PathBuf> = sections
        .iter()
        .filter(|section| section.name.starts_with("Install"))
        .filter_map(|section| section.get("Default").map(place))
        .collect();
    let mut out: Vec<Listed> = Vec::new();
    for section in &sections {
        let Some(path) = section
            .get("Path")
            .filter(|_| section.name.starts_with("Profile"))
        else {
            continue;
        };
        let dir = place(path);
        out.push(Listed {
            name: section.get("Name").unwrap_or(path).to_owned(),
            is_default: if defaults.is_empty() {
                section.get("Default") == Some("1")
            } else {
                defaults.contains(&dir)
            },
            dir,
        });
    }
    for id in sections.iter().filter_map(|section| section.get("StoreID")) {
        let store = root.join("Profile Groups").join(format!("{id}.sqlite"));
        let members = match group(&store) {
            Ok(members) => members,
            Err(Error::NotFound(_)) => continue,
            Err(err) => {
                tracing::warn!("a Firefox profile group couldn't be read: {err}");
                continue;
            }
        };
        for (path, name) in members {
            let dir = place(&path);
            match out.iter_mut().find(|listed| listed.dir == dir) {
                Some(listed) => listed.name = name,
                None => out.push(Listed {
                    name,
                    is_default: defaults.contains(&dir),
                    dir,
                }),
            }
        }
    }
    out
}

/// The path and name of each profile in a group.
fn group(store: &Path) -> Result<Vec<(String, String)>, Error> {
    let mut out = Vec::new();
    each_row(
        &open_copy(store)?,
        "SELECT path, name FROM Profiles",
        &mut LeftOut::default(),
        |row, _| {
            out.push((row.get(0)?, row.get(1)?));
            Ok(())
        },
    )?;
    Ok(out)
}

/// One `[section]` of an ini file.
struct Section {
    name: String,
    values: Vec<(String, String)>,
}

impl Section {
    fn get(&self, key: &str) -> Option<&str> {
        self.values
            .iter()
            .find(|(name, value)| name == key && !value.is_empty())
            .map(|(_, value)| value.as_str())
    }
}

/// The sections of the ini file at `path`; none when it can't be read.
fn sections(path: &Path) -> Vec<Section> {
    let data = std::fs::read(path).unwrap_or_default();
    let mut out: Vec<Section> = Vec::new();
    for line in String::from_utf8_lossy(&data).lines().map(str::trim) {
        if let Some(name) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
            out.push(Section {
                name: name.to_owned(),
                values: Vec::new(),
            });
        } else if let (Some(section), Some((key, value))) = (out.last_mut(), line.split_once('=')) {
            let pair = (key.trim().to_owned(), value.trim().to_owned());
            section.values.push(pair);
        }
    }
    out
}
