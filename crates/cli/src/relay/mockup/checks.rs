//! A set's pages before the user has them: each packed into one file and tried, but for those the
//! set has as they are.

use super::drafts;
use super::gate::{self, Named};
use super::pack::{Packed, pack};
use super::setup::FOLDER;
use brigadier_core::board::{self, Board, Frame};
use brigadier_core::{self as core};
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};

/// A page past this is slow to open, so its agent hears what weighs most; it's shown all the same.
const LARGE: u64 = 2 << 20;
/// How many designs the app checks at once.
const AT_ONCE: usize = 4;

/// A page packed under its own number.
pub(super) struct Page {
    pub n: u32,
    pub file: PathBuf,
    pub url: String,
    packed: Packed,
}

/// A design checked: its picture, and its height.
pub(super) struct Drawn {
    pub name: String,
    pub h: f64,
    pub png: Vec<u8>,
}

/// A page that works, and its designs. `kept`: the set has it already, so it wasn't checked again.
pub(super) struct Checked {
    pub n: u32,
    /// Its file's name, without the extension.
    pub file: String,
    pub url: String,
    pub designs: Vec<Drawn>,
    pub kept: bool,
    pub weight: String,
}

/// The pages `what` names, from the folder of session `me`: those in a folder, or a file.
pub(super) fn found(data: &Path, me: &str, what: &str) -> Result<Vec<PathBuf>, String> {
    let cwd = core::load(data, me).map_err(|_| "Could not load your session.")?;
    let at = Path::new(&cwd.cwd).join(what);
    let pages = if at.is_dir() {
        inside(&at)
    } else {
        Vec::from_iter(Some(at.clone()).filter(|p| html(p)))
    };
    match pages.is_empty() {
        true => Err(format!(
            "There is no page at {}: write it first.",
            at.display()
        )),
        false => Ok(pages),
    }
}

fn html(p: &Path) -> bool {
    (p.extension()).is_some_and(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm"))
        && p.is_file()
}

/// The pages in `folder` itself.
pub(super) fn inside(folder: &Path) -> Vec<PathBuf> {
    let all = fs::read_dir(folder).into_iter().flatten().flatten();
    let mut pages: Vec<_> = all.map(|e| e.path()).filter(|p| html(p)).collect();
    pages.sort();
    pages
}

/// The app a page is drawn in: above its `mockup-fixtures`, else the nearest package, else its folder.
fn root(page: &Path) -> &Path {
    let above = |is: &dyn Fn(&Path) -> bool| page.ancestors().skip(1).find(|d| is(d));
    (above(&|d| d.file_name().is_some_and(|n| n == FOLDER)).and_then(Path::parent))
        .or_else(|| above(&|d| d.join("package.json").is_file()))
        .or(page.parent())
        .unwrap_or(page)
}

/// Packs `page` as the session's next one.
pub(super) fn make(data: &Path, owner: &str, page: &Path) -> Result<Page, String> {
    let to = board::dir(&core::session_dir(data, owner)).join("pages");
    let wrong = |e: io::Error| format!("Could not keep the page: {e}");
    fs::create_dir_all(&to).map_err(wrong)?;
    let mut n = next(&to);
    let file = loop {
        let file = to.join(format!("{n}.html"));
        match OpenOptions::new().write(true).create_new(true).open(&file) {
            Ok(_) => break file,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => n += 1,
            Err(e) => return Err(wrong(e)),
        }
    };
    match pack(data, root(page), page, &file) {
        Ok(packed) => Ok(Page {
            n,
            file,
            url: format!("mockup://{owner}/p{n}/page"),
            packed,
        }),
        Err(e) => {
            let _ = fs::remove_file(&file);
            Err(e)
        }
    }
}

/// The next page's number: one a draft had never comes back with another page.
fn next(pages: &Path) -> u32 {
    let looks = pages.with_file_name("looks");
    let of = |d: &Path| fs::read_dir(d).into_iter().flatten().flatten();
    let n = |e: fs::DirEntry| {
        let name = e.path().file_stem()?.to_str()?.to_string();
        name.trim_start_matches('p').parse::<u32>().ok()
    };
    of(pages).chain(of(&looks)).filter_map(n).max().unwrap_or(0) + 1
}

/// A design's address in its page, as `designUrl` in app/shared/design.ts writes it.
pub(super) fn address(page: &str, name: &str) -> String {
    let name: String = (name.bytes())
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'*' => {
                (b as char).to_string()
            }
            b' ' => "+".into(),
            _ => format!("%{b:02X}"),
        })
        .collect();
    format!("{page}#design={name}")
}

