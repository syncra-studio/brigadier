//! Spaces and folders (app/shared/spaces.ts): the spaces the user made, each holding projects and
//! chats, loose ones (in no project) too, and folders of chats inside them, kept in `spaces.json`.
//! Rust alone decides what is where; the daemon sends it with the lists, rows and projects marked.

use crate::projects::{self, Roots};
use crate::write_atomic;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::{fs, io};

mod pulls;
pub use pulls::{DismissedPr, PullFilter, PullFolderPrefs};

const FILE: &str = "spaces.json";
/// Proposed: a name is at most this many characters, as a project's.
const NAME_CHARS: usize = 80;
/// The Inbox's id, as the app names it: no space can have it.
pub const INBOX: &str = "all";

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Space {
    pub id: String,
    pub name: String,
    /// `emoji:<it>`, `glyph:<name>` (one of the app's icons), `image:<file>` (copied into `dir`),
    /// or None.
    #[serde(default)]
    pub icon: Option<String>,
    /// A place in the project colours; None: its name's.
    #[serde(default)]
    pub colour: Option<u8>,
    /// How strongly its colour tints the window, 0 to 100; None: 100.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intensity: Option<u8>,
    /// A hue of its own, 0 to 359, picked on the theme's pad: the window takes it, at the presets'
    /// calm lightness and colourfulness (theme.css), in place of `colour`'s.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hue: Option<u16>,
    /// How far its colour is mixed into black, 0 to 100; None: 0, as bright as the presets.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub depth: Option<u8>,
    /// Light or dark, or as the system is; None: dark.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<Mode>,
    /// The GitHub account and browser profile a project takes as it comes in (`space put`); its
    /// loose chats' tabs open in the profile too.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub github_account: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub browser_profile: Option<String>,
    /// Its Chats group (the loose chats) closed, as a project's `folded`.
    #[serde(default)]
    pub folded: bool,
    /// How its sidebar lists its chats; None: by what they need, the Inbox view.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view: Option<View>,
    /// The live folders it hides of those that show by themselves: "pulls", "runs".
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hidden_live: Vec<String>,
}

/// A space's chats in the sidebar: by what they need (Needs you, Working, Quiet), or by project.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum View {
    Inbox,
    Projects,
}

/// A space's window: light, dark, or as the system is.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Auto,
    Light,
    Dark,
}

/// A folder of chats, inside `parent` or at the top of its space: of any of the space's chats
/// (`project` None), or tied to one project, its chats only; `place` sorts it among its siblings.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Folder {
    pub id: String,
    pub name: String,
    pub space: String,
    #[serde(default)]
    pub project: Option<String>,
    #[serde(default)]
    pub parent: Option<String>,
    #[serde(default)]
    pub place: u64,
    #[serde(default = "open")]
    pub open: bool,
    /// When it was pinned, its order among its space's pinned (high first); none: not pinned.
    #[serde(default)]
    pub pinned: Option<u64>,
    /// What fills it, when it fills itself; nothing else goes in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub live: Option<Live>,
}

/// A live folder's filling: a schedule's runs, Rust putting each new one in; or its space's pull
/// requests waiting on you, which the app lists in it.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Live {
    Runs { schedule: String },
    Pulls,
}

fn open() -> bool {
    true
}

/// Where a folder goes (`FolderSpot`).
#[derive(Deserialize, Clone, Debug)]
pub struct Spot {
    pub space: String,
    #[serde(default)]
    pub project: Option<String>,
    #[serde(default)]
    pub parent: Option<String>,
    #[serde(default)]
    pub place: u64,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Default, Debug)]
#[serde(default)]
pub struct Saved {
    pub rev: u64,
    /// The foot's order; never empty once read.
    pub spaces: Vec<Space>,
    /// The Inbox's look (`inbox()`), once the user changed it. Never one of `spaces`: it holds nothing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inbox: Option<Space>,
    pub folders: Vec<Folder>,
    /// Each project's space; one not here, or in a space that's gone, is in the first.
    pub projects: BTreeMap<String, String>,
    /// The projects whose group is closed.
    pub folded: BTreeSet<String>,
    /// Each loose chat's space, as `projects`.
    pub chats: BTreeMap<String, String>,
    /// The folder each chat is in.
    pub within: BTreeMap<String, String>,
    /// What each pull requests folder lists, by its id or its space's.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub pull_prefs: BTreeMap<String, PullFolderPrefs>,
    /// What a newer build keeps here, written back as it was.
    #[serde(flatten)]
    pub rest: serde_json::Map<String, Value>,
}

