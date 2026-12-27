//! Settings › Browser & Onboarding: which browsers are on this computer, sorted by
//! default browser and last use, and bringing sign-ins, history, bookmarks and saved passwords
//! into a Brigadier profile [D725, D729]. `brigadier-browser-data` reads and never writes a
//! source's files.

mod place;
mod read;

pub(crate) use place::Tally;

use super::{now, vault};
use brigadier_browser_data::{self as reader, Error, Family, Source};
use brigadier_core::{self as core, library::secrets};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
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
    /// Every browser brought into each profile here: `sources` has only a source profile's newest place.
    origins: BTreeMap<String, BTreeSet<String>>,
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

/// Keeps that the user refused browser `key`'s key, even when the import comes to nothing.
fn refused(data: &Path, key: &str) -> io::Result<()> {
    change_saved(data, |saved| {
        saved.browsers.entry(key.into()).or_default().denied = true
    })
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
        saved.origins.remove(profile);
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
    // Only cookies and passwords need the key: the rest can come without it.
    if matches!(state, "ready" | "needsKeychainAccess" | "noKeychainKey") {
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
                // Safari gives its passwords to no other app, only to its export file.
                "hasPasswords": profile.has_passwords && profile.family != Family::Safari,
                // One file holds both, and whether it has either isn't known before it's read.
                "hasWallet": match profile.family {
                    Family::Chromium => profile.dir.join("Web Data").exists(),
                    Family::Firefox => profile.dir.join("autofill-profiles.json").exists(),
                    Family::Safari => false,
                },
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
        // Open, it may not have written its newest sign-ins yet: Chromium does every 30 s, and as it quits.
        "open": source.family == Family::Chromium && source.profiles.first().is_some_and(reader::running),
        "profiles": profiles,
        "emptyProfiles": empty,
        "signIns": !off_limits,
        "record": merged(&records),
        "imports": saved.sources,
        "firstImport": !saved.noticed,
    })
}

/// Keeps the record of an import that is over: what `read` started, brought into `profile`. `denied`: whether the
/// browser's key was refused, none when it wasn't asked for.
fn finished(
    data: &Path,
    key: &str,
    browser: String,
    id: &str,
    profile: &str,
    denied: Option<bool>,
    record: Record,
) -> io::Result<Value> {
    let record = Record {
        at_ms: now(),
        ..record
    };
    change_saved(data, |saved| {
        saved.noticed = true;
        // The place this one replaces may be from before `origins` was kept.
        if let Some(old) = saved.sources.get(id) {
            let from = saved.origins.entry(old.into.clone()).or_default();
            from.insert(old.browser.clone());
        }
        let from = saved.origins.entry(profile.into()).or_default();
        from.insert(browser.clone());
        saved.sources.insert(
            id.into(),
            Place {
                into: profile.into(),
                at_ms: record.at_ms,
                browser,
            },
        );
        let kept = saved.browsers.entry(key.into()).or_default();
        kept.denied = denied.unwrap_or(kept.denied);
        kept.records.insert(id.into(), record.clone());
    })?;
    Ok(json!({"ok": true, "record": record}))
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
    let (tally, error) = place::bring(logins, |items| {
        vault::import_logins(data, source_label, items)
    })?;
    if error.is_some() {
        return Err(io::Error::other("Couldn't read that file."));
    }
    let skipped = tally.already + tally.left.total();
    Ok(json!({
        "ok": true,
        "imported": tally.added,
        "skipped": skipped,
        "total": tally.added + skipped,
    }))
}

/// `imports sources | origins | read <browser> <profile> [--no-cookies] [--same-import] |
/// place <browser> <profile> <kind> | finished <browser> <profile> <record> |
/// safari-zip <path> | passwords-file <path>`.
pub(super) fn run(data: &Path, profile: &str, args: &[String]) -> io::Result<Value> {
    let get = |i| crate::arg(args, i);
    let has = |flag: &str| args.iter().any(|a| a == flag);
    match get(0)? {
        "sources" => {
            let saved = read_saved(data);
            let sources: Vec<Value> = reader::sources(&home()?)
                .into_iter()
                .map(|s| listed(s, &saved))
                .collect();
            Ok(json!({"ok": true, "sources": sources}))
        }
        // The browsers each Brigadier profile had an import from, by profile.
        "origins" => {
            let saved = read_saved(data);
            let mut origins = saved.origins;
            for place in saved.sources.into_values() {
                let from = origins.entry(place.into).or_default();
                from.insert(place.browser);
            }
            Ok(json!({"ok": true, "origins": origins}))
        }
        "read" => read::read(
            data,
            &home()?,
            get(1)?,
            get(2)?,
            !has("--no-cookies"),
            has("--same-import"),
        ),
        "place" => {
            let mut report = place::place(data, get(1)?, get(2)?, profile, get(3)?)?;
            report["ok"] = json!(true);
            Ok(report)
        }
        "finished" => {
            let (key, id) = (get(1)?, get(2)?);
            let source = reader::sources(&home()?).into_iter().find(|s| s.key == key);
            let denied = source
                .iter()
                .flat_map(|s| &s.profiles)
                .find(|p| p.id == id)
                .and_then(|p| read::denied(key, p));
            let browser = source.map_or_else(|| key.to_owned(), |s| s.name);
            let record = serde_json::from_str(get(3)?)?;
            finished(data, key, browser, id, profile, denied, record)
        }
        "safari-zip" => place::safari_zip(
            data,
            profile,
            get(1)?,
            !has("--no-history"),
            !has("--no-bookmarks"),
            !has("--no-passwords"),
            !has("--no-cards"),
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
