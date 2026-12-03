//! The tabs over a chat or session, one system for both [D360, D361]: which are open, their order
//! and which is in front, kept in the session's folder and gone with it [D35]. Home's live beside
//! its draft. The Chat tab is implied, always first. Every change is safe to send twice, except
//! `reopen`, and answers the whole state with a `rev` that only grows, so the app can tell Rust's
//! newer word from an older one after a lost reply [D30, D71].

mod group;
mod home;
mod list;
pub(crate) mod target;
pub(crate) mod terminal;

use home::is_home;
pub use home::{back, carry};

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
/// its address [D2002]; a mockup, by its worker [D2066]; the Workers and Subagents tabs, on one
/// worker or subagent or on their list [D80].
const KINDS: [&str; 12] = [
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
    "workers",
    "subagents",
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
    json!({"ok": true, "rev": tabs.rev, "active": tabs.active, "tabs": tabs.tabs, "groups": tabs.groups})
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
    if op == "drive" {
        crate::relay::mockup::drove(data, &args[3..]);
    }
    // Take back on a mockup reviewer's page: its record says the user holds it [mockup-rebuild D23].
    if let ("user", Some(tab)) = (op, args.get(3)) {
        crate::relay::mockup::taken(data, id, tab, true);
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
                // In place, keeping its id, so the bar doesn't flicker [D419, D424].
                if let Some(at) = now.at(&same) {
                    now.tabs[at].target = target;
                }
                now.active = same;
            } else {
                if !now.exists(tab) {
                    let index = now.beside();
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
        "close" => {
            if let Some(at) = now.at(arg(args, 3)?) {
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
    now.regroup(id);
    if now != was {
        now.rev = was.rev + 1;
        write(&path, &now)?;
        terminal::closed(data, &was, &now);
    }
    Ok(state(&now))
}

/// The tab of `kind` on `target` in `owner`'s strip goes for good, not kept for ⇧⌘T: what it
/// showed was deleted.
pub(crate) fn gone(data: &Path, owner: &str, kind: &str, target: &str) -> io::Result<()> {
    let _one = lock(data, owner)?;
    let path = file(data, owner);
    let mut now = read(&path);
    let on = |t: &Tab| t.kind == kind && t.target.as_deref() == Some(target);
    let was = now.tabs.len() + now.closed.len();
    now.tabs.retain(|t| !on(t));
    now.closed.retain(|c| !on(&c.tab));
    if now.tabs.len() + now.closed.len() == was {
        return Ok(());
    }
    if !now.exists(&now.active) {
        now.active = CHAT.into();
    }
    now.regroup(owner);
    now.rev += 1;
    write(&path, &now)
}

/// Session `id`'s tabs as the phone lists them: the open ones in the strip's order, then those
/// closed, newest first. The phone writes their words; a New tab shows nothing yet, so it's left out.
pub fn phone(data: &Path, id: &str) -> Value {
    let tabs = read(&file(data, id));
    let shown = |t: &Tab| t.kind != NEW;
    let row = |t: &Tab| json!({"id": t.id, "kind": t.kind, "target": t.target, "driver": t.driver});
    let open: Vec<Value> = tabs.tabs.iter().filter(|t| shown(t)).map(row).collect();
    let closed: Vec<Value> = (tabs.closed.iter().rev())
        .filter(|c| shown(&c.tab) && !tabs.exists(&c.tab.id))
        .map(|c| {
            let mut closed = row(&c.tab);
            closed["at"] = c.at.into();
            closed
        })
        .collect();
    json!({"open": open, "closed": closed})
}

/// Session `session`'s browser tabs on a web page, for the `@` menu: id, address and who works it.
pub(crate) fn browser(data: &Path, session: &str) -> Vec<(String, String, Option<String>)> {
    (read(&file(data, session)).tabs.into_iter())
        .filter(|t| t.kind == "browser")
        .filter_map(|t| Some((t.id, t.target.filter(|u| u.starts_with("http"))?, t.driver)))
        .collect()
}

/// A browser tab's saved pin; the registry decides whether it is still live.
pub(crate) fn profile(data: &Path, session: &str, tab: &str) -> Option<String> {
    read(&file(data, session))
        .tabs
        .into_iter()
        .find(|t| t.id == tab && t.kind == "browser")?
        .profile
}

/// Whether any session's strip has mockup worker `wid`'s tab open: its lead's, or one that reused it;
/// or a paired phone's Mockup sheet is.
pub(crate) fn mockup_open(data: &Path, wid: &str) -> bool {
    if crate::relay::mockup::phone_holds(data, wid) {
        return true;
    }
    let all = std::fs::read_dir(data.join("sessions"));
    (all.into_iter().flatten().flatten()).any(|s| {
        let path = s.path().join("tabs.json");
        // Most sessions never showed it: only one naming it is read whole.
        std::fs::read_to_string(&path).is_ok_and(|t| t.contains(wid))
            && (read(&path).tabs.iter())
                .any(|t| t.kind == "mockup" && t.target.as_deref() == Some(wid))
    })
}