/// The first run's one space, holding everything.
fn main_space() -> Space {
    Space {
        id: "main".into(),
        name: "Default".into(),
        icon: Some("emoji:🏠".into()),
        colour: None,
        intensity: None,
        hue: None,
        depth: None,
        mode: None,
        github_account: None,
        browser_profile: None,
        folded: false,
        view: None,
        hidden_live: Vec::new(),
    }
}

/// A space's own folder, at this exact path: its icon image. Removed with the space [D35].
pub fn dir(data: &Path, id: &str) -> PathBuf {
    data.join("spaces").join(id)
}

/// Its image icon's file, when it has one.
pub fn image(space: &Space) -> Option<&str> {
    space.icon.as_deref()?.strip_prefix("image:")
}

pub fn err<T>(message: impl Into<String>) -> io::Result<T> {
    Err(io::Error::other(message.into()))
}

/// The records as kept; none yet: Default alone.
pub fn read(data: &Path) -> io::Result<Saved> {
    let mut saved: Saved = match fs::read(data.join(FILE)) {
        Ok(bytes) => serde_json::from_slice(&bytes)?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => Saved::default(),
        Err(e) => return Err(e),
    };
    if saved.spaces.is_empty() {
        saved.spaces.push(main_space());
    }
    Ok(saved)
}

/// Changes the records under `spaces.lock`, so the CLI and the daemon never lose each other's
/// writes, then lets each chat that left its folder's reach out; writes them only if that moved
/// anything, with the next rev.
pub fn change(data: &Path, f: impl FnOnce(&mut Saved) -> io::Result<()>) -> io::Result<Saved> {
    let _lock = projects::lock(data, "spaces.lock")?;
    let mut saved = read(data)?;
    let before = saved.clone();
    f(&mut saved)?;
    tidy(data, &mut saved);
    if saved != before || !data.join(FILE).exists() {
        saved.rev = before.rev + 1;
        write_atomic(&data.join(FILE), &serde_json::to_vec_pretty(&saved)?)?;
    }
    Ok(saved)
}

/// A name as kept: trimmed, cut to `NAME_CHARS`, never empty.
pub fn name(raw: &str, what: &str) -> io::Result<String> {
    let name: String = raw.trim().chars().take(NAME_CHARS).collect();
    if name.is_empty() {
        return err(format!("A {what} needs a name."));
    }
    Ok(name)
}

/// An id the app made: plain name characters only.
pub fn check_id(id: &str) -> io::Result<()> {
    let plain = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '_';
    if id.is_empty() || id.len() > 128 || id.starts_with('-') || !id.chars().all(plain) {
        return err(format!("invalid id {id:?}"));
    }
    Ok(())
}

/// A space's look: one emoji, one of the app's icons by name, or an image copied in; a colour
/// among the tiles' or a hue; an intensity and a depth up to 100; and its picks' plain names.
pub fn check_look(space: &Space) -> io::Result<()> {
    let ok = |i: &str| match i.split_once(':') {
        Some(("emoji", e)) => projects::icon::one_emoji(e),
        Some(("glyph", g)) => {
            !g.is_empty() && g.len() <= 40 && g.chars().all(|c| c.is_ascii_alphanumeric())
        }
        Some(("image", f)) => f.starts_with("icon-") && !f.contains(['/', '\\']),
        _ => false,
    };
    if space.icon.as_deref().is_some_and(|i| !ok(i)) {
        return err("A space's icon is one emoji, one of the app's icons, or an image.");
    }
    if space
        .colour
        .is_some_and(|c| u32::from(c) >= projects::icon::TAGS)
    {
        return err("That isn't one of the colours.");
    }
    if space.intensity.is_some_and(|i| i > 100) || space.depth.is_some_and(|d| d > 100) {
        return err("Intensity and depth go up to 100.");
    }
    if space.hue.is_some_and(|h| h >= 360) {
        return err("A hue is 0 to 359.");
    }
    let plain = |p: &String| {
        p.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    };
    if (space.github_account.iter().chain(&space.browser_profile))
        .any(|p| p.is_empty() || p.len() > 128 || p.starts_with('-') || !plain(p))
    {
        return err("That isn't a GitHub login or a browser profile.");
    }
    Ok(())
}