/// Refuses pages that name no design, or one name twice.
fn names<'a>(designs: impl Iterator<Item = &'a str>) -> Result<(), String> {
    let mut had = Vec::new();
    for name in designs {
        if name.is_empty() {
            return Err("A design has no name: give each a short one of its own.".into());
        }
        if had.contains(&name.to_lowercase()) {
            return Err(format!(
                "Two designs are named {name}. Give each its own name."
            ));
        }
        had.push(name.to_lowercase());
    }
    if had.is_empty() {
        return Err("The page names no design. Put it in a <section data-design=\"its name\">, or draw it with mockup.design(\"its name\", …).".into());
    }
    Ok(())
}

/// Every design of a page, opened on its own as the user will see it. Err: which don't work, and why.
fn check(url: &str, phone: bool) -> Result<Vec<Drawn>, String> {
    let designs = gate::named(url, phone)?;
    names(designs.iter().map(|d| d.name.as_str()))?;
    let one = |d: &Named| match gate::capture(&address(url, &d.name), phone) {
        Ok((png, _)) => Ok(Drawn {
            name: d.name.clone(),
            h: d.h,
            png,
        }),
        Err(e) => Err(format!("{}: {e}", d.name)),
    };
    let mut done = Vec::new();
    for some in designs.chunks(AT_ONCE) {
        std::thread::scope(|s| {
            let at: Vec<_> = some.iter().map(|d| s.spawn(move || one(d))).collect();
            let ended = |t: std::thread::ScopedJoinHandle<_>| {
                t.join()
                    .unwrap_or_else(|_| Err("its check broke off".into()))
            };
            done.extend(at.into_iter().map(ended));
        });
    }
    let (ok, bad): (Vec<_>, Vec<_>) = done.into_iter().partition(Result::is_ok);
    let bad: Vec<String> = bad.into_iter().filter_map(Result::err).collect();
    match bad.is_empty() {
        true => Ok(ok.into_iter().flatten().collect()),
        false => Err(bad.join("\n")),
    }
}

/// Packs the page at `page` and checks it, unless set `b` has it as it is now. Err: what is wrong and
/// how to go on; nothing is kept.
fn ready(data: &Path, owner: &str, page: &Path, b: Option<&Board>) -> Result<Checked, String> {
    let made = make(data, owner, page).map_err(|e| {
        format!("It couldn't be packed: {e}\nFix that and run this again. If it can't be fixed, draw the same design as one plain HTML file in the project's colors and fonts, its styles and scripts written in it: that needs no build and always shows.")
    })?;
    let dir = core::session_dir(data, owner);
    let file = (page.file_stem().unwrap_or_default())
        .to_string_lossy()
        .into_owned();
    if let Some(had) = b.and_then(|b| kept(&dir, b, &made)) {
        let _ = fs::remove_file(&made.file);
        return Ok(Checked { file, ..had });
    }
    let phone = b.is_some_and(|b| b.screen == "phone");
    let looked = check(&made.url, phone).and_then(|designs| {
        let to = looks(&dir, made.n);
        fs::create_dir_all(&to).map_err(|e| e.to_string())?;
        for (i, d) in designs.iter().enumerate() {
            core::write_atomic(&to.join(format!("{}.png", i + 1)), &d.png)
                .map_err(|e| e.to_string())?;
        }
        Ok(designs)
    });
    match looked {
        Ok(designs) => Ok(Checked {
            n: made.n,
            file,
            url: made.url,
            designs,
            kept: false,
            weight: weight(&made.packed),
        }),
        Err(e) => {
            let _ = fs::remove_file(&made.file);
            Err(format!("{e}\nIt isn't shown. Fix it and run this again."))
        }
    }
}

