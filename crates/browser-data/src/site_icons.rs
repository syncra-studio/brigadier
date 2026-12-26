//! The sites' own icons a browser keeps, as the small PNG `data:` URLs Brigadier shows.

use std::collections::HashMap;
use std::path::Path;
use std::process::{Command, Stdio};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;

use crate::sqlite::{TempDir, each_row, io_error, open_copy, text};
use crate::{Error, Family, LeftOut, Profile, safari, webkit};

/// What a `data:` URL of 16 KB holds, the most Brigadier keeps for a site.
const MAX_BYTES: usize = 12_270;
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";
/// The width Brigadier shows them from.
const WIDTH: u32 = 32;

/// How well an icon stands for its site: how it belongs to it, then how its width suits, then how many of
/// the site's pages use it.
type Rank = (Belongs, (bool, i64), usize);

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Belongs {
    /// Some of its pages have it.
    Page,
    /// It is the site's `/favicon.ico`.
    Root,
    FrontPage,
}

/// Which sites want each icon, by the browser's own id for it.
type Links<Id> = HashMap<Id, HashMap<String, (Belongs, usize)>>;

/// The best icon of each site `site_of` names, by that name. `site_of` is handed the addresses the browser
/// has icons for, and gives `None` for a site that needs none.
pub(crate) fn read(
    profile: &Profile,
    site_of: &dyn Fn(&str) -> Option<String>,
) -> Result<HashMap<String, String>, Error> {
    let best = match profile.family {
        Family::Chromium => chromium(&profile.dir, site_of),
        // Orion and DuckDuckGo keep theirs in a form of their own.
        Family::Firefox if webkit::is(profile) => Ok(Best::default()),
        Family::Firefox => firefox(&profile.dir, site_of),
        // A profile's own, else the ones all of them share.
        Family::Safari => match apple(&profile.dir, site_of) {
            Err(Error::NotFound(_)) => apple(&safari::settings_folder(profile), site_of),
            read => read,
        },
    }?;
    let url = |png| format!("data:image/png;base64,{}", STANDARD.encode(png));
    Ok((best.0.into_iter())
        .map(|(site, (_, png))| (site, url(png)))
        .collect())
}

#[derive(Default)]
struct Best(HashMap<String, (Rank, Vec<u8>)>);

impl Best {
    /// Offers `png` to every site that wants it.
    fn offer(&mut self, sites: &HashMap<String, (Belongs, usize)>, png: &[u8]) {
        let Some(width) = fits(png) else { return };
        // The smallest that is wide enough, else the widest.
        let suits = if width >= WIDTH {
            (true, -i64::from(width))
        } else {
            (false, i64::from(width))
        };
        for (site, (belongs, pages)) in sites {
            let rank = (*belongs, suits, *pages);
            if self.0.get(site).is_none_or(|(best, _)| rank > *best) {
                self.0.insert(site.clone(), (rank, png.to_vec()));
            }
        }
    }
}

/// The width of a PNG small enough to keep; nothing else is an icon here, SVG least of all.
fn fits(png: &[u8]) -> Option<u32> {
    if !png.starts_with(PNG) || png.len() > MAX_BYTES {
        return None;
    }
    let width = png.get(16..20)?.try_into().ok()?;
    Some(u32::from_be_bytes(width))
}

fn link<Id: Eq + std::hash::Hash>(links: &mut Links<Id>, id: Id, site: String, belongs: Belongs) {
    let of = links.entry(id).or_default().entry(site);
    let (was, pages) = of.or_insert((belongs, 0));
    *was = belongs.max(*was);
    *pages += 1;
}

/// How the icon of the page at `url` belongs to its site.
fn page(url: &str) -> Belongs {
    let path = url.splitn(4, '/').nth(3).unwrap_or("");
    if path.is_empty() {
        Belongs::FrontPage
    } else {
        Belongs::Page
    }
}

