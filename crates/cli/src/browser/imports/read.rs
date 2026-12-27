//! Import's reading half: one source profile's cookies, read through `brigadier-browser-data` and handed straight
//! to the page; nothing is held here but a browser's key, for its other profiles.

use super::{Record, place, refused, running, secrets};
use brigadier_browser_data::{
    self as reader, ChromiumKeys, Cookies, Error, Family, Profile, SecretError,
};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// How long a browser's key stays for the rest of its profiles: one question per browser.
const KEY_KEPT: Duration = Duration::from_secs(300);

type Asked = (Result<ChromiumKeys, SecretError>, Instant);

/// A browser's key, or why it has none, so one import asks once. Kept by Keychain service/account when
/// present: sibling channels sharing one Safe Storage entry prompt once.
static KEYS: Mutex<Option<HashMap<String, Asked>>> = Mutex::new(None);

fn cache_key(browser: &str, profile: &Profile) -> String {
    match (&profile.keychain_service, &profile.keychain_account) {
        (Some(svc), Some(acc)) => format!("{svc}\0{acc}"),
        (Some(svc), None) => svc.clone(),
        _ => browser.to_owned(),
    }
}

/// Whether the user just refused the browser's key; none when it wasn't asked for. Only Chromium's counts:
/// Firefox's opens nothing but its cards.
pub(super) fn denied(browser: &str, profile: &Profile) -> Option<bool> {
    if profile.family != Family::Chromium {
        return None;
    }
    let kept = KEYS.lock().unwrap_or_else(|e| e.into_inner());
    let (keys, _) = kept.as_ref()?.get(&cache_key(browser, profile))?;
    Some(matches!(keys, Err(SecretError::Denied)))
}

/// A new import asks again for a key refused or missing before.
fn ask_again() {
    if let Some(kept) = KEYS.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        kept.retain(|_, (keys, _)| keys.is_ok());
    }
}

pub(super) fn keys_of(browser: &str, profile: &Profile) -> Result<ChromiumKeys, Error> {
    let cache_key = cache_key(browser, profile);
    let mut kept = KEYS.lock().unwrap_or_else(|e| e.into_inner());
    let kept = kept.get_or_insert_default();
    kept.retain(|_, (_, at)| at.elapsed() < KEY_KEPT);
    if let Some((keys, _)) = kept.get(&cache_key) {
        return keys.clone().map_err(Error::Secret);
    }
    let keys = match reader::chromium_keys(profile) {
        Err(Error::Secret(why)) => Err(why),
        Err(Error::Keychain(why)) => Err(why.into()),
        other => Ok(other?),
    };
    kept.insert(cache_key, (keys.clone(), Instant::now()));
    keys.map_err(Error::Secret)
}

fn failed(reason: &str, message: String) -> Value {
    json!({"ok": true, "type": "failed", "reason": reason, "message": message})
}

/// Starts an import of profile `id` of browser `key`: its cookies, what of them stays behind and why, and
/// the record `finished` keeps. `same_import`: another profile of the browser the user was just asked about.
/// On Windows a running browser holds its files locked; on macOS and Linux databases are copied to a temp
/// folder so the browser can stay open.
pub(super) fn read(
    data: &Path,
    home: &Path,
    key: &str,
    id: &str,
    include_cookies: bool,
    same_import: bool,
) -> io::Result<Value> {
    let gone = || failed("gone", "That browser or profile is no longer here.".into());
    let Some(source) = reader::sources(home).into_iter().find(|s| s.key == key) else {
        return Ok(gone());
    };
    let Some(profile) = source.profiles.iter().find(|p| p.id == id) else {
        return Ok(gone());
    };
    if cfg!(windows) && running(&source) {
        return Ok(failed(
            "running",
            format!("Quit {} first, then import again.", source.name),
        ));
    }
    if !same_import {
        ask_again();
    }
    let (read, error) = match include_cookies.then(|| cookies(key, profile)) {
        None | Some(Err(Error::NotFound(_))) => (Cookies::default(), None),
        Some(Ok(read)) => (read, None),
        Some(Err(error)) => {
            let why = place::reason(&error);
            if why == "needs_keychain_access" {
                refused(data, key)?;
            }
            // Not one opened, but they were counted.
            let read = match error {
                Error::Undecryptable(read) => *read,
                _ => Cookies::default(),
            };
            (read, Some(why))
        }
    };
    let off_limits = include_cookies && reader::key_off_limits(profile);
    let error = error.or(off_limits.then_some("key_off_limits"));
    let left = read.left_out();
    let mut cookies: Vec<Value> = read.cookies.iter().map(|c| json!(c)).collect();
    for each in &read.partitioned_cookies {
        let mut cookie = json!(each.cookie);
        cookie["partition"] = json!({
            "topLevelSite": each.top_frame_site_key,
            "hasCrossSiteAncestor": each.has_cross_site_ancestor,
        });
        cookies.push(cookie);
    }
    let record = Record {
        profiles: vec![profile.name.clone()],
        ..Record::default()
    };
    Ok(json!({
        "ok": true,
        "type": "ready",
        "cookies": cookies,
        "left": left,
        "error": error,
        "walled": secrets::walled(),
        "record": record,
    }))
}

fn cookies(key: &str, profile: &Profile) -> Result<Cookies, Error> {
    if !profile.has_cookies || reader::key_off_limits(profile) {
        return Ok(Cookies::default());
    }
    let keys = match profile.family {
        // A hidden instance never asks the login keychain [D449, D736]: only cookies stored unsealed come across.
        Family::Chromium if !secrets::walled() => keys_of(key, profile)?,
        _ => ChromiumKeys::default(),
    };
    let now_unix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64);
    reader::read_cookies_with_keys(profile, &keys, now_unix)
}
