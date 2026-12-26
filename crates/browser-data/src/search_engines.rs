//! The search engines a browser offers in its address bar, the shortcuts that search with each, and which one
//! it searches with. Every other one is counted with why it stayed.

use std::path::Path;

use serde_json::Value;

use crate::sqlite::{columns, each_row, io_error, open_copy, text};
use crate::{
    Error, Family, LeftOut, Profile, Readout, SEARCH_TERMS, SearchEngine, is_web, safari, tabs,
    webkit,
};

pub(crate) fn read(profile: &Profile) -> Result<Readout<SearchEngine>, Error> {
    match profile.family {
        Family::Chromium => chromium(profile),
        Family::Firefox if webkit::is(profile) => Err(Error::NotReadable(
            "the search engines Orion and DuckDuckGo keep",
        )),
        Family::Firefox => firefox(&profile.dir),
        Family::Safari => apple(&safari::settings_folder(profile)),
    }
}

/// `engine` when its address can search, else why it stays. One the browser came with may only have its name.
fn usable(engine: SearchEngine) -> Result<SearchEngine, &'static str> {
    if engine.name.trim().is_empty() {
        return Err("malformed");
    }
    if engine.url.is_empty() {
        return if engine.built_in {
            Ok(engine)
        } else {
            Err("malformed")
        };
    }
    if !is_web(&engine.url) {
        return Err("not_web");
    }
    let site = engine.url.split(['/', '?', '#']).nth(2).unwrap_or_default();
    let named = !site.is_empty() && !site.contains(|c: char| c == '{' || c.is_whitespace());
    if named && engine.url.contains(SEARCH_TERMS) {
        Ok(engine)
    } else {
        Err("malformed")
    }
}

fn add(out: &mut Readout<SearchEngine>, engine: Result<SearchEngine, &'static str>) {
    match engine.and_then(usable) {
        Ok(engine) => out.items.push(engine),
        Err(why) => out.left.add(why, 1),
    }
}

/// A shortcut is one word, as it is typed before a space.
fn shortcuts<'a>(words: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    let mut kept: Vec<String> = Vec::new();
    for word in words {
        let word = word.trim().to_lowercase();
        if !word.is_empty() && !word.contains(char::is_whitespace) && !kept.contains(&word) {
            kept.push(word);
        }
    }
    kept
}

/// In `Web Data`, one row each; the one it searches with is in the preferences.
fn chromium(profile: &Profile) -> Result<Readout<SearchEngine>, Error> {
    let dir = &profile.dir;
    let mut out = Readout::default();
    let mut chosen = chromium_default(dir)?;
    let mut untouched = match chosen {
        Some(_) => None,
        None => browsers_own(profile)?,
    };
    match open_copy(&dir.join("Web Data")) {
        Ok(conn) => {
            let known = columns(&conn, "keywords")?;
            // Older versions and other makers lack the later columns.
            let sql = [
                ("short_name", "''"),
                ("keyword", "''"),
                ("url", "''"),
                ("prepopulate_id", "0"),
                ("safe_for_autoreplace", "0"),
                ("usage_count", "0"),
                ("is_active", "0"),
                ("created_by_policy", "0"),
                ("enforced_by_policy", "0"),
                ("starter_pack_id", "0"),
                ("search_url_post_params", "''"),
                ("sync_guid", "''"),
            ]
            .map(|(name, none)| {
                if known.contains(name) {
                    format!("COALESCE({name}, {none})")
                } else {
                    none.to_owned()
                }
            })
            .join(", ");
            let mut left = LeftOut::default();
            let mut rows = Vec::new();
            if !known.is_empty() {
                let sql = format!("SELECT {sql} FROM keywords ORDER BY id");
                each_row(&conn, &sql, &mut left, |row, _| {
                    rows.push(Row {
                        name: text(row, 0)?,
                        keyword: text(row, 1)?,
                        url: text(row, 2)?,
                        built_in: row.get::<_, i64>(3)? > 0,
                        replaceable: row.get::<_, i64>(4)? != 0,
                        used: row.get::<_, i64>(5)? > 0,
                        active: row.get(6)?,
                        policy: row.get::<_, i64>(7)? != 0 || row.get::<_, i64>(8)? != 0,
                        starter: row.get::<_, i64>(9)? != 0,
                        posts: !text(row, 10)?.is_empty(),
                        guid: text(row, 11)?,
                    });
                    Ok(())
                })?;
            }
            out.left.merge(&left);
            for row in rows {
                let is_chosen = (chosen.as_ref()).is_some_and(|it| {
                    it.url == row.url || (!it.guid.is_empty() && it.guid == row.guid)
                });
                if is_chosen {
                    chosen = None;
                }
                let is_own = row.built_in
                    && untouched.is_some_and(|site| chromium_url(&row.url).contains(site));
                if is_own {
                    untouched = None;
                }
                add(&mut out, row.engine(is_chosen || is_own));
            }
        }
        Err(Error::NotFound(_)) => {}
        Err(err) => return Err(err),
    }
    if let Some(row) = chosen {
        add(&mut out, row.engine(true));
    }
    Ok(out)
}

