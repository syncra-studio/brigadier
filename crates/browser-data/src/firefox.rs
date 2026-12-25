//! Firefox: discovers profiles from `profiles.ini` and reads cookies, history and bookmarks.

mod passwords;

use std::path::{Path, PathBuf};

pub(crate) use passwords::read as read_passwords;

use crate::sqlite::{columns, open_copy};
use crate::{
    Bookmark, Cookie, Cookies, Error, Family, HistoryEntry, Layout, Profile, SameSite,
    existing_app, probe,
};

/// Discovers Firefox profiles on macOS, Windows and Linux (including Ubuntu Snap and Flatpak).
pub(crate) fn discover(layout: &Layout) -> Vec<Profile> {
    let (roots, app) = match layout {
        Layout::Macos { home, app_dirs } => {
            let dirs: Vec<&Path> = app_dirs.iter().map(PathBuf::as_path).collect();
            (
                vec![home.join("Library/Application Support/Firefox")],
                existing_app(&dirs, "Firefox.app"),
            )
        }
        Layout::Windows {
            roaming_app_data,
            app_dirs,
            ..
        } => {
            let dirs: Vec<&Path> = app_dirs.iter().map(PathBuf::as_path).collect();
            (
                vec![roaming_app_data.join("Mozilla/Firefox")],
                crate::app_path(&dirs, &["Mozilla Firefox/firefox.exe"]),
            )
        }
        Layout::Linux {
            home, path_dirs, ..
        } => {
            let dirs: Vec<&Path> = path_dirs.iter().map(PathBuf::as_path).collect();
            (
                vec![
                    home.join(".mozilla/firefox"),
                    home.join("snap/firefox/common/.mozilla/firefox"),
                    home.join(".var/app/org.mozilla.firefox/.mozilla/firefox"),
                ],
                crate::app_path(&dirs, &["firefox", "firefox-esr"]),
            )
        }
    };
    let mut seen_dirs = std::collections::HashSet::new();
    let mut profiles = Vec::new();
    for root in roots {
        let ini_path = root.join("profiles.ini");
        let Ok(text) = std::fs::read_to_string(&ini_path) else {
            continue;
        };
        let parsed = parse_profiles_ini(&text);
        for entry in parsed {
            let dir = if entry.is_relative {
                root.join(&entry.path)
            } else {
                PathBuf::from(&entry.path)
            };
            if !dir.is_dir() {
                continue;
            }
            let canon = std::fs::canonicalize(&dir).unwrap_or_else(|_| dir.clone());
            if !seen_dirs.insert(canon) {
                continue;
            }
            let (has_cookies, cookies_ok) = probe(&dir.join("cookies.sqlite"));
            let (has_places, places_ok) = probe(&dir.join("places.sqlite"));
            if !has_cookies && !has_places {
                continue;
            }
            let last_used_ms = [dir.join("places.sqlite"), dir.join("cookies.sqlite")]
                .iter()
                .filter_map(|p| std::fs::metadata(p).ok()?.modified().ok())
                .filter_map(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| i64::try_from(d.as_millis()).unwrap_or(0))
                .max();
            let dir_key = dir
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(&entry.name);
            profiles.push(Profile {
                id: format!("firefox/{dir_key}"),
                browser: "Firefox".to_owned(),
                name: entry.name,
                family: Family::Firefox,
                dir,
                app_path: app.clone(),
                keychain_service: None,
                keychain_account: None,
                local_state: None,
                linux_secret_application: None,
                has_cookies,
                has_history: has_places,
                has_bookmarks: has_places,
                has_passwords: false,
                readable: (!has_cookies || cookies_ok) && (!has_places || places_ok),
                is_default: entry.is_default,
                last_used_ms,
            });
        }
    }
    profiles
}

struct IniProfile {
    name: String,
    path: String,
    is_relative: bool,
    is_default: bool,
}

fn parse_profiles_ini(text: &str) -> Vec<IniProfile> {
    let mut out = Vec::new();
    let mut in_profile = false;
    let mut name = String::new();
    let mut path = String::new();
    let mut is_relative = true;
    let mut is_default = false;
    let mut install_default: Option<String> = None;
    let mut in_install = false;

    let flush = |out: &mut Vec<IniProfile>,
                 in_p: &mut bool,
                 name: &mut String,
                 path: &mut String,
                 rel: &mut bool,
                 def: &mut bool| {
        if *in_p && !path.is_empty() {
            out.push(IniProfile {
                name: if name.is_empty() {
                    path.clone()
                } else {
                    std::mem::take(name)
                },
                path: std::mem::take(path),
                is_relative: *rel,
                is_default: *def,
            });
        }
        *in_p = false;
        name.clear();
        path.clear();
        *rel = true;
        *def = false;
    };

    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            flush(
                &mut out,
                &mut in_profile,
                &mut name,
                &mut path,
                &mut is_relative,
                &mut is_default,
            );
            let section = &line[1..line.len() - 1];
            in_profile = section.starts_with("Profile");
            in_install = section.starts_with("Install");
            continue;
        }
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let (k, v) = (k.trim(), v.trim());
        if in_install && k == "Default" && install_default.is_none() {
            install_default = Some(v.to_owned());
        } else if in_profile {
            match k {
                "Name" => name = v.to_owned(),
                "Path" => path = v.to_owned(),
                "IsRelative" => is_relative = v != "0",
                "Default" => is_default = v == "1",
                _ => {}
            }
        }
    }
    flush(
        &mut out,
        &mut in_profile,
        &mut name,
        &mut path,
        &mut is_relative,
        &mut is_default,
    );
    if let Some(def_path) = install_default {
        for p in &mut out {
            p.is_default = p.path == def_path;
        }
    }
    out
}

