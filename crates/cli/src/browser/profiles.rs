//! The old profile registry and inheritance, owned by Rust [D515, D519].

use brigadier_core as core;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io;
use std::path::Path;
use unicode_normalization::UnicodeNormalization;

const HUES: [u8; 8] = [6, 4, 1, 5, 2, 3, 7, 8];

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Profile {
    pub id: String,
    name: String,
    hue: u8,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    deleting: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Places {
    pub profiles: Vec<Profile>,
    pub default_id: String,
    pub sessions: BTreeMap<String, String>,
    /// The profile picked for a site, or for one organisation on a shared git host, by `site_key`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub sites: BTreeMap<String, String>,
}

pub(crate) fn check_id(id: &str) -> io::Result<()> {
    if (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        Ok(())
    } else {
        Err(io::Error::other("Bad profile id"))
    }
}

impl Places {
    pub fn read(data: &Path) -> io::Result<Self> {
        let places: Self = match fs::read(data.join("browser/browser-profiles.json")) {
            Ok(bytes) => serde_json::from_slice(&bytes)?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => Self {
                profiles: vec![Profile {
                    id: "default".into(),
                    name: "Personal".into(),
                    hue: 6,
                    deleting: false,
                }],
                default_id: "default".into(),
                sessions: BTreeMap::new(),
                sites: BTreeMap::new(),
            },
            Err(e) => return Err(e),
        };
        let mut seen = HashSet::new();
        for profile in &places.profiles {
            check_id(&profile.id)?;
            name(&profile.name)?;
            if !HUES.contains(&profile.hue) || !seen.insert(&profile.id) {
                return Err(io::Error::other("Invalid profile registry"));
            }
        }
        places.known(&places.default_id)?;
        Ok(places)
    }

    pub fn write(&self, data: &Path) -> io::Result<()> {
        core::write_atomic(
            &data.join("browser/browser-profiles.json"),
            &serde_json::to_vec(self)?,
        )
    }

    pub fn known(&self, id: &str) -> io::Result<&Profile> {
        check_id(id)?;
        self.profiles
            .iter()
            .find(|p| p.id == id && !p.deleting)
            .ok_or_else(|| io::Error::other("No such browser profile, or it is being deleted"))
    }

    pub fn resolve(&self, data: &Path, session: &str, tab: Option<&str>) -> io::Result<String> {
        self.resolve_for(data, session, tab, None, None, None)
    }

    /// `resolve` for a page about to open at `url`; `space` and `project` are where Home stands.
    fn resolve_for(
        &self,
        data: &Path,
        session: &str,
        tab: Option<&str>,
        url: Option<&str>,
        space: Option<&str>,
        project: Option<&str>,
    ) -> io::Result<String> {
        if let Some(tab) = tab {
            core::check_id(tab)?;
            if let Some(id) = crate::tabs::profile(data, session, tab) {
                return Ok(if self.known(&id).is_ok() {
                    id
                } else {
                    self.default_id.clone()
                });
            }
        }
        let known = |id: &String| self.known(id).is_ok();
        let of_site = || {
            let site = url.and_then(site_key)?;
            self.sites.get(&site).cloned().filter(known)
        };
        let default = || self.default_id.clone();
        // Home has no chat to remember a pick for: the site decides, then where Home stands.
        if session == "-" || session == crate::HOME_DRAFT {
            let of_project = || core::projects::get(data, project?).ok()?.browser_profile;
            let of_space = || {
                let spaces = core::spaces::read(data).ok()?.spaces;
                let space = spaces.into_iter().find(|s| Some(s.id.as_str()) == space)?;
                space.browser_profile
            };
            return Ok(of_site()
                .or_else(|| of_project().filter(known))
                .or_else(|| of_space().filter(known))
                .unwrap_or_else(default));
        }
        let mut seen = HashSet::new();
        let mut at = Some(session.to_string());
        // The nearest session's project pick, or its space's for a loose chat, used when no session
        // on the way picked [D769].
        let mut of_project = None;
        while let Some(id) = at.filter(|id| id != "-") {
            if id != crate::HOME_DRAFT {
                core::check_id(&id)?;
            }
            if !seen.insert(id.clone()) {
                break;
            }
            if let Some(picked) = self.sessions.get(&id) {
                return Ok(if self.known(picked).is_ok() {
                    picked.clone()
                } else {
                    self.default_id.clone()
                });
            }
            if id == crate::HOME_DRAFT {
                break;
            }
            let next = parent(data, &id)?;
            // A loose chat's is its space's; a side chat's or worker's, its parent's.
            if of_project.is_none() {
                of_project = core::load(data, &id)
                    .ok()
                    .and_then(|spec| match spec.project {
                        Some(p) => core::projects::get(data, &p).ok()?.browser_profile,
                        None if next.is_some() => None,
                        None => {
                            let s = core::spaces::read(data).ok()?;
                            let at = s.of_chat(&id, None);
                            s.spaces
                                .iter()
                                .find(|x| x.id == at)?
                                .browser_profile
                                .clone()
                        }
                    })
                    .filter(known);
            }
            at = next;
        }
        // One whose project's move was cut short by a crash is the default one too.
        Ok(of_project.or_else(of_site).unwrap_or_else(default))
    }

    pub fn run(&mut self, data: &Path, session: &str, args: &[String]) -> io::Result<Value> {
        let op = args.first().map_or("list", String::as_str);
        let get = |i| crate::arg(args, i);
        let mut result = json!({});
        match op {
            "list" => {}
            "resolve" => {
                let value = |s: &&str| !s.starts_with("--");
                let opt = |name| crate::flag(args, name).filter(value);
                let tab = args.get(1).map(String::as_str).filter(value);
                let (url, space, project) = (opt("--url"), opt("--space"), opt("--project"));
                let profile = self.resolve_for(data, session, tab, url, space, project)?;
                return Ok(json!({"ok": true, "profile": profile, "site": url.and_then(site_key)}));
            }
            "create" => {
                let name = name(get(1)?)?;
                let hue = match crate::flag(args, "--hue") {
                    Some(h) => hue(h)?,
                    None => HUES
                        .into_iter()
                        .find(|h| !self.profiles.iter().any(|p| p.hue == *h && !p.deleting))
                        .unwrap_or(HUES[0]),
                };
                let id = new_id(&name, &self.profiles)?;
                self.profiles.push(Profile {
                    id: id.clone(),
                    name,
                    hue,
                    deleting: false,
                });
                result["profile"] = id.into();
            }
            "session-pick" => {
                if session == "-" {
                    return Err(io::Error::other("Pick a session first"));
                }
                if session != crate::HOME_DRAFT {
                    core::load(data, session)?;
                }
                let id = get(1)?;
                if id == "-" {
                    self.sessions.remove(session);
                } else {
                    self.known(id)?;
                    self.sessions.insert(session.into(), id.into());
                }
            }
            "site-pick" => {
                let site = site_key(get(1)?).ok_or_else(|| io::Error::other("Not a web site"))?;
                let id = get(2)?;
                if id == "-" {
                    self.sites.remove(&site);
                } else {
                    self.known(id)?;
                    self.sites.insert(site.clone(), id.into());
                }
                result["site"] = site.into();
            }
            "tab-pick" => {
                self.known(get(2)?)?;
                return crate::tabs::run(
                    data,
                    &["tabs", session, "profile", get(1)?, get(2)?].map(String::from),
                );
            }
            // Main has cleared its engine data: the entry and the profile's own folder go.
            "forget" => {
                let id = get(1)?;
                check_id(id)?;
                let at = self
                    .profiles
                    .iter()
                    .position(|p| p.id == id && p.deleting)
                    .ok_or_else(|| io::Error::other("The profile isn't marked for deleting"))?;
                match fs::remove_dir_all(data.join("browser").join(id)) {
                    Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
                    _ => {}
                }
                self.profiles.remove(at);
                super::imports::forget_profile(data, id);
            }
            "rename" | "recolour" | "move" | "make-default" | "delete-mark" => {
                let id = get(1)?;
                self.known(id)?;
                let at = self.profiles.iter().position(|p| p.id == id).unwrap();
                match op {
                    "rename" => self.profiles[at].name = name(get(2)?)?,
                    "recolour" => self.profiles[at].hue = hue(get(2)?)?,
                    "move" => {
                        let to: usize = get(2)?.parse().map_err(io::Error::other)?;
                        let moved = self.profiles.remove(at);
                        self.profiles.insert(to.min(self.profiles.len()), moved);
                    }
                    "make-default" => {
                        self.default_id = id.into();
                        self.sessions.remove(crate::HOME_DRAFT);
                    }
                    _ => {
                        if id == self.default_id {
                            return Err(io::Error::other("The default profile can't be deleted"));
                        }
                        if self.profiles.iter().filter(|p| !p.deleting).count() <= 1 {
                            return Err(io::Error::other("The last profile can't be deleted"));
                        }
                        self.profiles[at].deleting = true;
                        for profile in self.sessions.values_mut() {
                            if profile == id {
                                *profile = self.default_id.clone();
                            }
                        }
                        self.sites.retain(|_, profile| profile != id);
                    }
                }
            }
            _ => return Err(io::Error::other("Unknown browser profiles operation")),
        }
        if op != "list" {
            self.write(data)?;
        }
        if matches!(op, "delete-mark" | "forget") {
            core::projects::to_default_profile(data, Some(get(1)?))?;
        }
        let mut out = serde_json::to_value(&*self)?;
        out["ok"] = true.into();
        out["sites"] = json!(self.sites);
        for key in ["profile", "site"] {
            if !result[key].is_null() {
                out[key] = result[key].clone();
            }
        }
        Ok(out)
    }
}

/// What a site's pick is kept by: its host, with any port of its own, or `host/organisation` on
/// the shared git hosts. Takes a web address or a key it made before; None for anything else.
pub(crate) fn site_key(input: &str) -> Option<String> {
    if input.contains(|c: char| c.is_whitespace() || c.is_control()) {
        return None;
    }
    let (rest, full) = match input.split_once("://") {
        Some((scheme, rest)) => {
            let web = ["http", "https"]
                .iter()
                .any(|s| scheme.eq_ignore_ascii_case(s));
            (web.then_some(rest)?, true)
        }
        None => (input, false),
    };
    // A browser reads a backslash as a slash.
    let end = rest.find(['/', '\\', '?', '#']).unwrap_or(rest.len());
    let (mut authority, path) = rest.split_at(end);
    if full && let Some((_, host)) = authority.rsplit_once('@') {
        authority = host;
    }
    let (host, port) = match authority.rsplit_once(':') {
        Some(parts) if !authority.ends_with(']') => parts,
        _ => (authority, ""),
    };
    let mut site = host.to_ascii_lowercase();
    let valid = match site.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
        Some(ip) => ip.parse::<std::net::Ipv6Addr>().is_ok(),
        None => is_word(&site),
    };
    if !valid || !port.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if !port.is_empty() {
        let port: u16 = port.parse().ok()?;
        if port != 80 && port != 443 {
            site = format!("{site}:{port}");
        }
    }
    // The first path parts an organisation's name follows, then those that are the host's own pages.
    let (before, own): (&[&str], &str) = match site.as_str() {
        "github.com" => (
            &["orgs", "organizations", "enterprises"],
            "login logout signup join session sessions settings notifications pulls issues explore \
             marketplace sponsors topics search new features pricing about site security contact \
             enterprise team customer-stories readme collections events trending codespaces copilot \
             account apps users graphql api",
        ),
        "gitlab.com" => (
            &["groups"],
            "users explore dashboard admin help search - api oauth assets uploads",
        ),
        "bitbucket.org" => (
            &[],
            "account product site dashboard repo snippets socialauth",
        ),
        _ => return Some(site),
    };
    let path = path.split(['?', '#']).next()?.to_ascii_lowercase();
    let mut parts = path.split(['/', '\\']).filter(|part| !part.is_empty());
    let owner = parts.next().and_then(|first| {
        if before.contains(&first) {
            parts.next()
        } else {
            Some(first)
        }
    });
    Some(
        match owner.filter(|o| is_word(o) && !own.split(' ').any(|page| page == *o)) {
            Some(owner) => format!("{site}/{owner}"),
            // One of the host's own pages: it stands for no organisation.
            None => site,
        },
    )
}