/// One of Chromium's, as it keeps it.
#[derive(Default)]
struct Row {
    name: String,
    keyword: String,
    url: String,
    built_in: bool,
    /// Never changed by the user.
    replaceable: bool,
    used: bool,
    /// 1 on, 2 turned off by the user, 0 not said.
    active: i64,
    policy: bool,
    /// Chromium's own `@tabs`, `@history` and the like.
    starter: bool,
    posts: bool,
    guid: String,
}

impl Row {
    fn engine(self, chosen: bool) -> Result<SearchEngine, &'static str> {
        // As Chromium reads one from before it kept whether it is on.
        let on = match self.active {
            0 => self.built_in || !self.replaceable || self.used,
            active => active == 1,
        };
        if self.policy {
            return Err("policy");
        }
        if self.url.starts_with("chrome-extension:") {
            return Err("extension");
        }
        if self.starter {
            return Err("not_web");
        }
        if self.posts {
            return Err("posts");
        }
        if !on && !chosen {
            return Err("inactive");
        }
        let mut url = chromium_url(&self.url);
        // The site's own address was a part only its browser can fill in.
        if self.built_in && self.url.starts_with('{') && !is_web(&url) {
            url.clear();
        }
        Ok(SearchEngine {
            name: self.name,
            url,
            shortcuts: shortcuts(on.then_some(self.keyword.as_str())),
            built_in: self.built_in,
            chosen,
        })
    }
}

/// The engine the user chose; none while it is still the browser's own. The computer's guarded preferences come
/// first, as macOS and Windows keep it there.
fn chromium_default(dir: &Path) -> Result<Option<Row>, Error> {
    for name in ["Secure Preferences", "Preferences"] {
        let prefs = preferences(&dir.join(name))?;
        let kept = &prefs["default_search_provider_data"]["template_url_data"];
        let word = |key: &str| kept[key].as_str().unwrap_or_default().to_owned();
        // Some are kept as text, some as numbers, and a flag may be either.
        let number = |key: &str| match &kept[key] {
            Value::String(text) => text.parse().unwrap_or(0),
            Value::Bool(on) => i64::from(*on),
            value => value.as_i64().unwrap_or(0),
        };
        if word("url").is_empty() {
            continue;
        }
        return Ok(Some(Row {
            name: word("short_name"),
            keyword: word("keyword"),
            url: word("url"),
            built_in: number("prepopulate_id") > 0,
            replaceable: number("safe_for_autoreplace") != 0,
            used: number("usage_count") > 0,
            active: number("is_active"),
            policy: number("created_by_policy") != 0
                || number("policy_origin") != 0
                || number("enforced_by_policy") != 0,
            starter: number("starter_pack_id") != 0,
            posts: !word("search_url_post_params").is_empty(),
            guid: word("synced_guid"),
        }));
    }
    Ok(None)
}

/// Null when there is no such file.
fn preferences(path: &Path) -> Result<Value, Error> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|err| Error::Format(err.to_string())),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(Value::Null),
        Err(err) => Err(io_error(path, err)),
    }
}

/// The site a browser searches with until the user chooses, which it writes nowhere; none where that isn't known.
fn browsers_own(profile: &Profile) -> Result<Option<&'static str>, Error> {
    let key = profile.id.split('/').next().unwrap_or_default();
    Ok(match key.split('-').next().unwrap_or_default() {
        "chrome" | "chromium" | "arc" | "dia" => Some("://www.google.com/"),
        "edge" => Some("://www.bing.com/"),
        "comet" => Some("://www.perplexity.ai/"),
        "brave" => {
            // By country, from the version of Brave's list the profile was made with.
            let prefs = preferences(&profile.dir.join("Preferences"))?;
            let country = prefs["countryid_at_install"].as_u64().unwrap_or(0);
            let since = match &[(country >> 8) as u8, country as u8] {
                b"CA" | b"DE" | b"FR" | b"GB" | b"US" => 17,
                b"AT" | b"ES" | b"MX" => 20,
                b"AR" | b"BR" => 21,
                b"IN" => 22,
                b"IT" => 26,
                b"AU" => 30,
                _ => return Ok(None),
            };
            let made = prefs["brave"]["search"]["default_version"].as_u64();
            (made >= Some(since)).then_some("://search.brave.com/")
        }
        _ => None,
    })
}

