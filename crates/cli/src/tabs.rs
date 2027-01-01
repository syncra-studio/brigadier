//! The tabs over a chat or session, one system for both [D360, D361]: which are open, their order
//! and which is in front, kept in the session's folder and gone with it [D35]. Home's live beside
//! its draft. The Chat tab is implied, always first. Every change is safe to send twice, except
//! `reopen`, and answers the whole state with a `rev` that only grows, so the app can tell Rust's
//! newer word from an older one after a lost reply [D30, D71].

mod device;
mod group;
mod home;
mod list;
mod pulls;
mod read;
pub(crate) mod target;
pub(crate) mod terminal;

pub(crate) use device::{close_agents, open_agents};
use home::is_home;
pub(crate) use home::is_page;
pub use home::{back, carry};
pub use read::phone;
use read::read;
pub(crate) use read::{browser, profile};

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
/// The old app's New tab chooser, and a terminal, its shell on its own host (`terminal`) [D315]; the Review diff [D1014, D1032]; an attachment, `<id>/<its name>`, as the old app opened a
/// pasted text or a text file in a tab, and now every file that isn't an image [D2098, D2104]; the
/// card's Background history [D200]; a note, by its id [D244]; the session repository's Actions [D264]; a web page, by
/// its address [D2002]; the session's Mockups board; the one Agents tab, `workers` on a worker or
/// none, `subagents` on a subagent [D80]; the checkout's files; the chat's simulators; a schedule, by its id, or a new one; a schedule's run, by its chat's id.
const KINDS: [&str; 15] = [
    "new",
    "terminal",
    "review",
    "attachment",
    "background",
    "note",
    "actions",
    "browser",
    "mockups",
    "workers",
    "subagents",
    "files",
    "device",
    "schedule",
    "run",
];
const TERMINAL: &str = "terminal";
const NEW: &str = "new";
/// A checkout file, opened by `file` only, as it needs a line and a preview too [D1002, D1032].
const FILE: &str = "file";
/// The most of a page's title a tab keeps.
const TITLE_MAX: usize = 200;

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
struct Tab {
    id: String,
    kind: String,
    /// The tab it was opened from: where a close goes back to.
    opener: String,
    /// What it shows, as its kind names it: a file tab's path, a browser tab's address.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    target: Option<String>,
    /// A browser tab's page's title, for the `@` menu.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    /// A file tab's line last asked for, and whether it's the preview the next file opened takes
    /// the place of, as in the old app [D1002].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    line: Option<u32>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    preview: bool,
    /// A Review tab's scope last picked, so it comes back after a restart [D1187].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    scope: Option<String>,
    /// A browser tab's profile, or the one a New tab's page will open in; none is the default one [D516].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    profile: Option<String>,
    /// The session of the agent working a browser tab, its own or a worker's; none for the user's own [D516].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    driver: Option<String>,
    /// An agent works it as the user gave it: leaving or closing its page asks (agent.ts) [C41].
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    given: bool,
    /// An agent opened this Simulators tab: it closes with its last device.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    agent: bool,
    /// When a terminal was opened, in ms: the newest is the one a "go to terminal" means.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    made: Option<u64>,
    /// A legacy `pr` tab's original target, kept across migration so the phone opens its native PR sheet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pr: Option<String>,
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
    /// The file tab the last change asked to show its line: the app scrolls there, again too.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reveal: Option<String>,
    /// Valid legacy `pr` tabs whose host or checkout was unavailable on read; kept on disk for retry.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    deferred_prs: Vec<pulls::DeferredPr>,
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
        // A deleted chat has no folder to lock: said as every other command says it.
        worktrees::lock(&core::session_dir(data, id))
            .map_err(|e| core::load(data, id).err().unwrap_or(e))
    }
}

fn write(path: &Path, tabs: &Tabs) -> io::Result<()> {
    core::write_atomic(path, &serde_json::to_vec(tabs)?)
}

fn state(tabs: &Tabs) -> Value {
    // When the tab `reopen` brings back closed: a page and the chat shown in it have one ⇧⌘T.
    let closed = (tabs.closed.iter().rev())
        .find(|c| !tabs.exists(&c.tab.id))
        .map(|c| c.at);
    json!({"ok": true, "rev": tabs.rev, "active": tabs.active, "tabs": tabs.tabs, "groups": tabs.groups, "reveal": tabs.reveal, "closed": closed})
}

