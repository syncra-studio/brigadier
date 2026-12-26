//! What a profile's address bar searches with: Brigadier's own engines, those imported from another browser and
//! the one picked, in the profile's folder, so deleting the profile deletes them. Main reads the file for the page's
//! menu (app/main/browser/searchEngines.ts).

use super::imports::Tally;
use brigadier_browser_data::SearchEngine;
use brigadier_core as core;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;
use std::{fs, io};

const USAGE: &str = "Expected search-engines list or pick <id>";

/// Its id, name, address and shortcuts. The first is the default; its address is also in app/shared/browser.ts,
/// for before this is read.
const OWN: [(&str, &str, &str, &[&str]); 9] = [
    (
        "google",
        "Google",
        "https://www.google.com/search?q={searchTerms}",
        &["@google", "google.com"],
    ),
    (
        "bing",
        "Bing",
        "https://www.bing.com/search?q={searchTerms}",
        &["@bing", "bing.com"],
    ),
    (
        "duckduckgo",
        "DuckDuckGo",
        "https://duckduckgo.com/?q={searchTerms}",
        &["@duckduckgo", "@ddg", "duckduckgo.com"],
    ),
    (
        "ecosia",
        "Ecosia",
        "https://www.ecosia.org/search?q={searchTerms}",
        &["@ecosia", "ecosia.org"],
    ),
    (
        "brave",
        "Brave Search",
        "https://search.brave.com/search?q={searchTerms}",
        &["@brave", "search.brave.com"],
    ),
    (
        "startpage",
        "Startpage",
        "https://www.startpage.com/sp/search?q={searchTerms}",
        &["@startpage", "startpage.com"],
    ),
    (
        "qwant",
        "Qwant",
        "https://www.qwant.com/?q={searchTerms}",
        &["@qwant", "qwant.com"],
    ),
    (
        "yahoo",
        "Yahoo",
        "https://search.yahoo.com/search?p={searchTerms}",
        &["@yahoo", "yahoo.com"],
    ),
    (
        "perplexity",
        "Perplexity",
        "https://www.perplexity.ai/search?q={searchTerms}",
        &["@perplexity", "perplexity.ai"],
    ),
];

/// An imported one's id is its address.
#[derive(Clone, Serialize, Deserialize)]
struct Engine {
    id: String,
    name: String,
    /// With `{searchTerms}` where the search goes.
    url: String,
    shortcuts: Vec<String>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Kept {
    /// None: Brigadier's own.
    default: Option<Engine>,
    /// The user picked the default here, so no import changes it.
    picked: bool,
    /// The imported ones, and those of Brigadier's own that an import gave more shortcuts.
    engines: Vec<Engine>,
}

impl Kept {
    fn read(folder: &Path) -> io::Result<Self> {
        match fs::read(file(folder)) {
            Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Self::default()),
            Err(e) => Err(e),
        }
    }

    fn write(&self, folder: &Path) -> io::Result<()> {
        core::write_atomic(&file(folder), &serde_json::to_vec(self)?)
    }

    /// Every engine: Brigadier's own first, then the imported ones.
    fn all(&self) -> Vec<Engine> {
        let mut all: Vec<Engine> = (OWN.iter())
            .map(|(id, name, url, shortcuts)| Engine {
                id: (*id).into(),
                name: (*name).into(),
                url: (*url).into(),
                shortcuts: shortcuts.iter().map(|word| (*word).into()).collect(),
            })
            .collect();
        for engine in &self.engines {
            match all.iter_mut().find(|own| own.id == engine.id) {
                Some(own) => own.shortcuts.extend(engine.shortcuts.iter().cloned()),
                None => all.push(engine.clone()),
            }
        }
        all
    }
}

pub(super) fn run(folder: &Path, args: &[String]) -> io::Result<Value> {
    let kept = match crate::arg(args, 0)? {
        "list" => Kept::read(folder)?,
        "pick" => {
            let id = crate::arg(args, 1)?;
            let _one = core::projects::lock(folder, "search-engines.lock")?;
            let mut kept = Kept::read(folder)?;
            let engine = kept.all().into_iter().find(|engine| engine.id == id);
            kept.default =
                Some(engine.ok_or_else(|| io::Error::other("This search engine is gone"))?);
            kept.picked = true;
            kept.write(folder)?;
            kept
        }
        _ => return Err(io::Error::other(USAGE)),
    };
    let engines = kept.all();
    let id = kept.default.map_or(OWN[0].0.into(), |engine| engine.id);
    Ok(json!({"ok": true, "default": id, "engines": engines}))
}

/// Adds another browser's engines and shortcuts, and searches with its own unless the user picked one here. A
/// shortcut that already searches with another engine here stays with that one.
pub(super) fn import(folder: &Path, items: &[SearchEngine]) -> io::Result<Tally> {
    let _one = core::projects::lock(folder, "search-engines.lock")?;
    let mut kept = Kept::read(folder)?;
    let mut tally = Tally::default();
    for item in items {
        let own = own(item);
        if own.is_none() && item.url.is_empty() {
            tally.left.add("no_address", 1);
            continue;
        }
        let id = own.unwrap_or(&item.url);
        let all = kept.all();
        let mut fresh = item.shortcuts.clone();
        fresh.retain(|word| !all.iter().any(|engine| engine.shortcuts.contains(word)));
        if all.iter().any(|engine| engine.id == id) && fresh.is_empty() {
            tally.already += 1;
        } else {
            tally.added += 1;
            match kept.engines.iter_mut().find(|engine| engine.id == id) {
                Some(engine) => engine.shortcuts.extend(fresh),
                None => kept.engines.push(Engine {
                    id: id.into(),
                    name: item.name.clone(),
                    url: item.url.clone(),
                    shortcuts: fresh,
                }),
            }
        }
        if item.chosen && !kept.picked {
            kept.default = kept.all().into_iter().find(|engine| engine.id == id);
        }
    }
    kept.write(folder)?;
    Ok(tally)
}

/// The id of Brigadier's own engine that `item` is. One the browser came with is told by its site, whatever it adds
/// to the address, or by its name; one the user made only by the same address, as `&udm=14` makes another search.
fn own(item: &SearchEngine) -> Option<&'static str> {
    fn bare(url: &str) -> &str {
        let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
        rest.strip_prefix("www.").unwrap_or(rest)
    }
    let site = |url: &str| {
        bare(url)
            .split(['/', '?', '#'])
            .next()
            .map(str::to_lowercase)
    };
    let same = |(_, name, url, _): &&(&str, &str, &str, &[&str])| {
        if item.url.is_empty() {
            name.eq_ignore_ascii_case(&item.name)
        } else if item.built_in {
            site(url) == site(&item.url)
        } else {
            bare(url) == bare(&item.url)
        }
    };
    OWN.iter().find(same).map(|(id, ..)| *id)
}

fn file(folder: &Path) -> std::path::PathBuf {
    folder.join("search-engines.json")
}