/// Stands for a part of an address that is dropped, until what it leaves empty goes with it.
const GONE: char = '\0';

/// Chromium's address with its own `{parts}` filled in or dropped, so only [`SEARCH_TERMS`] is left.
fn chromium_url(kept: &str) -> String {
    let kept = kept
        .replace("%7BsearchTerms%7D", SEARCH_TERMS)
        .replace("%7bsearchTerms%7d", SEARCH_TERMS);
    let mut url = String::new();
    let mut rest = kept.as_str();
    while let Some(end) = rest.find('}') {
        let Some(start) = rest[..end].rfind('{') else {
            url.push_str(&rest[..=end]);
            rest = &rest[end + 1..];
            continue;
        };
        url.push_str(&rest[..start]);
        let part = &rest[start + 1..end];
        let (part, optional) = match part.strip_suffix('?') {
            Some(part) => (part, true),
            None => (part, false),
        };
        match part {
            "searchTerms" | "google:unescapedSearchTerms" => url.push_str(SEARCH_TERMS),
            "google:baseURL" => url.push_str("https://www.google.com/"),
            "bing:baseURL" => url.push_str("https://www.bing.com/"),
            "yandex:searchPath" => url.push_str("search/"),
            "inputEncoding" => url.push_str("UTF-8"),
            "outputEncoding" if !optional => url.push_str("UTF-8"),
            "count" if !optional => url.push_str("10"),
            "startIndex" | "startPage" if !optional => url.push('1'),
            _ => url.push(GONE),
        }
        rest = &rest[end + 1..];
    }
    url.push_str(rest);
    tidy(&url)
}

/// `url` without what was dropped from it, nor the `name=` one was the whole value of.
fn tidy(url: &str) -> String {
    let at = url.find(['?', '#']).unwrap_or(url.len());
    let (page, query) = url.split_at(at);
    let page = page.replace(GONE, "");
    let mut marks = query.chars();
    let Some(mark) = marks.next() else {
        return page;
    };
    let pairs: Vec<String> = (marks.as_str().split('&'))
        .filter(|pair| {
            let value = pair.split_once('=').map_or(*pair, |(_, value)| value);
            !pair.is_empty() && !(value.contains(GONE) && value.trim_matches(GONE).is_empty())
        })
        .map(|pair| pair.replace(GONE, ""))
        .collect();
    if pairs.is_empty() {
        page
    } else {
        format!("{page}{mark}{}", pairs.join("&"))
    }
}

/// In `search.json.mozlz4`. Firefox keeps only the names of those it came with.
fn firefox(dir: &Path) -> Result<Readout<SearchEngine>, Error> {
    let kept = tabs::read_mozlz4(&dir.join("search.json.mozlz4"), "Firefox's search engines")?;
    let meta = &kept["metaData"];
    let named = |key: &str| meta[key].as_str().filter(|value| !value.is_empty());
    // Until the user chooses, only the browser's own is there. Older ones name it.
    let (by, chosen) = match named("defaultEngineId").or_else(|| named("appDefaultEngineId")) {
        Some(id) => ("id", Some(id)),
        None => ("_name", named("current")),
    };
    let mut out = Readout::default();
    for engine in kept["engines"].as_array().into_iter().flatten() {
        let chosen = chosen.is_some() && engine[by].as_str() == chosen;
        add(&mut out, firefox_engine(engine, chosen));
    }
    Ok(out)
}

