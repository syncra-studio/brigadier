//! Orion and DuckDuckGo on the Mac. Both are built on WebKit, and each keeps history and bookmarks
//! in a form of its own. Their passwords, and DuckDuckGo's history, are locked with a key only the
//! browser may use.

use std::cmp::Reverse;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

use plist::{Dictionary, Value};

use crate::default_browser::app_bundle_id;
use crate::safari::exists;
use crate::sqlite::{each_row, io_error, open_copy, text};
use crate::{
    Bookmark, Cookies, Error, Family, HistoryEntry, LeftOut, Passwords, Profile, Readout,
    existing_app, is_web, safari,
};

const ORION: &str = "orion";
const ORION_ID: &str = "com.kagi.kagimacOS";
/// Orion's default profile, by its folder.
const DEFAULT: &str = "Defaults";
const DUCKDUCKGO: &str = "duckduckgo";
/// The download from DuckDuckGo's own site. The Mac App Store's has another id, and is sandboxed.
const DUCKDUCKGO_ID: &str = "com.duckduckgo.macos.browser";

/// The browser's key when `profile` is one of these two's.
fn key(profile: &Profile) -> Option<&'static str> {
    let key = profile.id.split('/').next();
    [ORION, DUCKDUCKGO].into_iter().find(|it| Some(*it) == key)
}

pub(crate) fn is(profile: &Profile) -> bool {
    key(profile).is_some()
}

pub(crate) fn discover(home: &Path, app_dirs: &[&Path]) -> Vec<Profile> {
    let library = home.join("Library");
    let mut found = Vec::new();
    if let Some(app) = existing_app(app_dirs, "Orion.app") {
        let base = library.join("Application Support/Orion");
        for (folder, name) in orion_profiles(&base) {
            let dir = base.join(&folder);
            let cookies = orion_cookies(&library, &folder);
            let history = dir.join("history");
            let bookmarks = [dir.join("favourites.plist"), dir.join("reading_list.plist")];
            found.extend(profile(
                format!("{ORION}/{folder}"),
                "Orion",
                name,
                folder == DEFAULT,
                &app,
                (&cookies, &history, &bookmarks),
                dir,
            ));
        }
    }
    if let Some(app) = existing_app(app_dirs, "DuckDuckGo.app") {
        let id = app_bundle_id(&app).unwrap_or_else(|| DUCKDUCKGO_ID.to_owned());
        let container = library.join("Containers").join(&id);
        let dir = container.join("Data/Library/Application Support");
        let cookies = duckduckgo_cookies(&library, &id);
        let history = dir.join("Database.sqlite");
        let bookmarks = [dir.join("Bookmarks.sqlite")];
        found.extend(profile(
            format!("{DUCKDUCKGO}/default"),
            "DuckDuckGo",
            "Default".to_owned(),
            true,
            &app,
            (&cookies, &history, &bookmarks),
            dir,
        ));
    }
    found
}

/// The profile with these cookies, history and bookmarks files, or none when it has none of them.
fn profile(
    id: String,
    browser: &str,
    name: String,
    is_default: bool,
    app: &Path,
    files: (&Path, &Path, &[PathBuf]),
    dir: PathBuf,
) -> Option<Profile> {
    // Looked at, not opened: macOS may ask the user before one app opens another's files.
    let (cookies, history, bookmarks) = files;
    let has_cookies = exists(cookies);
    let has_history = exists(history);
    let has_bookmarks = bookmarks.iter().any(|file| exists(file));
    if !(has_cookies || has_history || has_bookmarks) {
        return None;
    }
    let looked: Vec<_> = [cookies, history]
        .into_iter()
        .chain(bookmarks.iter().map(PathBuf::as_path))
        .map(std::fs::metadata)
        .collect();
    let refused = |err: &std::io::Error| err.kind() == std::io::ErrorKind::PermissionDenied;
    let readable = !looked.iter().any(|it| it.as_ref().is_err_and(refused));
    let last_used = looked
        .iter()
        .flatten()
        .filter_map(|meta| {
            meta.modified()
                .ok()?
                .duration_since(std::time::UNIX_EPOCH)
                .ok()
        })
        .max();
    Some(Profile {
        id,
        browser: browser.to_owned(),
        name,
        family: Family::Firefox,
        dir,
        app_path: Some(app.to_owned()),
        keychain_service: None,
        keychain_account: None,
        local_state: None,
        linux_secret_application: None,
        has_cookies,
        has_history,
        has_bookmarks,
        has_passwords: true,
        readable,
        is_default,
        last_used_ms: last_used.and_then(|at| i64::try_from(at.as_millis()).ok()),
    })
}