/// A host's or organisation's name, as an address spells it.
fn is_word(s: &str) -> bool {
    s.contains(|c: char| c.is_ascii_alphanumeric())
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "-._".contains(c))
}

fn name(value: &str) -> io::Result<String> {
    let value = value.trim();
    if value.is_empty() || value.contains(char::is_control) {
        return Err(io::Error::other("Give the profile a name"));
    }
    Ok(value.into())
}

fn hue(value: &str) -> io::Result<u8> {
    value
        .parse()
        .ok()
        .filter(|n| HUES.contains(n))
        .ok_or_else(|| io::Error::other("Pick a profile colour from 1 to 8"))
}

fn new_id(name: &str, taken: &[Profile]) -> io::Result<String> {
    let mut slug = String::new();
    for ch in name.to_lowercase().nfkd() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch);
        } else if !slug.is_empty() && !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let slug = slug.trim_matches('-');
    let slug = if slug.is_empty() {
        "profile"
    } else {
        &slug[..slug.len().min(48)]
    };
    loop {
        let mut random = [0u8; 3];
        core::adapters::fill_random(&mut random);
        let suffix: String = random.iter().map(|b| format!("{b:02x}")).collect();
        let id = format!("{slug}-{suffix}");
        if !taken.iter().any(|p| p.id == id) {
            return Ok(id);
        }
    }
}

fn parent(data: &Path, id: &str) -> io::Result<Option<String>> {
    if let Some(link) = crate::workers::link(data, id) {
        return Ok(Some(link.parent));
    }
    let spec = match core::load(data, id) {
        Ok(s) => s,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    if let Some(origin) = spec.fork_of {
        return Ok(Some(origin));
    }
    // A note's side chat records its note's exact path, including the owning session [D281].
    let owner = spec
        .opts
        .get("note")
        .and_then(|note| Path::new(note).strip_prefix(data.join("sessions")).ok())
        .and_then(|path| path.components().next())
        .and_then(|part| part.as_os_str().to_str());
    Ok(owner.map(String::from))
}
