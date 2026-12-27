//! Import's writing half: each kind of data goes into a Brigadier profile on its own, so one that fails never stops
//! the others, and says what it came to. Passwords go straight to Brigadier's vault, so they never leave Rust.

use super::super::store::Store;
use super::super::{history, now, permissions, search_engines, vault};
use super::{Record, home, read, refused, secrets};
use brigadier_browser_data::{
    self as reader, Error, Family, LeftOut, OpenTab, Profile, Readout, SecretError, SiteDevice,
    SitePermission,
};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, Write};
use std::path::Path;

/// How many pinned sites an import fills the New tab page up to, so it still fits a window.
const MOST_PINS: i64 = 24;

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
            bring(read, |items| {
                let store = store()?;
                let tally = history::import_history(&store, items)?;
                let pages = items.iter().map(|page| (&page.url, page.last_visit_ms));
                bring_icons(&store, from, pages);
                Ok(tally)
            })
            .map_err(failed)
        }),
        "bookmarks" => or_reason(reader::read_bookmarks(from)).and_then(|read| {
            bring(read, |items| {
                let store = store()?;
                let tally = history::import_bookmarks(&store, items)?;
                let pages = (items.iter()).map(|page| (&page.url, page.added_ms.unwrap_or(0)));
                bring_icons(&store, from, pages);
                Ok(tally)
            })
            .map_err(failed)
        }),
        "tabs" => or_reason(reader::read_tabs(from)).and_then(|read| {
            bring(read, |items| {
                let store = store()?;
                let tally = import_tabs(&store, &source.name, items)?;
                bring_icons(&store, from, items.iter().map(|tab| (&tab.url, now())));
                Ok(tally)
            })
            .map_err(failed)
        }),
        "permissions" => or_reason(reader::read_permissions(from, now() / 1000)).and_then(|read| {
            let folder = data.join("browser").join(profile);
            bring(read, |items| import_permissions(&folder, items)).map_err(failed)
        }),
        "searchEngines" => or_reason(reader::read_search_engines(from)).and_then(|read| {
            let folder = data.join("browser").join(profile);
            bring(read, |items| search_engines::import(&folder, items)).map_err(failed)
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
        "addresses" => into_vault(from)
            .and_then(|()| or_reason(reader::read_addresses(from)))
            .and_then(|read| {
                bring(read, |items| {
                    vault::import_addresses(data, &source.name, items)
                })
                .map_err(failed)
            }),
        "cards" => sealed(from)
            .and_then(|()| or_reason(reader::read_cards(from, || read::keys_of(key, from))))
            .and_then(|read| {
                bring(read, |items| vault::import_cards(data, &source.name, items)).map_err(failed)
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
            if why == "needs_keychain_access" && from.family == Family::Chromium {
                refused(data, key)?;
            }
            report(kind, Tally::default(), Some(why))
        }
    })
}

/// Brings the icons of the sites of `pages` that have none here, each dated as its newest page, for "clear since"
/// and for which go first past the most kept. An import is whole without them, so a failure only shows in the log.
fn bring_icons<'a>(store: &Store, from: &Profile, pages: impl Iterator<Item = (&'a String, i64)>) {
    let bring = || -> io::Result<()> {
        let sql = io::Error::other;
        let mut sites: HashMap<String, i64> = HashMap::new();
        for (url, at) in pages {
            let newest = sites.entry(history::host_of(url)).or_insert(at);
            *newest = at.max(*newest);
        }
        (store.db.prepare("SELECT host FROM site_icons"))
            .and_then(|mut kept| {
                kept.query_map([], |row| row.get::<_, String>(0))?
                    .try_for_each(|host| host.map(|host| _ = sites.remove(&host)))
            })
            .map_err(sql)?;
        if sites.is_empty() {
            return Ok(());
        }
        let site_of =
            |url: &str| Some(history::host_of(url)).filter(|host| sites.contains_key(host));
        let icons = reader::read_site_icons(from, &site_of).map_err(io::Error::other)?;
        let tx = store.db.unchecked_transaction().map_err(sql)?;
        for (host, icon) in icons {
            tx.execute(
                "INSERT OR IGNORE INTO site_icons (host, icon, at_ms) VALUES (?1, ?2, ?3)",
                rusqlite::params![host, icon, sites[&host]],
            )
            .map_err(sql)?;
        }
        history::trim_icons(&tx).map_err(sql)?;
        tx.commit().map_err(sql)
    };
    if let Err(e) = bring() {
        failed(e);
    }
}

