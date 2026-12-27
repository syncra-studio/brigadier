//! Each site's remembered camera, microphone and location answers, in the profile's folder, so deleting the
//! profile deletes them. Main reads the file before each check (app/main/browser/permissions.ts).

use brigadier_core as core;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::Path;
use std::{fs, io};

const USAGE: &str = "Expected permissions list, set <rows>, import <rows> or clear";

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Device {
    Camera,
    Microphone,
    Location,
}

/// `Ask` is no answer: it is never in the file.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Answer {
    Allow,
    Block,
    Ask,
}

#[derive(Deserialize)]
pub(super) struct Row {
    pub origin: String,
    pub device: Device,
    pub answer: Answer,
}

pub(super) type Sites = BTreeMap<String, BTreeMap<Device, Answer>>;

pub(super) fn run(folder: &Path, args: &[String]) -> io::Result<Value> {
    let rows = || -> io::Result<Vec<Row>> { Ok(serde_json::from_str(crate::arg(args, 1)?)?) };
    let sites = match crate::arg(args, 0)? {
        "list" => read(folder)?,
        "set" => {
            let rows = rows()?;
            if rows.iter().any(|row| web_origin(&row.origin).is_none()) {
                return Err(io::Error::other(
                    "Expected a site such as https://example.com",
                ));
            }
            write(folder, rows, true)?
        }
        "import" => import(folder, rows()?)?,
        "clear" => {
            let _one = core::projects::lock(folder, "site-permissions.lock")?;
            // Emptied, not removed: main reads it again only when its date changed.
            core::write_atomic(&file(folder), b"{}")?;
            Sites::new()
        }
        _ => return Err(io::Error::other(USAGE)),
    };
    Ok(json!({"ok": true, "sites": sites}))
}

/// Adds another browser's answers, many at once. One the user gave here stays, and a row that names no web
/// site is left out.
pub(super) fn import(folder: &Path, rows: Vec<Row>) -> io::Result<Sites> {
    write(folder, rows, false)
}

fn write(folder: &Path, rows: Vec<Row>, replace: bool) -> io::Result<Sites> {
    let _one = core::projects::lock(folder, "site-permissions.lock")?;
    let mut sites = read(folder)?;
    for row in rows {
        let Some(origin) = web_origin(&row.origin) else {
            continue;
        };
        let site = sites.entry(origin).or_default();
        match row.answer {
            Answer::Ask if replace => {
                site.remove(&row.device);
            }
            Answer::Ask => {}
            answer if replace => {
                site.insert(row.device, answer);
            }
            answer => {
                site.entry(row.device).or_insert(answer);
            }
        }
    }
    sites.retain(|_, site| !site.is_empty());
    core::write_atomic(&file(folder), &serde_json::to_vec(&sites)?)?;
    Ok(sites)
}

pub(super) fn read(folder: &Path) -> io::Result<Sites> {
    match fs::read(file(folder)) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Sites::new()),
        Err(e) => Err(e),
    }
}

fn file(folder: &Path) -> std::path::PathBuf {
    folder.join("site-permissions.json")
}

/// The origin as Chromium writes it, which main looks it up by: lower case, without the scheme's own port.
pub(super) fn web_origin(origin: &str) -> Option<String> {
    let origin = origin.trim_end_matches('/').to_ascii_lowercase();
    let (scheme, host) = origin.split_once("://")?;
    let host = match scheme {
        "https" => host.strip_suffix(":443").unwrap_or(host),
        "http" => host.strip_suffix(":80").unwrap_or(host),
        _ => return None,
    };
    let plain = |b: u8| b.is_ascii_alphanumeric() || b".-_[]:".contains(&b);
    let named = host.bytes().next().is_some_and(|b| b != b':');
    (named && host.len() <= 260 && host.bytes().all(plain)).then(|| format!("{scheme}://{host}"))
}