/// Orion's profiles by folder and name: the default one, then those its `profiles` file lists.
fn orion_profiles(base: &Path) -> Vec<(String, String)> {
    let file = Value::from_file(base.join("profiles")).ok();
    // The dictionary itself, or a list holding it.
    let root = file.as_ref().and_then(|file| {
        let first = file.as_array().and_then(|list| list.first());
        first.unwrap_or(file).as_dictionary()
    });
    let default = root
        .and_then(|root| root.get("defaults")?.as_dictionary())
        .map_or("", |defaults| string(defaults, "name"));
    let default = if default.is_empty() {
        "Default"
    } else {
        default
    };
    let mut out = vec![(DEFAULT.to_owned(), default.to_owned())];
    let listed = root.and_then(|root| root.get("profiles")?.as_array());
    for entry in listed.into_iter().flatten() {
        let Some(entry) = entry.as_dictionary() else {
            continue;
        };
        let (folder, name) = (string(entry, "identifier"), string(entry, "name"));
        // A folder name, never a path out of Orion's own folder.
        if folder.is_empty() || folder == DEFAULT || folder.contains(['/', '\\']) || folder == ".."
        {
            continue;
        }
        let name = if name.is_empty() { folder } else { name };
        out.push((folder.to_owned(), name.to_owned()));
    }
    out
}

/// Where macOS keeps the default cookie store of an app outside the sandbox.
fn app_cookies(library: &Path, id: &str) -> PathBuf {
    library
        .join("HTTPStorages")
        .join(format!("{id}.binarycookies"))
}

/// The App Store's DuckDuckGo keeps its cookies in its container, the other one outside.
fn duckduckgo_cookies(library: &Path, id: &str) -> PathBuf {
    let inside = library.join("Containers").join(id).join("Data/Library");
    let sandboxed = [
        inside.join("Cookies/Cookies.binarycookies"),
        app_cookies(&inside, id),
    ];
    let found = sandboxed.into_iter().find(|file| exists(file));
    found.unwrap_or_else(|| app_cookies(library, id))
}

fn orion_cookies(library: &Path, folder: &str) -> PathBuf {
    if folder == DEFAULT {
        return app_cookies(library, ORION_ID);
    }
    let stores = library.join("WebKit").join(ORION_ID);
    let store = stores.join("WebsiteDataStore").join(folder);
    store.join("Cookies/Cookies.binarycookies")
}

pub(crate) fn read_cookies(profile: &Profile, now_unix: i64) -> Result<Cookies, Error> {
    // dir = <Library>/Application Support/Orion/<folder>, or
    // <Library>/Containers/<id>/Data/Library/Application Support
    let up = if key(profile) == Some(ORION) { 3 } else { 5 };
    let library = profile.dir.ancestors().nth(up).unwrap_or(&profile.dir);
    let path = if key(profile) == Some(ORION) {
        let folder = profile.dir.file_name().unwrap_or_default();
        orion_cookies(library, &folder.to_string_lossy())
    } else {
        let id = profile.dir.ancestors().nth(3).and_then(Path::file_name);
        duckduckgo_cookies(library, &id.unwrap_or_default().to_string_lossy())
    };
    let data = std::fs::read(&path).map_err(|err| io_error(&path, err))?;
    safari::parse_binarycookies(&data, now_unix)
}

pub(crate) fn count_cookies(profile: &Profile) -> Result<usize, Error> {
    let read = read_cookies(profile, i64::MIN)?;
    Ok(read.cookies.len() + read.left_out().total())
}

