//! Import's writing half: each kind of data goes into a Brigadier profile on its own, so one that fails never stops
//! the others, and says what it came to. Passwords go straight to Brigadier's vault, so they never leave Rust.

use super::super::store::Store;
use super::super::{history, now, vault};
use super::{Record, home, read, refused, secrets};
use brigadier_browser_data::{
    self as reader, Error, Family, LeftOut, Profile, Readout, SecretError,
};
use serde_json::{Value, json};
use std::fs;
use std::io::{self, Write};
use std::path::Path;

/// What one kind of data came to. What the source had is `added`, `already` and `left` together.
#[derive(Default)]
pub(crate) struct Tally {
    pub(crate) added: usize,
    /// Here before this import, updated where the source knew more.
    pub(crate) already: usize,
    pub(crate) left: LeftOut,
}

/// One kind's report, as the page shows it. `error`: a reason the page has words for.
fn report(kind: &str, tally: Tally, error: Option<String>) -> Value {
    json!({
        "kind": kind,
        "found": tally.added + tally.already + tally.left.total(),
        "added": tally.added,
        "already": tally.already,
        "left": tally.left,
        "error": error,
    })
}

/// Why something couldn't be read, as a reason the page has words for.
pub(super) fn reason(error: &Error) -> &'static str {
    let macos = cfg!(target_os = "macos");
    match error {
        Error::Secret(SecretError::Denied) if macos => "needs_keychain_access",
        Error::Secret(SecretError::Denied) => "key_off_limits",
        Error::Secret(SecretError::NotFound) => "no_keychain_key",
        Error::Secret(SecretError::Locked) => "keyring_locked",
        Error::Secret(SecretError::NoStore) => "no_keyring",
        Error::PermissionDenied(_) if macos => "needs_full_disk_access",
        Error::Locked(_) => "browser_running",
        Error::PrimaryPassword => "needs_primary_password",
        Error::NotReadable(_) => "unsupported",
        Error::Undecryptable(cookies)
            if (cookies.left_out().0.iter()).any(|left| left.why == "locked_to_browser") =>
        {
            "locked_to_browser"
        }
        _ => "unreadable",
    }
}

/// `result`, else its reason; a file that isn't there just holds nothing.
fn or_reason<T: Default>(result: Result<T, Error>) -> Result<T, String> {
    match result {
        Err(Error::NotFound(_)) => Ok(T::default()),
        other => other.map_err(|e| reason(&e).to_owned()),
    }
}

/// Brigadier's own side failed: the reason for the page, the detail in the log.
fn failed(error: io::Error) -> String {
    let _ = writeln!(io::stderr(), "browser import: {error}");
    "failed".to_owned()
}

/// Puts what was `read` in with `import`, and counts what the reader left out with it. Beside it, why part of the
/// source couldn't be read.
pub(super) fn bring<T>(
    read: impl Into<Readout<T>>,
    import: impl FnOnce(&[T]) -> io::Result<Tally>,
) -> io::Result<(Tally, Option<String>)> {
    let read = read.into();
    let mut tally = import(&read)?;
    tally.left.merge(&read.left);
    Ok((tally, read.error))
}