fn firefox_engine(engine: &Value, chosen: bool) -> Result<SearchEngine, &'static str> {
    let own = &engine["_metaData"];
    let path = engine["_loadPath"].as_str().unwrap_or_default();
    let flag = |key: &str| engine[key].as_bool().unwrap_or(false);
    let built_in = flag("_isConfigEngine") || flag("_isAppProvided") || flag("_isBuiltin");
    if path.contains("[policy]") || path.contains("set-via-policy") {
        return Err("policy");
    }
    if !built_in && (path.contains("[addon]") || engine["_extensionID"].is_string()) {
        return Err("extension");
    }
    if own["hidden"].as_bool() == Some(true) && !chosen {
        return Err("inactive");
    }
    let id = engine["id"].as_str().unwrap_or_default();
    let url = match (engine["_urls"].as_array().into_iter().flatten())
        .find(|url| matches!(url["type"].as_str(), None | Some("text/html")))
    {
        Some(url) if url["method"].as_str().is_some_and(|by| by != "GET") => return Err("posts"),
        Some(url) => firefox_url(url),
        None if built_in => wikipedia(id).unwrap_or_default(),
        None => String::new(),
    };
    let words = [&own["alias"], &engine["_definedAlias"]].into_iter();
    let words = words.chain(engine["_definedAliases"].as_array().into_iter().flatten());
    let wikipedia =
        (built_in && !url.is_empty() && id.starts_with("wikipedia")).then_some("@wikipedia");
    Ok(SearchEngine {
        name: engine["_name"].as_str().unwrap_or_default().to_owned(),
        url,
        shortcuts: shortcuts(words.filter_map(Value::as_str).chain(wikipedia)),
        built_in,
        chosen,
    })
}

/// Firefox's own Wikipedia is one for each language, by its id: `wikipedia`, `wikipedia-de` or `wikipedia-sv-SE`.
fn wikipedia(id: &str) -> Option<String> {
    let language = match id.strip_prefix("wikipedia")?.strip_prefix('-') {
        None => "en".to_owned(),
        Some("kr") => "ko".to_owned(),
        Some("cz") => "cs".to_owned(),
        Some(tag) => match tag.split_once('-') {
            Some((language, region)) if region.chars().all(char::is_uppercase) => language,
            _ => tag,
        }
        .to_lowercase(),
    };
    Some(format!(
        "https://{language}.wikipedia.org/w/index.php?title=Special:Search&search={SEARCH_TERMS}"
    ))
}

/// Firefox keeps an address apart from the `name=value` pairs that follow it.
fn firefox_url(kept: &Value) -> String {
    let mut url = firefox_part(kept["template"].as_str().unwrap_or_default());
    for pair in kept["params"].as_array().into_iter().flatten() {
        // One with only a purpose is for another place than the address bar.
        let (Some(name), Some(value)) = (pair["name"].as_str(), pair["value"].as_str()) else {
            continue;
        };
        url.push(if url.contains('?') { '&' } else { '?' });
        url.push_str(name);
        url.push('=');
        url.push_str(&firefox_part(value));
    }
    tidy(&url)
}

fn firefox_part(kept: &str) -> String {
    let mut part = kept.to_owned();
    for (name, value) in [
        ("inputEncoding", "UTF-8"),
        ("outputEncoding", "UTF-8"),
        ("language", "*"),
        ("count", "20"),
        ("startIndex", "1"),
        ("startPage", "1"),
    ] {
        part = part.replace(&format!("{{{name}}}"), value);
        part = part.replace(&format!("{{{name}?}}"), &GONE.to_string());
    }
    part.replace("{searchTerms?}", SEARCH_TERMS)
}

/// Safari keeps only the name of the one it searches with: in its own settings, and a copy in the system's.
fn apple(dir: &Path) -> Result<Readout<SearchEngine>, Error> {
    let mut out = Readout::default();
    let (Some(library), Some(folder)) = (dir.parent(), dir.file_name()) else {
        return Ok(out);
    };
    let app = format!("com.apple.{}", folder.to_string_lossy());
    let own = format!("Containers/{app}/Data/Library/Preferences/{app}.plist");
    let own = settings(&library.join(own))?
        .as_ref()
        .and_then(|own| Some(own.get("SearchProviderShortName")?.as_string()?.to_owned()));
    let name = match own {
        Some(name) => Some(name),
        None => settings(&library.join("Preferences/.GlobalPreferences.plist"))?
            .as_ref()
            .and_then(|all| {
                let web = all.get("NSPreferredWebServices")?.as_dictionary()?;
                let search = web.get("NSWebServicesProviderWebSearch")?.as_dictionary()?;
                Some(search.get("NSDefaultDisplayName")?.as_string()?.to_owned())
            }),
    };
    if let Some(name) = name {
        let engine = SearchEngine {
            // It writes `Yahoo!`.
            name: name.trim_end_matches('!').to_owned(),
            url: String::new(),
            shortcuts: Vec::new(),
            built_in: true,
            chosen: true,
        };
        add(&mut out, Ok(engine));
    }
    Ok(out)
}

fn settings(path: &Path) -> Result<Option<plist::Dictionary>, Error> {
    match std::fs::read(path) {
        Ok(bytes) => plist::from_bytes(&bytes)
            .map(Some)
            .map_err(|err| Error::Format(err.to_string())),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(io_error(path, err)),
    }
}