pub(crate) fn read_history(
    profile: &Profile,
    limit: usize,
) -> Result<Readout<HistoryEntry>, Error> {
    let mut out = Readout::default();
    if key(profile) == Some(DUCKDUCKGO) {
        let conn = open_copy(&profile.dir.join("Database.sqlite"))?;
        let sql = "SELECT COUNT(*) FROM ZHISTORYENTRYMANAGEDOBJECT";
        let count: i64 = conn.query_row(sql, [], |row| row.get(0))?;
        out.left
            .add("locked_to_browser", usize::try_from(count).unwrap_or(0));
        return Ok(out);
    }
    let conn = open_copy(&profile.dir.join("history"))?;
    let items = &mut out.items;
    each_row(
        &conn,
        "SELECT URL, TITLE, VISIT_COUNT, TYPED_COUNT,
                CAST(strftime('%s', LAST_VISIT_TIME) AS INTEGER)
         FROM history_items",
        &mut out.left,
        |row, left| {
            let number = |index| row.get::<_, Option<i64>>(index);
            let url: String = row.get(0)?;
            if !is_web(&url) {
                left.add("not_web", 1);
                return Ok(());
            }
            let title = text(row, 1)?;
            let visits = number(2)?.unwrap_or(0);
            // Pages that never opened.
            if visits < 1 || title == "Failed to open page" {
                left.add("hidden", 1);
                return Ok(());
            }
            let count = |n: i64| u32::try_from(n.max(0)).unwrap_or(u32::MAX);
            items.push(HistoryEntry {
                url,
                title,
                visit_count: count(visits),
                typed_count: count(number(3)?.unwrap_or(0)),
                last_visit_ms: row.get::<_, i64>(4)?.saturating_mul(1_000),
            });
            Ok(())
        },
    )?;
    items.sort_by_key(|entry| Reverse(entry.last_visit_ms));
    let over = items.len().saturating_sub(limit);
    items.truncate(limit);
    out.left.add("over_limit", over);
    Ok(out)
}

pub(crate) fn read_bookmarks(profile: &Profile) -> Result<Readout<Bookmark>, Error> {
    if key(profile) == Some(DUCKDUCKGO) {
        duckduckgo_bookmarks(&profile.dir)
    } else {
        orion_bookmarks(&profile.dir)
    }
}

pub(crate) fn read_passwords() -> Passwords {
    Passwords {
        error: Some("locked_to_browser".to_owned()),
        ..Passwords::default()
    }
}

/// A bookmark folder's name, and the folder it's in.
type Folders = HashMap<String, (String, String)>;

/// Every folder from the top down to `folder`, as `A / B`. The top one holds all the others and has
/// no name of its own to show.
fn folder_path(folders: &Folders, folder: &str) -> String {
    let mut names = Vec::new();
    let mut at = folder;
    while let Some((name, above)) = folders.get(at) {
        // A broken file can put a folder inside itself.
        if above.is_empty() || names.len() > folders.len() {
            break;
        }
        names.push(name.as_str());
        at = above;
    }
    names.retain(|name| !name.is_empty());
    names.reverse();
    names.join(" / ")
}

fn duckduckgo_bookmarks(dir: &Path) -> Result<Readout<Bookmark>, Error> {
    let conn = open_copy(&dir.join("Bookmarks.sqlite"))?;
    let mut out = Readout::default();
    let mut folders = Folders::new();
    each_row(
        &conn,
        "SELECT Z_PK, ZPARENT, ZTITLE FROM ZBOOKMARKENTITY WHERE ZISFOLDER = 1",
        &mut LeftOut::default(),
        |row, _| {
            let above = row.get::<_, Option<i64>>(1)?;
            let above = above.map(|above| above.to_string()).unwrap_or_default();
            let id = row.get::<_, i64>(0)?.to_string();
            folders.insert(id, (text(row, 2)?, above));
            Ok(())
        },
    )?;
    let items = &mut out.items;
    each_row(
        &conn,
        "SELECT ZPARENT, ZTITLE, ZURL, ZISPENDINGDELETION
         FROM ZBOOKMARKENTITY WHERE ZISFOLDER IS NOT 1",
        &mut out.left,
        |row, left| {
            if row.get::<_, Option<i64>>(3)?.unwrap_or(0) != 0 {
                left.add("deleted", 1);
                return Ok(());
            }
            let above = row.get::<_, Option<i64>>(0)?.unwrap_or(0).to_string();
            let (url, title) = (row.get(2)?, text(row, 1)?);
            bookmark(items, left, url, title, folder_path(&folders, &above), None);
            Ok(())
        },
    )?;
    Ok(out)
}