/// Adds the answers for sites that have none here; one given here stays.
fn import_permissions(folder: &Path, items: &[SitePermission]) -> io::Result<Tally> {
    let kept = permissions::read(folder)?;
    let mut tally = Tally::default();
    let mut rows = vec![];
    for item in items {
        let device = match item.device {
            SiteDevice::Camera => permissions::Device::Camera,
            SiteDevice::Microphone => permissions::Device::Microphone,
            SiteDevice::Location => permissions::Device::Location,
        };
        let origins = item.origins.iter().map(|o| permissions::web_origin(o));
        let Some(origins) = origins.collect::<Option<Vec<_>>>() else {
            tally.left.add("malformed", 1);
            continue;
        };
        let here = |origin| (kept.get(origin)).is_some_and(|site| site.contains_key(&device));
        if origins.iter().all(here) {
            tally.already += 1;
            continue;
        }
        tally.added += 1;
        let answer = if item.allow {
            permissions::Answer::Allow
        } else {
            permissions::Answer::Block
        };
        rows.extend((origins.into_iter()).map(|origin| permissions::Row {
            origin,
            device,
            answer,
        }));
    }
    if !rows.is_empty() {
        permissions::import(folder, rows)?;
    }
    Ok(tally)
}

/// Pins what `browser` had pinned after the user's own, and keeps its other tabs as bookmarks in a folder of their
/// own. What is pinned or bookmarked here already stays as it is.
fn import_tabs(store: &Store, browser: &str, items: &[OpenTab]) -> io::Result<Tally> {
    let sql = io::Error::other;
    let tx = store.db.unchecked_transaction().map_err(sql)?;
    let (mut pins, last): (i64, i64) = tx
        .query_row(
            "SELECT COUNT(*), COALESCE(MAX(at_ms), 0) FROM pinned_sites",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(sql)?;
    let mut at = now().max(last + 1);
    let home = format!("{browser} tabs");
    let mut tally = Tally::default();
    let mut seen = HashSet::new();
    // Pinned ones first: a site that is both pinned and open is pinned.
    let (pinned, open): (Vec<_>, Vec<_>) = items.iter().partition(|tab| tab.pinned);
    for tab in pinned.into_iter().chain(open) {
        if !seen.insert(tab.url.as_str()) {
            tally.left.add("duplicate", 1);
            continue;
        }
        // Chromium writes a tab down before it knows its title; the history just imported does.
        let title: String = tx
            .query_row(
                "SELECT COALESCE(NULLIF(?2, ''),
                     (SELECT title FROM visits WHERE url = ?1 AND title != '' ORDER BY at_ms DESC LIMIT 1), ?1)",
                [&tab.url, &tab.title],
                |row| row.get(0),
            )
            .map_err(sql)?;
        if tab.pinned {
            // One that found the page full in an earlier import stays in the folder.
            let here: bool = tx
                .query_row(
                    "SELECT EXISTS (SELECT 1 FROM pinned_sites WHERE url = ?1)
                         OR EXISTS (SELECT 1 FROM bookmarks WHERE url = ?1
                                    AND (folder = ?2 OR substr(folder, 1, length(?2) + 3) = ?2 || ' / '))",
                    [&tab.url, &home],
                    |row| row.get(0),
                )
                .map_err(sql)?;
            if here {
                tally.already += 1;
                continue;
            }
            if pins < MOST_PINS {
                tx.execute(
                    "INSERT INTO pinned_sites (url, title, at_ms) VALUES (?1, ?2, ?3)",
                    rusqlite::params![tab.url, title, at],
                )
                .map_err(sql)?;
                (pins, at) = (pins + 1, at + 1);
                tally.added += 1;
                continue;
            }
        }
        let folder = if tab.folder.is_empty() {
            home.clone()
        } else {
            format!("{home} / {}", tab.folder)
        };
        let new = tx
            .execute(
                "INSERT OR IGNORE INTO bookmarks (url, title, folder, added_ms) VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![tab.url, title, folder, now()],
            )
            .map_err(sql)?;
        tally.added += new;
        tally.already += 1 - new;
    }
    tx.commit().map_err(sql)?;
    Ok(tally)
}

/// Whether what `from` keeps can go to the vault at all, or why not.
fn into_vault(from: &Profile) -> Result<(), String> {
    if from.family == Family::Safari {
        return Err("unsupported".into());
    }
    // A hidden instance asks no keychain, not even for its own vault [D449, D736].
    if secrets::walled() {
        return Err("walled".into());
    }
    Ok(())
}

/// The same for what the browser's key locks.
fn sealed(from: &Profile) -> Result<(), String> {
    into_vault(from)?;
    if from.family == Family::Chromium && reader::key_off_limits(from) {
        return Err("key_off_limits".into());
    }
    Ok(())
}

fn passwords(key: &str, from: &Profile) -> Result<reader::Passwords, String> {
    sealed(from)?;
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
    include_cards: bool,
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
    let walled = || Ok((Tally::default(), Some("walled".to_owned())));
    if include_passwords {
        let came = match secrets::walled() {
            true => walled(),
            false => bring(archive.logins, |items| {
                vault::import_logins(data, "Safari", items)
            }),
        };
        add("passwords", came);
    }
    if include_cards {
        let came = match secrets::walled() {
            true => walled(),
            false => bring(archive.cards, |items| {
                vault::import_cards(data, "Safari", items)
            }),
        };
        add("cards", came);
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