/// Pictures of the designs of the page at `page`, taken as `how` says: nothing else of it is kept.
pub(super) fn peeked(
    data: &Path,
    owner: &str,
    page: &Path,
    how: &Value,
) -> Result<Vec<(String, PathBuf)>, String> {
    let made = make(data, owner, page)?;
    let to = looks(&core::session_dir(data, owner), made.n);
    let done = gate::named(&made.url, false).and_then(|designs| {
        names(designs.iter().map(|d| d.name.as_str()))?;
        fs::create_dir_all(&to).map_err(|e| e.to_string())?;
        let one = |(i, d): (usize, Named)| {
            let (png, _) = gate::capture_as(&address(&made.url, &d.name), how)
                .map_err(|e| format!("{}: {e}", d.name))?;
            let file = to.join(format!("{}.png", i + 1));
            core::write_atomic(&file, &png).map_err(|e| e.to_string())?;
            Ok((d.name, file))
        };
        designs.into_iter().enumerate().map(one).collect()
    });
    let _ = fs::remove_file(&made.file);
    done
}

/// Where the pictures of page `n`'s designs are, for its agent.
pub(super) fn looks(dir: &Path, n: u32) -> PathBuf {
    board::dir(dir).join("looks").join(format!("p{n}"))
}

/// The page set `b` has that is the one just packed, byte for byte, with every design of it.
fn kept(dir: &Path, b: &Board, made: &Page) -> Option<Checked> {
    let new = fs::read(&made.file).ok()?;
    let had = |f: &&Frame| {
        f.error.is_none()
            && drafts::file(dir, &f.url).is_some_and(|p| fs::read(p).is_ok_and(|had| had == new))
    };
    let url = drafts::page(&drafts::all(b).find(had)?.url);
    let n = url.split('/').nth(3)?.strip_prefix('p')?.parse().ok()?;
    let designs = drafts::all(b)
        .filter(|f| drafts::page(&f.url) == url)
        .map(|f| {
            let png = fs::read(super::talk::shot(dir, f)?).ok()?;
            Some(Drawn {
                name: f.name.clone(),
                h: f.h,
                png,
            })
        })
        .collect::<Option<Vec<_>>>()?;
    // One of its designs is drawn elsewhere since, or was dropped.
    let whole = fs::read_dir(looks(dir, n)).ok()?.count() == designs.len();
    whole.then(|| Checked {
        n,
        file: String::new(),
        url: url.into(),
        designs,
        kept: true,
        weight: String::new(),
    })
}

/// `ready` for each page: those that work, and what is wrong with the others.
pub(super) fn every(
    data: &Path,
    owner: &str,
    pages: &[PathBuf],
    b: Option<&Board>,
) -> (Vec<Checked>, Vec<String>) {
    let (mut good, mut bad) = (Vec::new(), Vec::new());
    for page in pages {
        match ready(data, owner, page, b) {
            Ok(c) => good.push(c),
            Err(e) => {
                let name = page.file_name().unwrap_or_default().to_string_lossy();
                bad.push(format!("{name}: {e}"));
            }
        }
    }
    if bad.is_empty()
        && let Err(e) = names(
            good.iter()
                .flat_map(|c| &c.designs)
                .map(|d| d.name.as_str()),
        )
    {
        bad.push(e);
    }
    (good, bad)
}

/// What a page goes without, and what weighs most in a large one.
fn weight(p: &Packed) -> String {
    let mb = |b: u64| format!("{:.1} MB", b as f64 / f64::from(1 << 20));
    let mut out = format!(" {}.", mb(p.bytes));
    if !p.left_out.is_empty() {
        out += &format!(
            " Left out, as the page works without: {}.",
            p.left_out.join(", ")
        );
    }
    if p.bytes > LARGE && !p.biggest.is_empty() {
        let parts: Vec<String> = (p.biggest.iter())
            .map(|b| format!("{} {}", b.name, mb(b.bytes)))
            .collect();
        out += &format!(" It opens slower than it could: {}.", parts.join(", "));
    }
    out
}