/// Orion's bookmarks, then its Reading List.
fn orion_bookmarks(dir: &Path) -> Result<Readout<Bookmark>, Error> {
    match (orion_favourites(dir), orion_reading_list(dir)) {
        (Ok(mut all), Ok(more)) => {
            all.items.extend(more.items);
            all.left.merge(&more.left);
            Ok(all)
        }
        (Ok(all), Err(Error::NotFound(_))) | (Err(Error::NotFound(_)), Ok(all)) => Ok(all),
        (Ok(mut all), Err(_)) | (Err(_), Ok(mut all)) => {
            all.error = Some("unreadable".to_owned());
            Ok(all)
        }
        (Err(Error::NotFound(_)), Err(err)) | (Err(err), _) => Err(err),
    }
}

fn orion_favourites(dir: &Path) -> Result<Readout<Bookmark>, Error> {
    let mut out = Readout::default();
    let (items, left) = (&mut out.items, &mut out.left);
    let file = read_plist(&dir.join("favourites.plist"))?;
    let all = file.as_dictionary().ok_or_else(not_orions)?;
    let mut folders = Folders::new();
    for (id, entry) in all {
        if let Some(entry) = entry.as_dictionary()
            && string(entry, "type") == "folder"
        {
            let (name, above) = (string(entry, "title"), string(entry, "parentId"));
            folders.insert(id.clone(), (name.to_owned(), above.to_owned()));
        }
    }
    for entry in all.values() {
        let Some(entry) = entry.as_dictionary() else {
            left.add("malformed", 1);
            continue;
        };
        match string(entry, "type") {
            "folder" => {}
            "bookmark" => bookmark(
                items,
                left,
                address(entry),
                string(entry, "title").to_owned(),
                folder_path(&folders, string(entry, "parentId")),
                added(entry, "dateAdded"),
            ),
            _ => left.add("malformed", 1),
        }
    }
    Ok(out)
}

fn orion_reading_list(dir: &Path) -> Result<Readout<Bookmark>, Error> {
    let mut out = Readout::default();
    let (items, left) = (&mut out.items, &mut out.left);
    let reading = read_plist(&dir.join("reading_list.plist"))?;
    for entry in reading.as_array().into_iter().flatten() {
        let Some(entry) = entry.as_dictionary() else {
            left.add("malformed", 1);
            continue;
        };
        bookmark(
            items,
            left,
            address(entry),
            string(entry, "title").to_owned(),
            "Reading List".to_owned(),
            None,
        );
    }
    Ok(out)
}

/// Adds a bookmark, or counts why not.
fn bookmark(
    items: &mut Vec<Bookmark>,
    left: &mut LeftOut,
    url: String,
    title: String,
    folder: String,
    added_ms: Option<i64>,
) {
    if url.is_empty() {
        left.add("malformed", 1);
    } else if !is_web(&url) {
        left.add("not_web", 1);
    } else {
        items.push(Bookmark {
            title: if title.is_empty() { url.clone() } else { title },
            url,
            folder,
            added_ms,
        });
    }
}

fn not_orions() -> Error {
    Error::Format("Orion bookmarks".to_owned())
}

fn read_plist(path: &Path) -> Result<Value, Error> {
    let data = std::fs::read(path).map_err(|err| io_error(path, err))?;
    Value::from_reader(std::io::Cursor::new(data)).map_err(|_| not_orions())
}

fn string<'a>(from: &'a Dictionary, key: &str) -> &'a str {
    from.get(key).and_then(Value::as_string).unwrap_or("")
}

/// An entry's address, which Orion writes as text or as a stored URL.
fn address(entry: &Dictionary) -> String {
    let stored = entry.get("url").and_then(Value::as_dictionary);
    stored
        .map_or(string(entry, "url"), |url| string(url, "relative"))
        .to_owned()
}

fn added(entry: &Dictionary, key: &str) -> Option<i64> {
    let at = std::time::SystemTime::from(entry.get(key)?.as_date()?);
    let since = at.duration_since(std::time::UNIX_EPOCH).ok()?;
    i64::try_from(since.as_millis()).ok()
}