/// `tabs <id> [open <tab> <kind> [<target>] | replace <tab> <kind> [<target>] | url <tab> <url> [<title>] | drive <tab> <url> <driver> | user <tab> | ungroup <driver> | fold <driver> <yes|no> | move-group <driver> <to> | file <tab> <path> <line|-> <keep|preview> |
/// keep <tab> | scope <tab> <scope> | select <tab> | close <tab> | close-others <tab> | close-right <tab> | move <tab> <to> |
/// reopen | take <@home…> <tab>…] [--behind [--agent]]`, for a session or Home; `--behind` keeps the tab in front, as a worker's `show` [D519]; `--agent` marks one an agent opened.
pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    if matches!(args[0].as_str(), "terminal" | "shell") {
        return terminal::run(data, args);
    }
    let id = arg(args, 1)?;
    let path = file(data, id);
    let Some(op) = args.get(2).map(String::as_str) else {
        // Groups as a change would leave them: a strip saved before groups had drivers, no colours.
        let mut tabs = read::read_persisting(data, id);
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
        None => crate::relay::mockup::tab(data, kind),
    };
    let kind = || {
        let kind = arg(args, 4)?;
        if !KINDS.contains(&kind) {
            return Err(io::Error::other(format!("unknown tab kind {kind}")));
        }
        allowed(kind)?;
        Ok::<_, io::Error>(kind.to_string())
    };
    let (was, migrated) = read::read_migrated(data, id);
    let mut now = was.clone();
    now.reveal = None;
    match op {
        "reopen" => {
            // Those Forward opened again by their own id are open already.
            let mut closed = std::mem::take(&mut now.closed);
            closed.retain(|c| !now.exists(&c.tab.id));
            now.closed = closed;
            if let Some(Closed { mut tab, index, .. }) = now.closed.pop()
                && allowed(&tab.kind).is_ok()
            {
                if let Some(same) = now.same(&tab.kind, &tab.target) {
                    now.active = same;
                } else {
                    // One preview at a time: a closed one comes back kept if another is open.
                    tab.preview &= !now.tabs.iter().any(|t| t.preview);
                    tab.made = (tab.kind == TERMINAL).then(brigadier_frames::log::now_ms);
                    tab.agent = false;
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
                    let index = now.beside(crate::has(args, "--behind"));
                    let made = (kind == TERMINAL).then(brigadier_frames::log::now_ms);
                    let opener = now.active.clone();
                    let id = tab.to_string();
                    now.tabs.insert(
                        index,
                        Tab {
                            id,
                            kind,
                            opener,
                            target,
                            made,
                            agent: crate::has(args, "--agent"),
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
                        let index = now.beside(false);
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
            let tab = arg(args, 3)?;
            let kind = match arg(args, 4)? {
                FILE => FILE.into(),
                _ => kind()?,
            };
            // A New tab becomes what was picked on it, or typed in it; a note's, another note [D913]; a new schedule's, its own; a run's, another of its runs.
            // Back returns a page to its New tab, on its profile still, and a file tab to the file before.
            let target = args.get(5).cloned();
            check_target(&kind, target.as_deref())?;
            // One already open comes to the front and the New tab stays; a typed page opens here all the same.
            let key = target.clone().filter(|_| kind != "browser");
            if let Some(same) = now.same(&kind, &key) {
                now.active = same;
            } else if let Some(at) = now.at(tab)
                && (now.tabs[at].kind == NEW
                    || (now.tabs[at].kind == "browser" && kind == NEW)
                    || (now.tabs[at].kind == kind
                        && matches!(kind.as_str(), "note" | "schedule" | "run" | FILE)))
            {
                now.tabs[at].made = (kind == TERMINAL).then(brigadier_frames::log::now_ms);
                now.tabs[at].kind = kind;
                now.tabs[at].target = target;
                now.tabs[at].title = None;
                now.tabs[at].line = None;
                now.active = tab.into();
            }
        }
        // A browser tab follows its page, so it opens there again after a restart.
        "url" => {
            let (tab, url) = (arg(args, 3)?, arg(args, 4)?);
            check_target("browser", Some(url))?;
            if let Some(at) = now.at(tab).filter(|&at| now.tabs[at].kind == "browser") {
                now.tabs[at].set_url(url);
                if let Some(title) = args.get(5).map(|t| t.trim()).filter(|t| !t.is_empty()) {
                    now.tabs[at].title = Some(title.chars().take(TITLE_MAX).collect());
                }
            }
        }
        "profile" => {
            let profile = arg(args, 4)?;
            crate::browser::profiles::check_id(profile)?;
            let at = now
                .at(arg(args, 3)?)
                .filter(|&at| matches!(now.tabs[at].kind.as_str(), "browser" | NEW))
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
                for at in (0..now.tabs.len()).rev() {
                    if now.tabs[at].id != tab {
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
    crate::has(args, "--behind").then(|| now.active.clone_from(&was.active));
    now.reveal = now.reveal.take().filter(|tab| *tab == now.active);
    now.regroup(id);
    // Brought to the front again, it's said again: the user may have scrolled off its line.
    if now != was || migrated || now.reveal.is_some() {
        now.rev = was.rev + 1;
        write(&path, &now)?;
        terminal::closed(data, &was, &now);
        if was.tabs.iter().any(|t| !now.exists(&t.id)) {
            let _ = core::spaces::tabs_closed(data, id);
        }
    }
    Ok(state(&now))
}