fn chromium(dir: &Path, site_of: &dyn Fn(&str) -> Option<String>) -> Result<Best, Error> {
    let conn = open_copy(&dir.join("Favicons"))?;
    // A missing icon is no error, so what can't be read isn't counted.
    let mut left = LeftOut::default();
    let mut links: Links<i64> = HashMap::new();
    let sql = "SELECT page_url, icon_id FROM icon_mapping";
    each_row(&conn, sql, &mut left, |row, _| {
        let url = text(row, 0)?;
        if let Some(site) = site_of(&url) {
            link(&mut links, row.get(1)?, site, page(&url));
        }
        Ok(())
    })?;
    bitmaps(
        &conn,
        "SELECT icon_id, image_data FROM favicon_bitmaps",
        &links,
    )
}

fn firefox(dir: &Path, site_of: &dyn Fn(&str) -> Option<String>) -> Result<Best, Error> {
    let conn = open_copy(&dir.join("favicons.sqlite"))?;
    let mut left = LeftOut::default();
    let mut links: Links<i64> = HashMap::new();
    let sql = "SELECT p.page_url, l.icon_id FROM moz_icons_to_pages l
               JOIN moz_pages_w_icons p ON p.id = l.page_id";
    each_row(&conn, sql, &mut left, |row, _| {
        let url = text(row, 0)?;
        if let Some(site) = site_of(&url) {
            link(&mut links, row.get(1)?, site, page(&url));
        }
        Ok(())
    })?;
    // A site's own `/favicon.ico` is linked to no page.
    let sql = "SELECT icon_url, id FROM moz_icons WHERE root = 1";
    each_row(&conn, sql, &mut left, |row, _| {
        if let Some(site) = site_of(&text(row, 0)?) {
            link(&mut links, row.get(1)?, site, Belongs::Root);
        }
        Ok(())
    })?;
    bitmaps(&conn, "SELECT id, data FROM moz_icons", &links)
}

/// The best of the images `sql` gives, each with its icon's id.
fn bitmaps(conn: &rusqlite::Connection, sql: &str, links: &Links<i64>) -> Result<Best, Error> {
    let mut best = Best::default();
    each_row(conn, sql, &mut LeftOut::default(), |row, _| {
        if let Some(sites) = links.get(&row.get(0)?) {
            best.offer(sites, row.get_ref(1)?.as_blob()?);
        }
        Ok(())
    })?;
    Ok(best)
}

/// Safari's: a database of which page has which icon, and a file for each, named by the MD5 of its id.
fn apple(dir: &Path, site_of: &dyn Fn(&str) -> Option<String>) -> Result<Best, Error> {
    let cache = dir.join("Favicon Cache");
    let conn = open_copy(&cache.join("favicons.db"))?;
    let mut links: Links<String> = HashMap::new();
    let sql = "SELECT url, uuid FROM page_url";
    each_row(&conn, sql, &mut LeftOut::default(), |row, _| {
        let url = text(row, 0)?;
        if let Some(site) = site_of(&url) {
            let file = format!("{:X}", md5::compute(text(row, 1)?));
            link(&mut links, file, site, page(&url));
        }
        Ok(())
    })?;
    let mut best = Best::default();
    let mut others = Vec::new();
    for (name, sites) in &links {
        let path = cache.join("favicons").join(name);
        let Ok(image) = std::fs::read(&path) else {
            continue;
        };
        if fits(&image).is_some() {
            best.offer(sites, &image);
        } else if is_picture(&image) {
            others.push(path);
        }
    }
    // It keeps some as the site sent them: macOS makes those small PNGs.
    if !others.is_empty() {
        let stage = TempDir::create()?;
        // One it can't open fails the run, not the others.
        Command::new("/usr/bin/sips")
            .args(["-s", "format", "png", "-Z", &WIDTH.to_string()])
            .args(&others)
            .arg("--out")
            .arg(&stage.0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|err| io_error(Path::new("/usr/bin/sips"), err))?;
        for (name, sites) in &links {
            if let Ok(image) = std::fs::read(stage.0.join(name)) {
                best.offer(sites, &image);
            }
        }
    }
    Ok(best)
}

/// Whether `image` is a PNG, ICO, TIFF, JPEG or GIF.
fn is_picture(image: &[u8]) -> bool {
    [
        PNG,
        b"\0\0\x01\0",
        b"II*\0",
        b"MM\0*",
        b"\xff\xd8\xff",
        b"GIF8",
    ]
    .iter()
    .any(|start| image.starts_with(start))
}