/// Reads unencrypted cookies from Firefox's `cookies.sqlite` (`moz_cookies`).
pub(crate) fn read_cookies(dir: &Path, now_unix: i64) -> Result<Cookies, Error> {
    let conn = open_copy(&dir.join("cookies.sqlite"))?;
    let cols = columns(&conn, "moz_cookies")?;
    if !cols.contains("host") || !cols.contains("name") {
        return Err(Error::Format("no Firefox moz_cookies table".to_owned()));
    }
    let same_site_col = if cols.contains("sameSite") {
        "sameSite"
    } else {
        "-1"
    };
    let origin_attr_col = if cols.contains("originAttributes") {
        "originAttributes"
    } else {
        "''"
    };
    let sql = format!(
        "SELECT host, name, value, path, expiry, isSecure, isHttpOnly, {same_site_col}, {origin_attr_col} FROM moz_cookies"
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let mut out = Cookies::default();
    while let Some(row) = rows.next()? {
        let host: String = row.get(0)?;
        let origin_attr: String = row.get::<_, Option<String>>(8)?.unwrap_or_default();
        if !origin_attr.is_empty() {
            if origin_attr.contains("partitionKey=") {
                out.partitioned += 1;
            }
            continue;
        }
        let name: String = row.get(1)?;
        if crate::is_bound_auth_cookie(&host, &name) {
            out.skipped_bound += 1;
            continue;
        }
        let expiry: i64 = row.get::<_, Option<i64>>(4)?.unwrap_or(0);
        // Firefox stores expiry in seconds (newer versions may store milliseconds if > 1e12).
        let expires_unix = if expiry <= 0 {
            None
        } else if expiry > 1_000_000_000_000 {
            Some(expiry / 1_000)
        } else {
            Some(expiry)
        };
        if expires_unix.is_some_and(|e| e < now_unix) {
            out.expired += 1;
            continue;
        }
        let same_site = match row.get::<_, Option<i64>>(7)?.unwrap_or(-1) {
            0 => Some(SameSite::None),
            1 => Some(SameSite::Lax),
            2 => Some(SameSite::Strict),
            _ => None,
        };
        out.cookies.push(Cookie {
            name,
            value: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
            host_only: !host.starts_with('.'),
            domain: host,
            path: row
                .get::<_, Option<String>>(3)?
                .unwrap_or_else(|| "/".to_owned()),
            expires_unix,
            secure: row.get::<_, Option<i64>>(5)?.unwrap_or(0) != 0,
            http_only: row.get::<_, Option<i64>>(6)?.unwrap_or(0) != 0,
            same_site,
            source_insecure: false,
        });
    }
    Ok(out)
}

pub(crate) fn count_cookies(dir: &Path) -> Result<usize, Error> {
    let conn = open_copy(&dir.join("cookies.sqlite"))?;
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM moz_cookies", [], |row| row.get(0))?;
    Ok(usize::try_from(count).unwrap_or(0))
}

pub(crate) fn read_history(dir: &Path, limit: usize) -> Result<Vec<HistoryEntry>, Error> {
    let conn = open_copy(&dir.join("places.sqlite"))?;
    let mut stmt = conn.prepare(
        "SELECT url, COALESCE(title, ''), COALESCE(visit_count, 1), COALESCE(last_visit_date, 0)
         FROM moz_places
         WHERE (url LIKE 'http://%' OR url LIKE 'https://%') AND COALESCE(hidden, 0) = 0
         ORDER BY last_visit_date DESC LIMIT ?1",
    )?;
    let mut rows = stmt.query([i64::try_from(limit).unwrap_or(2000)])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let raw_usec: i64 = row.get(3)?;
        out.push(HistoryEntry {
            url: row.get(0)?,
            title: row.get(1)?,
            visit_count: u32::try_from(row.get::<_, i64>(2)?.max(1)).unwrap_or(1),
            typed_count: 0,
            last_visit_ms: (raw_usec / 1_000).max(0),
        });
    }
    Ok(out)
}

pub(crate) fn read_bookmarks(dir: &Path) -> Result<Vec<Bookmark>, Error> {
    let conn = open_copy(&dir.join("places.sqlite"))?;
    let mut stmt = conn.prepare(
        "SELECT COALESCE(b.title, p.title, p.url), p.url, COALESCE(parent.title, ''), COALESCE(b.dateAdded, 0)
         FROM moz_bookmarks b
         JOIN moz_places p ON b.fk = p.id
         LEFT JOIN moz_bookmarks parent ON b.parent = parent.id
         WHERE b.type = 1 AND (p.url LIKE 'http://%' OR p.url LIKE 'https://%')",
    )?;
    let mut rows = stmt.query([])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let added_usec: i64 = row.get(3)?;
        out.push(Bookmark {
            title: row.get(0)?,
            url: row.get(1)?,
            folder: row.get(2)?,
            added_ms: (added_usec > 0).then_some(added_usec / 1_000),
        });
    }
    Ok(out)
}