/// Brings one `kind` of data of profile `id` of browser `key` into Brigadier's `profile`; site storage only
/// up to where main takes it from.
pub(super) fn place(
    data: &Path,
    key: &str,
    id: &str,
    profile: &str,
    kind: &str,
) -> io::Result<Value> {
    let source = reader::sources(&home()?).into_iter().find(|s| s.key == key);
    let from = source
        .as_ref()
        .and_then(|s| s.profiles.iter().find(|p| p.id == id));
    let (Some(source), Some(from)) = (&source, from) else {
        return Ok(report(kind, Tally::default(), Some("unreadable".into())));
    };
    let store = || Store::open(&data.join("browser").join(profile).join("browser.sqlite"));
    let came = match kind {
        // No cap: SQLite's own largest.
        "history" => or_reason(reader::read_history(from, i64::MAX as usize)).and_then(|read| {
            bring(read, |items| history::import_history(&store()?, items)).map_err(failed)
        }),
        "bookmarks" => or_reason(reader::read_bookmarks(from)).and_then(|read| {
            bring(read, |items| history::import_bookmarks(&store()?, items)).map_err(failed)
        }),
        "passwords" => passwords(key, from).and_then(|read| {
            let logins = Readout {
                items: read.logins,
                left: read.left,
                error: read.error,
            };
            bring(logins, |items| {
                vault::import_logins(data, &source.name, items)
            })
            .map_err(failed)
        }),
        "siteData" if from.family == Family::Chromium => {
            // Main puts it in place, or has it wait for the next start when the profile is open.
            let into = data
                .join("chromium/browser-import-staged")
                .join(format!("browser-profile-{profile}.new"));
            if let Err(e) = fs::remove_dir_all(&into)
                && e.kind() != io::ErrorKind::NotFound
            {
                return Ok(report(kind, Tally::default(), Some(failed(e))));
            }
            // It counts what it can't read: only a disk that takes no more fails it.
            match reader::copy_site_storage(&from.dir, &into) {
                Ok(copied) => Ok((
                    Tally {
                        added: copied.copied,
                        already: 0,
                        left: copied.left,
                    },
                    None,
                )),
                Err(e) => Err(failed(io::Error::other(e))),
            }
        }
        "siteData" => Err("unsupported".to_owned()),
        _ => return Err(io::Error::other(format!("Unknown kind of data {kind}"))),
    };
    Ok(match came {
        Ok((tally, partly)) => report(kind, tally, partly),
        Err(why) => {
            if why == "needs_keychain_access" {
                refused(data, key)?;
            }
            report(kind, Tally::default(), Some(why))
        }
    })
}

fn passwords(key: &str, from: &Profile) -> Result<reader::Passwords, String> {
    if from.family == Family::Safari {
        return Err("unsupported".into());
    }
    // A hidden instance asks no keychain, not even for its own vault [D449, D736].
    if secrets::walled() {
        return Err("walled".into());
    }
    if from.family == Family::Chromium && reader::key_off_limits(from) {
        return Err("key_off_limits".into());
    }
    let keys = match from.family {
        Family::Chromium if from.has_passwords => read::keys_of(key, from),
        _ => Ok(Default::default()),
    };
    or_reason(keys.and_then(|keys| reader::read_passwords_with_keys(from, &keys)))
}

/// Imports a Safari `Export Browsing Data to File…` ZIP into `profile` without Full Disk Access.
pub(super) fn safari_zip(
    data: &Path,
    profile: &str,
    zip_path: &str,
    include_history: bool,
    include_bookmarks: bool,
    include_passwords: bool,
) -> io::Result<Value> {
    let archive = reader::read_safari_zip(Path::new(zip_path)).map_err(io::Error::other)?;
    let store = || Store::open(&data.join("browser").join(profile).join("browser.sqlite"));
    let mut kinds = vec![];
    let mut add = |kind, came: io::Result<(Tally, Option<String>)>| {
        kinds.push(match came {
            Ok((tally, partly)) => report(kind, tally, partly),
            Err(e) => report(kind, Tally::default(), Some(failed(e))),
        });
    };
    if include_history {
        let came = bring(archive.history, |items| {
            history::import_history(&store()?, items)
        });
        add("history", came);
    }
    if include_bookmarks {
        let came = bring(archive.bookmarks, |items| {
            history::import_bookmarks(&store()?, items)
        });
        add("bookmarks", came);
    }
    if include_passwords {
        if secrets::walled() {
            kinds.push(report("passwords", Tally::default(), Some("walled".into())));
        } else {
            let came = bring(archive.logins, |items| {
                vault::import_logins(data, "Safari", items)
            });
            add("passwords", came);
        }
    }
    Ok(json!({
        "ok": true,
        "kinds": kinds,
        "record": Record {
            at_ms: now(),
            profiles: vec!["Safari Export".to_owned()],
        },
    }))
}