impl Saved {
    /// The first space; "main" only for records never read.
    pub fn first(&self) -> &str {
        self.spaces.first().map_or("main", |s| &s.id)
    }

    /// The Inbox as it looks: the user's, else the app's own tray, with no colour.
    pub fn inbox(&self) -> Space {
        self.inbox.clone().unwrap_or_else(|| Space {
            id: INBOX.into(),
            name: "Inbox".into(),
            icon: None,
            colour: None,
            intensity: None,
            hue: None,
            depth: None,
            mode: None,
            github_account: None,
            browser_profile: None,
            folded: false,
            view: None,
            hidden_live: Vec::new(),
        })
    }

    pub fn has(&self, space: &str) -> bool {
        self.spaces.iter().any(|s| s.id == space)
    }

    fn kept<'a>(&'a self, space: Option<&'a String>) -> &'a str {
        match space {
            Some(s) if self.has(s) => s,
            _ => self.first(),
        }
    }

    pub fn of_project(&self, id: &str) -> &str {
        self.kept(self.projects.get(id))
    }

    /// The space a chat shows in: its project's, a loose chat's own.
    pub fn of_chat(&self, id: &str, project: Option<&str>) -> &str {
        match project {
            Some(p) => self.of_project(p),
            None => self.kept(self.chats.get(id)),
        }
    }

    pub fn folder(&self, id: &str) -> Option<&Folder> {
        self.folders.iter().find(|f| f.id == id)
    }

    pub fn folder_mut(&mut self, id: &str) -> io::Result<&mut Folder> {
        match self.folders.iter_mut().find(|f| f.id == id) {
            Some(f) => Ok(f),
            None => err(format!("no folder {id}")),
        }
    }

    /// Whether a chat may be in a folder: one of its space's, and where the folder is tied to a
    /// project, that project's.
    pub fn reaches(&self, f: &Folder, id: &str, project: Option<&str>) -> bool {
        f.space == self.of_chat(id, project)
            && (f.project.is_none() || f.project.as_deref() == project)
    }

    /// The folder a chat is in, while archived none.
    pub fn within_of(&self, id: &str, project: Option<&str>, archived: bool) -> Option<&str> {
        let f = self.folder(self.within.get(id)?)?;
        (!archived && self.reaches(f, id, project)).then_some(f.id.as_str())
    }

    /// The folders inside `id`, at any depth.
    pub fn below(&self, id: &str) -> Vec<String> {
        let mut found: Vec<String> = vec![];
        let mut next = vec![id.to_string()];
        while let Some(at) = next.pop() {
            for f in self
                .folders
                .iter()
                .filter(|f| f.parent.as_deref() == Some(&at))
            {
                if !found.contains(&f.id) && f.id != id {
                    found.push(f.id.clone());
                    next.push(f.id.clone());
                }
            }
        }
        found
    }

    /// Checks where a folder would go, its space and project taken from its parent's when it has
    /// one, as a folder sits with its parent.
    pub fn spot(&self, spot: Spot) -> io::Result<Spot> {
        if let Some(parent) = &spot.parent {
            let Some(p) = self.folder(parent) else {
                return err(format!("no folder {parent}"));
            };
            if p.live.is_some() {
                return err("A live folder fills itself.");
            }
            return Ok(Spot {
                space: p.space.clone(),
                project: p.project.clone(),
                ..spot
            });
        }
        if !self.has(&spot.space) {
            return err(format!("no space {}", spot.space));
        }
        if let Some(p) = &spot.project
            && self.of_project(p) != spot.space
        {
            return err("That project is in another space.");
        }
        Ok(spot)
    }

    /// The row as sent: the space it shows in, and the folder it's in there.
    pub fn mark_row(&self, row: &mut Value) {
        let id = row["id"].as_str().unwrap_or("").to_string();
        let project = row["project"].as_str().map(String::from);
        let archived = !row["archived"].is_null();
        let space = self.of_chat(&id, project.as_deref()).to_string();
        let within = self.within_of(&id, project.as_deref(), archived);
        row["within"] = within.map(String::from).into();
        row["space"] = space.into();
    }

    /// The project as sent: its space, and whether its group is closed.
    pub fn mark_project(&self, project: &mut Value) {
        let id = project["id"].as_str().unwrap_or("").to_string();
        project["space"] = self.of_project(&id).into();
        project["folded"] = self.folded.contains(&id).into();
    }
}

