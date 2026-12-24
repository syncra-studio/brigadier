//! Settings › Browser & Onboarding: which browsers are on this computer, sorted by
//! default browser and last use, and bringing sign-ins, history, bookmarks and saved passwords
//! into a Brigadier profile [D725, D729]. `brigadier-browser-data` reads and never writes a
//! source's files.

mod read;

use super::history::{self, IMPORT_HISTORY_LIMIT};
use super::store::Store;
use super::{now, vault};
use brigadier_browser_data::{self as reader, Error, Family, Source};
use brigadier_core::{self as core, library::secrets};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::{fs, io};

/// One source profile's last import: when, and its name. Older records' cookie counts and site lists are ignored.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Record {
    at_ms: i64,
    profiles: Vec<String>,
}

/// What's kept of imports: each browser's last per source profile, each source profile's place here, the notice seen.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Saved {
    browsers: BTreeMap<String, Browser>,
    /// By source profile id (`<browser key>/<profile>`).
    sources: BTreeMap<String, Place>,
    noticed: bool,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Browser {
    records: BTreeMap<String, Record>,
    denied: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Place {
    into: String,
    at_ms: i64,
    browser: String,
}

fn saved_file(data: &Path) -> PathBuf {
    data.join("browser").join("browser-imports.json")
}

fn read_saved(data: &Path) -> Saved {
    fs::read(saved_file(data))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// When sign-ins were last brought in (ms), 0 for never.
pub(crate) fn imported(data: &Path) -> u64 {
    let newest = read_saved(data).sources.values().map(|p| p.at_ms).max();
    newest.unwrap_or(0).max(0) as u64
}

fn change_saved(data: &Path, change: impl FnOnce(&mut Saved)) -> io::Result<()> {
    let mut saved = read_saved(data);
    change(&mut saved);
    core::write_atomic(&saved_file(data), &serde_json::to_vec(&saved)?)
}

/// Removes import records targeting a deleted Brigadier profile so browser cards stay accurate.
pub(super) fn forget_profile(data: &Path, profile: &str) {
    let _ = change_saved(data, |saved| {
        let gone: Vec<String> = saved
            .sources
            .iter()
            .filter(|(_, place)| place.into == profile)
            .map(|(k, _)| k.clone())
            .collect();
        for key in &gone {
            saved.sources.remove(key);
        }
        for browser in saved.browsers.values_mut() {
            for key in &gone {
                browser.records.remove(key);
            }
        }
    });
}

/// A browser's row: its source profiles' last imports summed up, naming each. None with none.
fn merged(records: &[&Record]) -> Option<Record> {
    Some(Record {
        at_ms: records.iter().map(|r| r.at_ms).max()?,
        profiles: records.iter().flat_map(|r| r.profiles.clone()).collect(),
    })
}

/// Whether a browser is open and would block reading. On macOS and Linux databases are copied to
/// a temp folder first, so running browsers stay open; only Windows requires quitting.
fn running(source: &Source) -> bool {
    cfg!(windows)
        && source.family != Family::Safari
        && source.profiles.first().is_some_and(reader::running)
}

/// Whether the browser's key can be asked for, without asking: only macOS has a question to ask.
fn key_state(source: &Source) -> Option<&'static str> {
    let profile = source.profiles.first()?;
    // A hidden instance never asks the login keychain [D449, D736].
    if !cfg!(target_os = "macos")
        || source.family != Family::Chromium
        || reader::key_off_limits(profile)
        || secrets::walled()
    {
        return None;
    }
    #[cfg(target_os = "macos")]
    return match reader::chromium_password_exists(
        profile.keychain_service.as_deref()?,
        profile.keychain_account.as_deref(),
    ) {
        Ok(true) => None,
        Ok(false) => Some("noKeychainKey"),
        Err(_) => Some("unavailable"),
    };
    #[cfg(not(target_os = "macos"))]
    None
}

/// One browser as the page lists it.
fn listed(source: Source, saved: &Saved) -> Value {
    let browser = saved.browsers.get(&source.key);
    let mut state = if running(&source) {
        "running"
    } else if source.profiles.iter().any(|p| !p.readable) {
        if cfg!(target_os = "macos") {
            "needsFullDiskAccess"
        } else {
            "unavailable"
        }
    } else {
        key_state(&source).unwrap_or(if browser.is_some_and(|b| b.denied) {
            "needsKeychainAccess"
        } else {
            "ready"
        })
    };
    let off_limits = source.profiles.iter().any(reader::key_off_limits);
    let (mut profiles, mut empty) = (vec![], vec![]);
    if state == "ready" || state == "needsKeychainAccess" {
        for profile in &source.profiles {
            let cookies = if profile.has_cookies {
                match reader::count_cookies(profile) {
                    Ok(n) => Some(n),
                    Err(Error::PermissionDenied(_)) => {
                        state = "needsFullDiskAccess";
                        (profiles, empty) = (vec![], vec![]);
                        break;
                    }
                    Err(_) => None,
                }
            } else {
                Some(0)
            };
            let is_empty = cookies == Some(0)
                && !profile.has_history
                && !profile.has_bookmarks
                && !profile.has_passwords;
            if is_empty {
                empty.push(profile.name.clone());
                continue;
            }
            profiles.push(json!({
                "id": profile.id,
                "name": profile.name,
                "cookies": cookies,
                "isDefault": profile.is_default,
                "lastUsedMs": profile.last_used_ms,
                "hasCookies": profile.has_cookies,
                "hasHistory": profile.has_history,
                "hasBookmarks": profile.has_bookmarks,
                "hasPasswords": profile.has_passwords,
            }));
        }
    }
    let records: Vec<&Record> = browser
        .map(|b| b.records.values().collect())
        .unwrap_or_default();
    let keychain_service = source
        .profiles
        .first()
        .and_then(|p| p.keychain_service.clone());
    json!({
        "key": source.key,
        "name": source.name,
        "appPath": source.app_path,
        "family": match source.family {
            Family::Chromium => "chromium",
            Family::Safari => "safari",
            Family::Firefox => "firefox",
        },
        "isDefault": source.is_default,
        "lastUsedMs": source.last_used_ms,
        "supportsZip": source.family == Family::Safari,
        "keychainService": keychain_service,
        "state": state,
        "profiles": profiles,
        "emptyProfiles": empty,
        "signIns": !off_limits,
        "record": merged(&records),
        "imports": saved.sources,
        "firstImport": !saved.noticed,
    })
}

struct PlaceFlags {
    open: bool,
    include_history: bool,
    include_bookmarks: bool,
    include_passwords: bool,
}

/// After `read`, into Brigadier profile `profile`: copies site storage, imports history and
/// bookmarks into `browser.sqlite`, and (for Chromium) decrypts `Login Data` directly into
/// Brigadier's Keychain-backed credential store so secrets never leave Rust.
fn place(
    data: &Path,
    key: &str,
    id: &str,
    profile: &str,
    flags: PlaceFlags,
    record: Record,
) -> io::Result<Value> {
    let home = home()?;
    let source = reader::sources(&home).into_iter().find(|s| s.key == key);
    let dir = source
        .as_ref()
        .and_then(|s| s.profiles.iter().find(|p| p.id == id));
    let site_storage =
        match dir.filter(|p| p.family == Family::Chromium && !reader::key_off_limits(p)) {
            Some(from) => {
                let place = if flags.open {
                    "browser-import-staged"
                } else {
                    "Partitions"
                };
                let into = data
                    .join("chromium")
                    .join(place)
                    .join(format!("browser-profile-{profile}"));
                reader::copy_site_storage(&from.dir, &into).map_err(io::Error::other)?;
                Some(if flags.open { "nextStart" } else { "copied" })
            }
            None => None,
        };

    let mut history_count = 0usize;
    let mut bookmarks_count = 0usize;
    let mut passwords_count = 0usize;

    if let Some(src_profile) = dir {
        let folder = data.join("browser").join(profile);
        fs::create_dir_all(&folder)?;
        let store = Store::open(&folder.join("browser.sqlite"))?;
        if flags.include_history
            && let Ok(entries) = reader::read_history(src_profile, IMPORT_HISTORY_LIMIT)
        {
            history_count = history::import_history(&store, &entries).unwrap_or(0);
        }
        if flags.include_bookmarks
            && let Ok(bookmarks) = reader::read_bookmarks(src_profile)
        {
            bookmarks_count = history::import_bookmarks(&store, &bookmarks).unwrap_or(0);
        }
        if flags.include_passwords
            && src_profile.family == Family::Chromium
            && !reader::key_off_limits(src_profile)
            && !secrets::walled()
            && let Ok(keys) = read::keys_of(key, src_profile)
            && let Ok(pw) = reader::read_passwords_with_keys(src_profile, &keys)
        {
            let browser_name = source.as_ref().map_or(key, |s| s.name.as_str());
            passwords_count = vault::import_logins(data, browser_name, &pw.logins)
                .map(|(n, _)| n)
                .unwrap_or(0);
        }
    }

    let record = Record {
        at_ms: now(),
        ..record
    };
    let browser = source.map_or_else(|| key.to_owned(), |s| s.name);
    change_saved(data, |saved| {
        saved.noticed = true;
        saved.sources.insert(
            id.into(),
            Place {
                into: profile.into(),
                at_ms: record.at_ms,
                browser,
            },
        );
        let kept = saved.browsers.entry(key.into()).or_default();
        kept.denied = false;
        kept.records.insert(id.into(), record.clone());
    })?;
    Ok(json!({
        "ok": true,
        "type": "done",
        "record": record,
        "siteStorage": site_storage,
        "historyCount": history_count,
        "bookmarksCount": bookmarks_count,
        "passwordsCount": passwords_count,
    }))
}

/// Imports a Safari `Export Browsing Data to File…` ZIP into `profile` without Full Disk Access.
fn safari_zip(
    data: &Path,
    profile: &str,
    zip_path: &str,
    include_history: bool,
    include_bookmarks: bool,
    include_passwords: bool,
) -> io::Result<Value> {
    let archive = reader::read_safari_zip(Path::new(zip_path)).map_err(io::Error::other)?;
    let folder = data.join("browser").join(profile);
    fs::create_dir_all(&folder)?;
    let store = Store::open(&folder.join("browser.sqlite"))?;
    let history_count = if include_history {
        history::import_history(&store, &archive.history)?
    } else {
        0
    };
    let bookmarks_count = if include_bookmarks {
        history::import_bookmarks(&store, &archive.bookmarks)?
    } else {
        0
    };
    let passwords_count = if include_passwords {
        vault::import_logins(data, "Safari", &archive.logins)
            .map(|(n, _)| n)
            .unwrap_or(0)
    } else {
        0
    };
    let record = Record {
        at_ms: now(),
        profiles: vec!["Safari Export".to_owned()],
    };
    change_saved(data, |saved| {
        saved.noticed = true;
        saved.sources.insert(
            "safari/zip".into(),
            Place {
                into: profile.into(),
                at_ms: record.at_ms,
                browser: "Safari".to_owned(),
            },
        );
        let kept = saved.browsers.entry("safari".into()).or_default();
        kept.records.insert("safari/zip".into(), record.clone());
    })?;
    Ok(json!({
        "ok": true,
        "type": "done",
        "record": record,
        "historyCount": history_count,
        "bookmarksCount": bookmarks_count,
        "passwordsCount": passwords_count,
    }))
}

/// Imports logins from a password manager's CSV or JSON export file, told apart by its first character.
fn passwords_file(data: &Path, file_path: &str, source_label: &str) -> io::Result<Value> {
    let text = fs::read_to_string(file_path)?;
    let text = text.trim_start_matches('\u{feff}');
    let logins = if text.trim_start().starts_with(['{', '[']) {
        reader::parse_credential_exchange_json(text)
    } else {
        reader::parse_passwords_csv(text)
    };
    let (imported, skipped) = vault::import_logins(data, source_label, &logins)?;
    Ok(json!({
        "ok": true,
        "imported": imported,
        "skipped": skipped,
        "total": logins.len(),
    }))
}

/// `imports sources | origins | read <browser> <profile> | place ... | safari-zip <path> | passwords-file <path>`.
pub(super) fn run(data: &Path, profile: &str, args: &[String]) -> io::Result<Value> {
    let get = |i| crate::arg(args, i);
    match get(0)? {
        "sources" => {
            let saved = read_saved(data);
            let sources: Vec<Value> = reader::sources(&home()?)
                .into_iter()
                .map(|s| listed(s, &saved))
                .collect();
            Ok(json!({"ok": true, "sources": sources}))
        }
        // The browser each Brigadier profile last had an import from, by profile.
        "origins" => {
            let mut latest: BTreeMap<String, &Place> = BTreeMap::new();
            let saved = read_saved(data);
            for place in saved.sources.values() {
                if latest
                    .get(&place.into)
                    .is_none_or(|p| p.at_ms <= place.at_ms)
                {
                    latest.insert(place.into.clone(), place);
                }
            }
            let origins: BTreeMap<_, _> = latest
                .into_iter()
                .map(|(p, place)| (p, place.browser.clone()))
                .collect();
            Ok(json!({"ok": true, "origins": origins}))
        }
        "read" => read::read(data, &home()?, get(1)?, get(2)?),
        "place" => place(
            data,
            get(1)?,
            get(2)?,
            profile,
            PlaceFlags {
                open: args.iter().any(|a| a == "--open"),
                include_history: !args.iter().any(|a| a == "--no-history"),
                include_bookmarks: !args.iter().any(|a| a == "--no-bookmarks"),
                include_passwords: !args.iter().any(|a| a == "--no-passwords"),
            },
            serde_json::from_str(get(3)?)?,
        ),
        "safari-zip" => safari_zip(
            data,
            profile,
            get(1)?,
            !args.iter().any(|a| a == "--no-history"),
            !args.iter().any(|a| a == "--no-bookmarks"),
            !args.iter().any(|a| a == "--no-passwords"),
        ),
        "passwords-file" => passwords_file(
            data,
            get(1)?,
            args.get(2)
                .filter(|a| !a.starts_with("--"))
                .map_or("Apple Passwords", String::as_str),
        ),
        _ => Err(io::Error::other("Unknown browser imports operation")),
    }
}

/// HOME first: a hidden instance's throwaway one is where it looks, so it never reads the user's
/// browsers. Else the profile folder, as on Windows.
fn home() -> io::Result<PathBuf> {
    (std::env::var_os("HOME").map(PathBuf::from))
        .or_else(std::env::home_dir)
        .ok_or_else(|| io::Error::other("No home folder"))
}
