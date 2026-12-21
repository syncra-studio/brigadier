//! Import's reading half: one source profile's cookies, read through `brigadier-browser-data` and handed straight
//! to the page; nothing is held here but a browser's key, for its other profiles.

use super::{Record, change_saved, running, secrets};
use brigadier_browser_data::{self as reader, ChromiumKeys, Error, Family, Profile, SecretError};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// How long a browser's key stays for the rest of its profiles: one question per browser.
const KEY_KEPT: Duration = Duration::from_secs(300);

/// A browser's key for its other profiles, keyed by Keychain service/account when present so
/// sibling channels sharing one Safe Storage entry prompt once.
static KEYS: Mutex<Option<HashMap<String, (ChromiumKeys, Instant)>>> = Mutex::new(None);

pub(super) fn keys_of(browser: &str, profile: &Profile) -> Result<ChromiumKeys, Error> {
    let cache_key = match (&profile.keychain_service, &profile.keychain_account) {
        (Some(svc), Some(acc)) => format!("{svc}\0{acc}"),
        (Some(svc), None) => svc.clone(),
        _ => browser.to_owned(),
    };
    let mut kept = KEYS.lock().unwrap_or_else(|e| e.into_inner());
    let kept = kept.get_or_insert_default();
    kept.retain(|_, (_, at)| at.elapsed() < KEY_KEPT);
    if let Some((keys, _)) = kept.get(&cache_key) {
        return Ok(keys.clone());
    }
    let keys = reader::chromium_keys(profile)?;
    kept.insert(cache_key, (keys.clone(), Instant::now()));
    Ok(keys)
}

pub(super) fn failed(reason: &str, message: String) -> Value {
    json!({"ok": true, "type": "failed", "reason": reason, "message": message})
}

/// Why `browser`'s cookies couldn't be read, as the page's reason and in plain words.
fn cookie_failure(error: &Error, browser: &str) -> Value {
    let macos = cfg!(target_os = "macos");
    let (reason, message) = match error {
        Error::Secret(SecretError::Denied) if macos => (
            "needsKeychainAccess",
            format!("macOS didn't let Brigadier use {browser}'s cookie key."),
        ),
        Error::Secret(SecretError::NotFound) if macos => (
            "noKeychainKey",
            format!("{browser}'s cookie key isn't in your Keychain."),
        ),
        Error::Secret(secret) => (
            "readFailed",
            match secret {
                SecretError::Locked => format!(
                    "Your keyring is locked, so {browser}'s cookies can't be opened. Unlock it and try again."
                ),
                SecretError::Denied => format!(
                    "{browser}'s cookie key belongs to another user, so Brigadier can't open it."
                ),
                SecretError::NotFound => format!("{browser} has no cookie key yet."),
                SecretError::NoStore => {
                    format!("This machine has no keyring holding {browser}'s cookie key.")
                }
                SecretError::Other(_) => format!("{browser}'s cookie key couldn't be read."),
            },
        ),
        Error::PermissionDenied(_) if macos => (
            "needsFullDiskAccess",
            format!("Brigadier needs Full Disk Access to read {browser}'s cookies."),
        ),
        Error::PermissionDenied(_) => (
            "readFailed",
            format!("Your system won't let Brigadier read {browser}'s cookies."),
        ),
        Error::Locked(_) => ("running", format!("{browser} is still using its cookies.")),
        _ => (
            "readFailed",
            format!("{browser}'s cookies couldn't be read ({error})."),
        ),
    };
    failed(reason, message)
}

/// Reads the cookies of profile `id` of browser `key`, with the record `place` keeps. On Windows
/// a running browser holds its files locked; on macOS and Linux databases are copied to a temp
/// folder so the browser can stay open.
pub(super) fn read(data: &Path, home: &Path, key: &str, id: &str) -> io::Result<Value> {
    let gone = || failed("gone", "That browser or profile is no longer here.".into());
    let Some(source) = reader::sources(home).into_iter().find(|s| s.key == key) else {
        return Ok(gone());
    };
    let Some(profile) = source.profiles.iter().find(|p| p.id == id) else {
        return Ok(gone());
    };
    let browser = &source.name;
    if cfg!(windows) && running(&source) {
        return Ok(failed(
            "running",
            format!("Quit {browser} first, then import again."),
        ));
    }
    if reader::key_off_limits(profile) {
        return Ok(failed(
            "readFailed",
            format!("{browser}'s cookies are locked with a key Brigadier can't use."),
        ));
    }
    // A hidden instance never asks the login keychain [D449, D736]: only cookies stored unsealed come across.
    let keys = match profile.family {
        Family::Chromium if !secrets::walled() => keys_of(&source.key, profile),
        _ => Ok(ChromiumKeys::default()),
    };
    let now_unix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64);
    let read = keys.and_then(|keys| reader::read_cookies_with_keys(profile, &keys, now_unix));
    let read = match read {
        Ok(read) => read,
        // A profile without a cookie file just brings none.
        Err(Error::NotFound(_)) => Default::default(),
        Err(error) => {
            let failure = cookie_failure(&error, browser);
            if failure["reason"] == "needsKeychainAccess" {
                change_saved(data, |saved| {
                    saved.browsers.entry(key.into()).or_default().denied = true
                })?;
            }
            return Ok(failure);
        }
    };
    // Partitioned cookies stay behind: Electron 45's cookies.set takes no partition key, and a copy without it would
    // go where the site never meant. They are embeds' and bot checks' cookies, not sign-ins.
    let cookies = read.cookies;
    let skipped_bound = read.skipped_bound;
    if cookies.is_empty() && skipped_bound == 0 && profile.family == Family::Safari {
        return Ok(failed(
            "readFailed",
            format!("There's nothing to bring from {}.", profile.name),
        ));
    }
    let record = Record {
        profiles: vec![profile.name.clone()],
        ..Record::default()
    };
    Ok(json!({
        "ok": true,
        "type": "ready",
        "cookies": cookies,
        "skippedBound": skipped_bound,
        "unreadableCookies": read.unreadable,
        "walled": secrets::walled(),
        "record": record,
    }))
}
