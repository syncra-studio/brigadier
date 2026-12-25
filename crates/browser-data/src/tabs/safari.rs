//! Safari's open tabs and tab groups, from `SafariTabs.db`: one `bookmarks` table for every profile,
//! whose rows are tabs and the folders they are in.

use std::collections::{HashMap, HashSet};

use super::add;
use crate::sqlite::{columns, each_row, open_copy, text};
use crate::{Error, OpenTab, Profile, Readout, safari};

/// Names Safari gives folders of its own, which it never shows.
const UNNAMED: [&str; 5] = ["Unnamed", "Untitled", "Start Page", "Local", "Root"];
/// More folders than any tab is in.
const DEEPEST: usize = 64;

struct Row {
    parent: i64,
    folder: bool,
    title: String,
    url: String,
    uuid: String,
}

pub(super) fn read(profile: &Profile) -> Result<Readout<OpenTab>, Error> {
    let folder = safari::tabs_folder(profile);
    let conn = open_copy(&folder.join("SafariTabs.db"))?;
    let cols = columns(&conn, "bookmarks")?;
    // Older ones hold only the names of profiles.
    if !["id", "parent", "type", "url"]
        .iter()
        .all(|name| cols.contains(*name))
    {
        return Ok(Readout::default());
    }
    let pick = |name: &'static str, fallback: &'static str| {
        if cols.contains(name) { name } else { fallback }
    };
    let sql = format!(
        "SELECT id, parent, type, {}, url, {} FROM bookmarks WHERE COALESCE({}, 0) = 0 ORDER BY {}, id",
        pick("title", "''"),
        pick("external_uuid", "''"),
        pick("deleted", "0"),
        pick("order_index", "0"),
    );
    let mut out = Readout::default();
    let (mut order, mut rows) = (Vec::new(), HashMap::new());
    each_row(&conn, &sql, &mut out.left, |row, _| {
        let id: i64 = row.get(0)?;
        order.push(id);
        rows.insert(
            id,
            Row {
                parent: row.get::<_, Option<i64>>(1)?.unwrap_or(0),
                folder: row.get::<_, Option<i64>>(2)?.unwrap_or(0) == 1,
                title: text(row, 3)?,
                url: text(row, 4)?,
                uuid: text(row, 5)?.to_uppercase(),
            },
        );
        Ok(())
    })?;

    // Folders that hold a private window's tabs, and those of windows closed since.
    let windows = columns(&conn, "windows")?;
    let mut ids = |column: &'static str, only: &str| -> Result<HashSet<i64>, Error> {
        let mut found = HashSet::new();
        if windows.contains(column) {
            let sql = format!("SELECT {column} FROM windows WHERE {column} IS NOT NULL{only}");
            each_row(&conn, &sql, &mut out.left, |row, _| {
                found.insert(row.get(0)?);
                Ok(())
            })?;
        }
        Ok(found)
    };
    let private = ids("private_tab_group_id", "")?;
    let closed = if windows.contains("date_closed") && windows.contains("is_last_session") {
        let only = " AND COALESCE(date_closed, 0) != 0 AND COALESCE(is_last_session, 0) = 0";
        ids("local_tab_group_id", only)?
    } else {
        HashSet::new()
    };

    // Safari names a profile's folder of files after the row its tabs are under.
    let uuids: HashSet<String> = std::fs::read_dir(folder.join("Profiles"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().to_uppercase())
        .collect();
    let own = profile
        .dir
        .file_name()
        .map(|name| name.to_string_lossy().to_uppercase());
    let own = own.filter(|name| uuids.contains(name));

    for id in order {
        let tab = &rows[&id];
        // A folder, or a tab still on Safari's own start page.
        if tab.folder || tab.url.is_empty() {
            continue;
        }
        let (mut path, mut of, mut pinned) = (Vec::new(), None, false);
        let (mut is_private, mut is_closed) = (false, false);
        let mut at = tab.parent;
        for _ in 0..DEEPEST {
            is_private |= private.contains(&at);
            is_closed |= closed.contains(&at);
            let Some(row) = rows.get(&at) else {
                // Deleted with what is in it.
                is_closed |= at != 0;
                break;
            };
            match row.title.as_str() {
                "privatePinned" => is_private = true,
                // Closed tabs, a tab group's own favourites, and sites Safari picked itself.
                "recentlyClosed" | "TopScopedBookmarkList" => is_closed = true,
                _ if row.uuid.starts_with("FVS-") => is_closed = true,
                // Older ones say it only by name, which the user can give a group too.
                "Private" if !windows.contains("private_tab_group_id") => is_private = true,
                title if title.eq_ignore_ascii_case("pinned") => pinned = true,
                // A profile's own, followed by its id.
                _ if row.uuid.starts_with("PINNED-") => pinned = true,
                _ if uuids.contains(&row.uuid) => of = Some(row.uuid.clone()),
                _ if row.uuid == "DEFAULTPROFILE" => {}
                title if UNNAMED.contains(&title) => {}
                title => path.push(title),
            }
            if row.parent == at {
                break;
            }
            at = row.parent;
        }
        if of != own || is_closed {
            continue;
        }
        if is_private {
            out.left.add("private", 1);
            continue;
        }
        path.reverse();
        add(&mut out, &tab.title, &tab.url, &path, pinned);
    }
    Ok(out)
}
