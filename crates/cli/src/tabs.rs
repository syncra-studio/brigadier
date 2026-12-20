//! The tabs over a chat or session, one system for both [D360, D361]: which are open, their order
//! and which is in front, kept in the session's folder and gone with it [D35]. Home's live beside
//! its draft. The Chat tab is implied, always first. Every change is safe to send twice, except
//! `reopen`, and answers the whole state with a `rev` that only grows, so the app can tell Rust's
//! newer word from an older one after a lost reply [D30, D71].

mod group;
mod home;
mod list;
mod read;
pub(crate) mod target;
pub(crate) mod terminal;

use home::is_home;
pub use home::{back, carry};
pub use read::phone;
pub(crate) use read::{browser, mockup_open, profile};

use crate::{HOME_DRAFT, USAGE, arg};
use brigadier_core::{self as core, projects, session, worktrees};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};
use target::{check_target, relative};

const CHAT: &str = "chat";
/// The old app's New tab chooser, and a terminal, its shell on its own host (`terminal`) [D315]; a pull request with its
/// number, or `list` for the session's PRs [D205]; the Review diff [D1014, D1032]; an attachment, `<id>/<its name>`, as the old app opened a
/// pasted text or a text file in a tab, and now every file that isn't an image [D2098, D2104]; the
/// card's Background history [D200]; a note, by its id [D244]; the session repository's Actions [D264]; a web page, by
/// its address [D2002]; a mockup, by its worker [D2066]; the session's Mockups list; the one Agents tab, `workers` on a worker or
/// none, `subagents` on a subagent [D80].
const KINDS: [&str; 14] = [
    "new",
    "terminal",
    "pr",
    "review",
    "attachment",
    "background",
    "note",
    "actions",
    "browser",
    "mockup",
    "mockups",
    "workers",
    "subagents",
    "device",
];
const TERMINAL: &str = "terminal";
const NEW: &str = "new";
/// A checkout file, opened by `file` only, as it needs a line and a preview too [D1002, D1032].
const FILE: &str = "file";

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
struct Tab {
    id: String,
    kind: String,
    /// The tab it was opened from: where a close goes back to.
    opener: String,
    /// What a file or PR tab shows: its file's path, or the PR's number.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    target: Option<String>,
    /// A file tab's line last asked for, and whether it's the preview the next file opened takes
    /// the place of, as in the old app [D1002].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    line: Option<u32>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    preview: bool,
    /// A Review tab's scope last picked, so it comes back after a restart [D1187].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    scope: Option<String>,
    /// A browser tab's profile; none is the default one [D516].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    profile: Option<String>,
    /// The session of the agent working a browser tab, its own or a worker's; none for the user's own [D516].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    driver: Option<String>,
    /// An agent works it as the user gave it: leaving or closing its page asks (agent.ts) [C41].
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    given: bool,
    /// An old mockup's tab group [D2066], read only to undo it: its tab is the user's again.
    #[serde(default, skip_serializing)]
    group: Option<String>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
struct Closed {
    tab: Tab,
    index: usize,
    /// When it closed, in ms: the phone's Tabs sheet says how long ago.
    #[serde(default)]
    at: u64,
}

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
struct Tabs {
    rev: u64,
    active: String,
    tabs: Vec<Tab>,
    closed: Vec<Closed>,
    /// Each agent's tab group here, by its session's id (group.rs) [mockup-rebuild D12].
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    groups: BTreeMap<String, group::Group>,
    /// The terminal the last change brought to the front, for the app's panel to show: the tab it
    /// was opened from stays in front, so the app has nothing to write back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    terminal: Option<String>,
    /// The file tab the last change asked to show its line: the app scrolls there, again too.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reveal: Option<String>,
}

impl Tabs {
    fn front_terminal(&mut self) {
        let front = self.tabs.iter().find(|t| t.id == self.active);
        self.terminal = front.filter(|t| t.kind == TERMINAL).map(|t| t.id.clone());
        if let Some(t) = front.filter(|_| self.terminal.is_some()) {
            let back = self
                .tabs
                .iter()
                .find(|o| o.id == t.opener && o.kind != TERMINAL);
            self.active = back.map_or(CHAT.into(), |o| o.id.clone());
        }
    }
}

fn file(data: &Path, id: &str) -> PathBuf {
    if let Some(project) = id.strip_prefix("@home:") {
        data.join(format!("home-tabs-{project}.json"))
    } else if id == HOME_DRAFT {
        data.join("home-tabs.json")
    } else {
        core::session_dir(data, id).join("tabs.json")
    }
}

/// Commands run at once on the daemon's threads: every change holds the session's lifecycle lock,
/// so it can't overwrite another or land on a session being archived or deleted [D35].
fn lock(data: &Path, id: &str) -> io::Result<File> {
    if is_home(id) {
        projects::lock(data, "home-tabs.lock")
    } else {
        worktrees::lock(&core::session_dir(data, id))
    }
}

/// None yet, or not readable as tabs: only the Chat tab, which is never lost.
fn read(path: &Path) -> Tabs {
    let mut tabs: Tabs = crate::workers::read_json(path).unwrap_or_default();
    // A saved tab of a kind this build no longer draws would crash the app: it's dropped [D30].
    let known = |t: &Tab| t.kind == FILE || KINDS.contains(&t.kind.as_str());
    tabs.tabs.retain(known);
    // Saved Workers and Subagents tabs are one Agents tab now: the first is kept.
    let mut team = false;
    tabs.tabs
        .retain(|t| !list::same_kind(&t.kind, "workers") || !std::mem::replace(&mut team, true));
    tabs.closed.retain(|c| known(&c.tab));
    // A profile names the browser's storage folder (main's browser/profiles.ts): one that isn't plain is the default.
    let plain = |id: &str| {
        (1..=64).contains(&id.len())
            && (id.bytes()).all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    };
    let saved = tabs.closed.iter_mut().map(|c| &mut c.tab);
    for tab in tabs.tabs.iter_mut().chain(saved) {
        if !tab.profile.as_deref().is_none_or(plain) {
            tab.profile = None;
        }
        if tab
            .driver
            .as_deref()
            .is_some_and(|d| core::check_id(d).is_err())
        {
            tab.driver = None;
        }
    }
    if !tabs.tabs.iter().any(|t| t.id == tabs.active) {
        tabs.active = CHAT.into();
    }
    // A strip saved with a terminal in front; a newer one keeps the terminal a change brought up.
    if tabs
        .tabs
        .iter()
        .any(|t| t.id == tabs.active && t.kind == TERMINAL)
    {
        tabs.front_terminal();
    }
    // A tab of an old mockup's group is a plain browser tab of the user's. Not written here, off
    // the lock: the next change writes it so, `group` never serialized.
    let saved = tabs.closed.iter_mut().map(|c| &mut c.tab);
    for tab in tabs.tabs.iter_mut().chain(saved) {
        if tab.group.take().is_some() {
            tab.driver = None;
        }
    }
    tabs
}

fn write(path: &Path, tabs: &Tabs) -> io::Result<()> {
    core::write_atomic(path, &serde_json::to_vec(tabs)?)
}

fn state(tabs: &Tabs) -> Value {
    json!({"ok": true, "rev": tabs.rev, "active": tabs.active, "tabs": tabs.tabs, "groups": tabs.groups, "terminal": tabs.terminal, "reveal": tabs.reveal})
}

/// `tabs <id> [open <tab> <kind> [<target>] | replace <tab> <kind> [<target>] | url <tab> <url> | drive <tab> <url> <driver> | user <tab> | ungroup <driver> | fold <driver> <yes|no> | move-group <driver> <to> | file <tab> <path> <line|-> <keep|preview> |
/// keep <tab> | scope <tab> <scope> | select <tab> | close <tab> | close-others <tab> | close-right <tab> | move <tab> <to> |
/// reopen | take <@home…> <tab>…] [--behind]`, for a session or Home; `--behind` keeps the tab in front, as a worker's `show` [D519].
pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    if matches!(args[0].as_str(), "terminal" | "shell") {
        return terminal::run(data, args);
    }
    let id = arg(args, 1)?;
    let path = file(data, id);
    let Some(op) = args.get(2).map(String::as_str) else {
        // Groups as a change would leave them: a strip saved before groups had drivers, no colours.
        let mut tabs = read(&path);
        tabs.regroup(id);
        return Ok(state(&tabs));
    };
    if op == "take" {
        return home::take(data, id, arg(args, 3)?, &args[4..]);
    }
    let _one = lock(data, id)?;
    let home = is_home(id);
    if !home {
        core::load(data, id)?;
    }
    // Read under the lock: a terminal can't land on a session that started archiving just now.
    let shut = (!home)
        .then(|| session::closed(&core::session_dir(data, id)))
        .flatten();
    let allowed = |kind: &str| match shut.filter(|_| kind == TERMINAL) {
        Some(why) => Err(io::Error::other(why)),
        None if kind == "mockups" && !crate::mods::mockups_on(data) => {
            Err(io::Error::other(crate::relay::mockup::OFF))
        }
        None => Ok(()),
    };
    let kind = || {
        let kind = arg(args, 4)?;
        if !KINDS.contains(&kind) {
            return Err(io::Error::other(format!("unknown tab kind {kind}")));
        }
        allowed(kind)?;
        Ok::<_, io::Error>(kind.to_string())
    };
    let was = read(&path);
    let mut now = was.clone();
    now.reveal = None;
    match op {
        "reopen" => {
            if let Some(Closed { mut tab, index, .. }) = now.closed.pop()
                && !now.exists(&tab.id)
                && allowed(&tab.kind).is_ok()
            {
                if let Some(same) = now.same(&tab.kind, &tab.target) {
                    now.active = same;
                } else {
                    // One preview at a time: a closed one comes back kept if another is open.
                    tab.preview &= !now.tabs.iter().any(|t| t.preview);
                    now.active = tab.id.clone();
                    let index = index.min(now.tabs.len());
                    now.tabs.insert(index, tab);
                }
            }
        }
        "open" => {
            let (tab, kind) = (arg(args, 3)?, kind()?);
            // A kind with no target (a terminal) may be opened `--behind` too.
            let mut target = args.get(5).filter(|t| *t != "--behind").cloned();
            core::check_id(tab)?;
            if kind == "review" && !home {
                target = target.map(|t| relative(data, id, t)).transpose()?;
            }
            check_target(&kind, target.as_deref())?;
            if let Some(same) = now.same(&kind, &target) {
                // In place, keeping its id, so the bar doesn't flicker [D419, D424]; the Agents tab takes
                // the kind of what it now shows.
                if let Some(at) = now.at(&same) {
                    now.tabs[at].kind = kind;
                    now.tabs[at].target = target;
                }
                now.active = same;
            } else {
                if !now.exists(tab) {
                    // A terminal goes last: off the strip, its panel lists them as opened.
                    let index = if kind == TERMINAL {
                        now.tabs.len()
                    } else {
                        now.beside()
                    };
                    let opener = now.active.clone();
                    let id = tab.to_string();
                    now.tabs.insert(
                        index,
                        Tab {
                            id,
                            kind,
                            opener,
                            target,
                            ..Tab::default()
                        },
                    );
                }
                now.active = tab.into();
            }
        }
        // A file already open comes to the front; else it opens beside, or in the preview's place.
        "file" => {
            let (tab, path) = (arg(args, 3)?, arg(args, 4)?);
            core::check_id(tab)?;
            check_target(FILE, Some(path))?;
            let line = match arg(args, 5)? {
                "-" => None,
                line => Some(line.parse().map_err(|_| io::Error::other(USAGE))?),
            };
            let preview = match arg(args, 6)? {
                "preview" => true,
                "keep" => false,
                _ => return Err(io::Error::other(USAGE)),
            };
            let target = Some(path.to_string());
            if let Some(at) = now.same(FILE, &target).and_then(|id| now.at(&id)) {
                let open = &mut now.tabs[at];
                open.preview &= preview;
                open.line = line.or(open.line);
                now.active = open.id.clone();
            } else {
                let file = Tab {
                    id: tab.into(),
                    kind: FILE.into(),
                    opener: now.active.clone(),
                    target,
                    line,
                    preview,
                    ..Tab::default()
                };
                // The preview keeps its id, so the bar doesn't grow a tab and shrink back [D419, D424].
                now.active = match now.tabs.iter().position(|t| t.preview).filter(|_| preview) {
                    Some(at) => {
                        let Tab { id, opener, .. } = now.tabs[at].clone();
                        now.tabs[at] = Tab {
                            id: id.clone(),
                            opener,
                            ..file
                        };
                        id
                    }
                    None => {
                        let index = now.beside();
                        now.tabs.insert(index, file);
                        tab.into()
                    }
                };
            }
            now.reveal = line.map(|_| now.active.clone());
        }
        "keep" => {
            if let Some(at) = now.at(arg(args, 3)?) {
                now.tabs[at].preview = false;
            }
        }
        "scope" => {
            let scope = arg(args, 4)?;
            if !["last", "uncommitted", "staged", "unstaged", "branch"].contains(&scope) {
                return Err(io::Error::other(format!("unknown scope {scope}")));
            }
            if let Some(at) = now
                .at(arg(args, 3)?)
                .filter(|&at| now.tabs[at].kind == "review")
            {
                now.tabs[at].scope = Some(scope.into());
            }
        }
        "replace" => {
            let (tab, kind) = (arg(args, 3)?, kind()?);
            // A New tab becomes what was picked on it, or the page typed in it; a note's, another note.
            let target = args.get(5).cloned();
            check_target(&kind, target.as_deref())?;
            // One already open (a kind there's one of, a PR, a note) comes to the front and the New tab stays; a typed page
            // opens here even if another tab shows it.
            let key = target.clone().filter(|_| kind != "browser");
            if let Some(same) = now.same(&kind, &key) {
                now.active = same;
            } else if let Some(at) = now.at(tab)
                // A note's tab shows another note picked in its list [D913].
                && (now.tabs[at].kind == NEW || (now.tabs[at].kind == "note" && kind == "note"))
            {
                now.tabs[at].kind = kind;
                now.tabs[at].target = target;
                now.active = tab.into();
            }
        }
        // A browser tab follows its page, so it opens there again after a restart.
        "url" => {
            let (tab, url) = (arg(args, 3)?, arg(args, 4)?);
            check_target("browser", Some(url))?;
            if let Some(at) = now.at(tab).filter(|&at| now.tabs[at].kind == "browser") {
                now.tabs[at].target = Some(url.into());
            }
        }
        "profile" => {
            let profile = arg(args, 4)?;
            crate::browser::profiles::check_id(profile)?;
            let at = now
                .at(arg(args, 3)?)
                .filter(|&at| now.tabs[at].kind == "browser")
                .ok_or_else(|| io::Error::other("No such browser tab"))?;
            now.tabs[at].profile = Some(profile.into());
        }
        "drive" => now.drive(arg(args, 3)?, arg(args, 4)?, arg(args, 5)?)?,
        // The user takes a tab back from the agent working it: theirs again [D775].
        "user" => {
            if let Some(at) = now
                .at(arg(args, 3)?)
                .filter(|&at| now.tabs[at].kind == "browser")
            {
                now.tabs[at].driver = None;
            }
        }
        // Its group goes: every tab `driver` works is the user's again, open where it is [D901].
        "ungroup" => {
            let key = Some(arg(args, 3)?);
            for tab in now.tabs.iter_mut().filter(|t| t.driver.as_deref() == key) {
                tab.driver = None;
            }
        }
        "fold" => {
            let folded = match arg(args, 4)? {
                "yes" => true,
                "no" => false,
                _ => return Err(io::Error::other(USAGE)),
            };
            now.fold(arg(args, 3)?, folded);
        }
        "move-group" => {
            let to = arg(args, 4)?.parse().map_err(|_| io::Error::other(USAGE))?;
            now.move_group(arg(args, 3)?, to);
        }
        "select" => {
            let tab = arg(args, 3)?;
            if now.exists(tab) {
                now.active = tab.into();
            }
        }
        // With a driver, only while that agent still works it and the user didn't give it: a
        // review's end closes its reviewer's tabs, never one the user took meanwhile.
        "close" => {
            let driver = args.get(4).map(String::as_str);
            if let Some(at) = now.at(arg(args, 3)?).filter(|&at| {
                driver.is_none_or(|d| {
                    now.tabs[at].driver.as_deref() == Some(d) && !now.tabs[at].given
                })
            }) {
                now.close(at);
            }
        }
        "close-others" => {
            let tab = arg(args, 3)?;
            if now.exists(tab) {
                // Terminals stay: the app shows them in a panel, not among the tabs.
                for at in (0..now.tabs.len()).rev() {
                    if now.tabs[at].id != tab && now.tabs[at].kind != TERMINAL {
                        now.remove(at);
                    }
                }
                now.active = tab.into();
            }
        }
        "close-right" => {
            let tab = arg(args, 3)?;
            if now.exists(tab) {
                let keep = now.at(tab).map_or(0, |at| at + 1);
                now.close_from(keep, tab);
            }
        }
        "move" => {
            let tab = arg(args, 3)?;
            let to: usize = arg(args, 4)?.parse().map_err(|_| io::Error::other(USAGE))?;
            if let Some(at) = now.at(tab) {
                let moved = now.tabs.remove(at);
                now.tabs.insert(to.min(now.tabs.len()), moved);
            }
        }
        _ => return Err(io::Error::other(USAGE)),
    }
    // A terminal shows in its panel, behind or not: what's in front stays as it was.
    now.front_terminal();
    crate::has(args, "--behind").then(|| now.active.clone_from(&was.active));
    now.reveal = now.reveal.take().filter(|tab| *tab == now.active);
    now.regroup(id);
    // Brought to the front again, it's said again: the user may have hidden the panel since, or scrolled off its line.
    if now != was || now.terminal.is_some() || now.reveal.is_some() {
        now.rev = was.rev + 1;
        write(&path, &now)?;
        terminal::closed(data, &was, &now);
    }
    Ok(state(&now))
}