/// A chat's project as its record says, or None once it's gone. One that can't be read now is
/// left as it is (Err).
pub fn project_of(
    data: &Path,
    id: &str,
    list: &[projects::Project],
    roots: &mut Roots,
) -> io::Result<Option<Option<String>>> {
    match crate::load(data, id) {
        Ok(spec) => Ok(Some(projects::of(&spec, list, roots))),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// What every change ends with: a project's folders follow it, a folder whose parent or space
/// went is put at its space's top or in the first space, and a chat gone, or out of its folder's
/// reach, leaves it.
fn tidy(data: &Path, saved: &mut Saved) {
    let first = saved.first().to_string();
    let homes: Vec<Option<String>> = (saved.folders.iter())
        .map(|f| f.project.as_ref().map(|p| saved.of_project(p).to_string()))
        .collect();
    let ids: Vec<String> = saved.folders.iter().map(|f| f.id.clone()).collect();
    let spaces: Vec<String> = saved.spaces.iter().map(|s| s.id.clone()).collect();
    for (f, home) in saved.folders.iter_mut().zip(homes) {
        if let Some(home) = home {
            f.space = home;
        } else if !spaces.contains(&f.space) {
            f.space = first.clone();
        }
        if f.parent.as_ref().is_some_and(|p| !ids.contains(p)) {
            f.parent = None;
        }
    }
    saved.tidy_pulls();
    if saved.within.is_empty() {
        return;
    }
    let list = projects::list(data).unwrap_or_default();
    let mut roots = Roots::default();
    let members: Vec<(String, String)> = saved.within.clone().into_iter().collect();
    for (chat, folder) in members {
        let keep = match saved.folder(&folder) {
            None => false,
            Some(f) => match project_of(data, &chat, &list, &mut roots) {
                Ok(Some(project)) => saved.reaches(f, &chat, project.as_deref()),
                Ok(None) => {
                    saved.chats.remove(&chat);
                    false
                }
                Err(_) => true,
            },
        };
        if !keep {
            saved.within.remove(&chat);
        }
    }
}

/// Before the first space changes (an order, a delete), what sat in it by having no space of its
/// own is put there for good: every project and loose chat that has none.
pub fn hold_first(data: &Path, saved: &mut Saved) -> io::Result<()> {
    let first = saved.first().to_string();
    for p in projects::list(data)? {
        saved.projects.entry(p.id).or_insert_with(|| first.clone());
    }
    for id in crate::ids(data) {
        if crate::load(data, &id).is_ok_and(|s| s.project.is_none()) {
            saved.chats.entry(id).or_insert_with(|| first.clone());
        }
    }
    Ok(())
}

/// A new loose chat's space: `space` while it's there, else the one it has, else the first.
pub fn begin(data: &Path, id: &str, space: Option<&str>) -> io::Result<()> {
    change(data, |s| {
        match space.filter(|sp| s.has(sp)) {
            Some(sp) => s.chats.insert(id.into(), sp.into()),
            None => {
                let first = s.first().to_string();
                s.chats.entry(id.into()).or_insert(first);
                None
            }
        };
        Ok(())
    })
    .map(drop)
}

/// A schedule's new run goes in the folder keeping its runs, a loose one to that folder's space.
pub fn land(data: &Path, chat: &str, schedule: &str) -> io::Result<()> {
    let live = Some(Live::Runs {
        schedule: schedule.into(),
    });
    let loose = crate::load(data, chat)?.project.is_none();
    change(data, |s| {
        if let Some(f) = s.folders.iter().find(|f| f.live == live).cloned() {
            if loose {
                s.chats.insert(chat.into(), f.space);
            }
            // One its folder doesn't reach, tidy takes out again.
            s.within.insert(chat.into(), f.id);
        }
        Ok(())
    })
    .map(drop)
}

/// A deleted chat drops out.
pub fn drop_session(data: &Path, id: &str) -> io::Result<()> {
    change(data, |s| {
        s.chats.remove(id);
        s.within.remove(id);
        Ok(())
    })
    .map(drop)
}

/// A removed project drops out, its folders with it.
pub fn drop_project(data: &Path, id: &str) -> io::Result<()> {
    change(data, |s| {
        s.projects.remove(id);
        s.folded.remove(id);
        s.folders.retain(|f| f.project.as_deref() != Some(id));
        Ok(())
    })
    .map(drop)
}

/// After a chat joined a project: out of a folder that no longer takes it.
pub fn settle(data: &Path) -> io::Result<()> {
    change(data, |_| Ok(())).map(drop)
}
