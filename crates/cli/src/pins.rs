//! `pins [add <json> | remove <id> | order <id>...]`: the sidebar's pinned places (app pages, web
//! pages, notes, sessions, tabs, live folders, Settings and Extensions pages, devices and PRs), kept in
//! `pins.json` in the data folder across every project. Every change answers the whole list with a
//! `rev` that only grows so the app reconciles by id.

use crate::arg;
use brigadier_core::{self as core, projects};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::Path;

const PAGES: [&str; 4] = ["pulls", "notes", "extensions", "scheduled"];
const URL_MAX: usize = 8192;
const ICON_MAX: usize = 16 * 1024;
const ICON_PREFIX: &str = "data:image/png;base64,iVBORw0KGgo";
const LABEL_MAX: usize = 120;
const EMOJI_MAX: usize = 32;
const MAX_PINS: usize = 64;
const PLACE_MAX: usize = 512;
// The session tab kinds a pin opens again; a browser tab and a note have pins of their own.
const TAB_KINDS: [&str; 11] = [
    "terminal",
    "file",
    "pr",
    "review",
    "attachment",
    "background",
    "actions",
    "mockup",
    "mockups",
    "workers",
    "subagents",
];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Pin {
    Page {
        id: String,
        page: String,
    },
    Web {
        id: String,
        url: String,
        label: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        icon: Option<String>,
    },
    Note {
        id: String,
        project: String,
        note: String,
        label: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        emoji: Option<String>,
    },
    Session {
        id: String,
        session: String,
        label: String,
    },
    /// A tab of a session (`owner`), or of Home's draft in `project` (`owner` empty), by its kind
    /// and target; `tab` fronts that very tab while it's open, as a terminal has no target.
    Tab {
        id: String,
        owner: String,
        project: String,
        tab: String,
        #[serde(rename = "tabKind")]
        tab_kind: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target: Option<String>,
        label: String,
    },
    /// A live folder of a space; a plain one is never a favorite.
    Folder {
        id: String,
        folder: String,
        label: String,
    },
    /// A Settings route, `plugins/<detail>` for an extension's page in the Extensions sheet.
    Settings {
        id: String,
        route: String,
        label: String,
    },
    Device {
        id: String,
        device: String,
        label: String,
    },
    Pr {
        id: String,
        #[serde(rename = "ref")]
        pr: String,
        label: String,
    },
}

impl Pin {
    fn id(&self) -> &str {
        match self {
            Pin::Page { id, .. }
            | Pin::Web { id, .. }
            | Pin::Note { id, .. }
            | Pin::Session { id, .. }
            | Pin::Tab { id, .. }
            | Pin::Folder { id, .. }
            | Pin::Settings { id, .. }
            | Pin::Device { id, .. }
            | Pin::Pr { id, .. } => id,
        }
    }

    fn label_mut(&mut self) -> Option<&mut String> {
        match self {
            Pin::Page { .. } => None,
            Pin::Web { label, .. }
            | Pin::Note { label, .. }
            | Pin::Session { label, .. }
            | Pin::Tab { label, .. }
            | Pin::Folder { label, .. }
            | Pin::Settings { label, .. }
            | Pin::Device { label, .. }
            | Pin::Pr { label, .. } => Some(label),
        }
    }

    /// What a pin points to beside its kind: two of one kind with the same are one place.
    fn place(&self) -> String {
        match self {
            Pin::Page { page, .. } => page.clone(),
            Pin::Web { url, .. } => url.clone(),
            Pin::Note { project, note, .. } => format!("{project}/{note}"),
            Pin::Session { session, .. } => session.clone(),
            Pin::Tab {
                owner,
                project,
                tab,
                tab_kind,
                target,
                ..
            } => format!(
                "{owner}/{project}/{tab_kind}/{}",
                target.as_deref().unwrap_or(tab)
            ),
            Pin::Folder { folder, .. } => folder.clone(),
            Pin::Settings { route, .. } => route.clone(),
            Pin::Device { device, .. } => device.clone(),
            Pin::Pr { pr, .. } => pr.to_lowercase(),
        }
    }

    fn same_place(&self, other: &Pin) -> bool {
        std::mem::discriminant(self) == std::mem::discriminant(other)
            && self.place() == other.place()
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Saved {
    #[serde(default)]
    rev: u64,
    #[serde(default)]
    pins: Vec<Pin>,
}

/// As kept: each pin read on its own, so one of a kind no longer made (a project's) goes alone.
#[derive(Deserialize)]
struct Kept {
    #[serde(default)]
    rev: u64,
    #[serde(default)]
    pins: Vec<Value>,
}

fn defaults() -> Saved {
    Saved {
        rev: 0,
        pins: ["notes", "pulls", "scheduled", "extensions"]
            .map(|page| Pin::Page {
                id: format!("page:{page}"),
                page: page.into(),
            })
            .into(),
    }
}

fn check_pin_id(id: &str) -> io::Result<()> {
    let ok = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':');
    if id.is_empty() || id.len() > 128 || id.starts_with('-') || !id.chars().all(ok) {
        return Err(io::Error::other(format!("invalid pin id {id:?}")));
    }
    Ok(())
}

fn clean_text(raw: &str, max: usize) -> String {
    raw.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max)
        .collect()
}

fn clean_icon(icon: Option<String>) -> Option<String> {
    icon.filter(|s| s.len() <= ICON_MAX && s.starts_with(ICON_PREFIX))
}

fn clean_emoji(emoji: Option<String>) -> Option<String> {
    emoji.and_then(|raw| {
        let trimmed = raw.trim();
        (!trimmed.is_empty()
            && trimmed.len() <= EMOJI_MAX
            && !trimmed.chars().any(char::is_control))
        .then(|| trimmed.to_string())
    })
}

/// A place's own words: plain, short, and in one line.
fn check_place(what: &str, raw: &str) -> io::Result<()> {
    if raw.is_empty() || raw.len() > PLACE_MAX || raw.chars().any(char::is_control) {
        return Err(io::Error::other(format!("invalid {what} {raw:?}")));
    }
    Ok(())
}

fn label_or(label: &str, fallback: &str) -> String {
    let label = clean_text(label, LABEL_MAX);
    if label.is_empty() {
        fallback.into()
    } else {
        label
    }
}

fn web_fallback_label(url: &str) -> String {
    let rest = url
        .split_once("://")
        .map_or(url, |(_, r)| r)
        .split(['/', '?', '#'])
        .next()
        .unwrap_or(url);
    rest.strip_prefix("www.").unwrap_or(rest).to_string()
}

fn validate(pin: Pin) -> io::Result<Pin> {
    check_pin_id(pin.id())?;
    match pin {
        Pin::Page { id, page } => {
            if !PAGES.contains(&page.as_str()) {
                return Err(io::Error::other(format!("unknown page {page:?}")));
            }
            Ok(Pin::Page { id, page })
        }
        Pin::Web {
            id,
            url,
            label,
            icon,
        } => {
            let valid_url = url.len() <= URL_MAX
                && !url.chars().any(char::is_control)
                && ["http://", "https://"].iter().any(|scheme| {
                    url.get(..scheme.len())
                        .is_some_and(|start| start.eq_ignore_ascii_case(scheme))
                });
            if !valid_url {
                return Err(io::Error::other(format!("not a web page address: {url:?}")));
            }
            let label = clean_text(&label, LABEL_MAX);
            let label = if label.is_empty() {
                web_fallback_label(&url)
            } else {
                label
            };
            Ok(Pin::Web {
                id,
                url,
                label,
                icon: clean_icon(icon),
            })
        }
        Pin::Note {
            id,
            project,
            note,
            label,
            emoji,
        } => {
            if !project.is_empty() {
                core::check_id(&project)?;
            }
            core::check_id(&note)?;
            let label = clean_text(&label, LABEL_MAX);
            let label = if label.is_empty() {
                "Untitled note".into()
            } else {
                label
            };
            Ok(Pin::Note {
                id,
                project,
                note,
                label,
                emoji: clean_emoji(emoji),
            })
        }
        mut pin => {
            let fallback = match &pin {
                Pin::Session { session, .. } => core::check_id(session).map(|()| "Chat")?,
                Pin::Tab {
                    owner,
                    project,
                    tab,
                    tab_kind,
                    target,
                    ..
                } => {
                    for each in [owner, project].into_iter().filter(|each| !each.is_empty()) {
                        core::check_id(each)?;
                    }
                    check_pin_id(tab)?;
                    if !TAB_KINDS.contains(&tab_kind.as_str()) {
                        return Err(io::Error::other(format!("unknown tab kind {tab_kind:?}")));
                    }
                    if let Some(target) = target {
                        check_place("tab target", target)?;
                    }
                    "Tab"
                }
                Pin::Folder { folder, .. } => core::spaces::check_id(folder).map(|()| "Folder")?,
                Pin::Settings { route, .. } => {
                    check_place("Settings page", route).map(|()| "Settings")?
                }
                Pin::Device { device, .. } => check_place("device", device).map(|()| "Device")?,
                Pin::Pr { pr, .. } => check_place("pull request", pr).map(|()| "Pull request")?,
                Pin::Page { .. } | Pin::Web { .. } | Pin::Note { .. } => unreachable!(),
            };
            if let Some(label) = pin.label_mut() {
                *label = label_or(label, fallback);
            }
            Ok(pin)
        }
    }
}

fn read(data: &Path) -> io::Result<Saved> {
    let path = data.join("pins.json");
    match fs::read(&path) {
        Ok(bytes) => {
            let Ok(kept) = serde_json::from_slice::<Kept>(&bytes) else {
                return Ok(defaults());
            };
            let live = live_folders(data);
            let pins = kept
                .pins
                .into_iter()
                .filter_map(|p| validate(serde_json::from_value(p).ok()?).ok())
                .filter(|p| !matches!(p, Pin::Folder { folder, .. } if !live.contains(folder)))
                .collect();
            Ok(Saved {
                rev: kept.rev,
                pins,
            })
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(defaults()),
        Err(e) => Err(e),
    }
}

/// The live folders' ids: only those are favorites, a plain folder staying in its list.
fn live_folders(data: &Path) -> Vec<String> {
    core::spaces::read(data).map_or_else(
        |_| Vec::new(),
        |saved| {
            (saved.folders.into_iter())
                .filter(|f| f.live.is_some())
                .map(|f| f.id)
                .collect()
        },
    )
}

fn save(data: &Path, saved: &Saved) -> io::Result<()> {
    fs::create_dir_all(data)?;
    core::write_atomic(&data.join("pins.json"), &serde_json::to_vec_pretty(saved)?)
}

fn reply(saved: &Saved) -> Value {
    json!({"ok": true, "rev": saved.rev, "pins": saved.pins})
}

pub(crate) fn drop_note(data: &Path, note: &str) -> io::Result<()> {
    drop_where(
        data,
        |each| matches!(each, Pin::Note { note: id, .. } if id == note),
    )
}

/// A deleted session's pins go with it: its own and its tabs'.
pub(crate) fn drop_session(data: &Path, session: &str) -> io::Result<()> {
    drop_where(data, |each| match each {
        Pin::Session { session: id, .. } | Pin::Tab { owner: id, .. } => id == session,
        _ => false,
    })
}

/// A removed project's pins go with it: its notes' and its Home tabs'.
pub(crate) fn drop_project(data: &Path, project: &str) -> io::Result<()> {
    drop_where(data, |each| match each {
        Pin::Note { project: id, .. } => id == project,
        Pin::Tab {
            owner, project: id, ..
        } => owner.is_empty() && id == project,
        _ => false,
    })
}

pub(crate) fn drop_device(data: &Path, device: &str) -> io::Result<()> {
    drop_where(
        data,
        |each| matches!(each, Pin::Device { device: id, .. } if id == device),
    )
}

pub(crate) fn drop_where(data: &Path, gone: impl Fn(&Pin) -> bool) -> io::Result<()> {
    let _lock = projects::lock(data, "pins.lock")?;
    let mut saved = read(data)?;
    let before = saved.pins.len();
    saved.pins.retain(|each| !gone(each));
    if saved.pins.len() != before {
        saved.rev += 1;
        save(data, &saved)?;
    }
    Ok(())
}

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    if args.len() == 1 {
        return Ok(reply(&read(data)?));
    }
    let _lock = projects::lock(data, "pins.lock")?;
    let mut saved = read(data)?;
    match args[1].as_str() {
        "add" => {
            let raw: Pin = serde_json::from_str(arg(args, 2)?)
                .map_err(|e| io::Error::other(format!("bad pin: {e}")))?;
            let pin = validate(raw)?;
            if let Pin::Folder { folder, .. } = &pin
                && !live_folders(data).contains(folder)
            {
                return Err(io::Error::other("Only a live folder can be a favorite."));
            }
            if let Some(existing) = saved
                .pins
                .iter_mut()
                .find(|each| each.id() == pin.id() || each.same_place(&pin))
            {
                match (existing, pin) {
                    (
                        Pin::Web { label, icon, .. },
                        Pin::Web {
                            label: next_label,
                            icon: next_icon,
                            ..
                        },
                    ) => {
                        *label = next_label;
                        if next_icon.is_some() {
                            *icon = next_icon;
                        }
                    }
                    // All of it, its project too as a moved note's, but the id it's known by.
                    (existing @ Pin::Note { .. }, pin @ Pin::Note { .. }) => {
                        let was = std::mem::replace(existing, pin);
                        if let (Pin::Note { id, .. }, Pin::Note { id: kept, .. }) = (existing, was)
                        {
                            *id = kept;
                        }
                    }
                    (existing, mut pin) => {
                        if let (Some(label), Some(next)) = (existing.label_mut(), pin.label_mut()) {
                            *label = std::mem::take(next);
                        }
                    }
                }
            } else {
                if saved.pins.len() >= MAX_PINS {
                    return Err(io::Error::other(format!(
                        "You can pin at most {MAX_PINS} places."
                    )));
                }
                saved.pins.push(pin);
            }
        }
        "remove" => {
            let id = arg(args, 2)?;
            check_pin_id(id)?;
            saved.pins.retain(|each| each.id() != id);
        }
        "order" => {
            let ids = &args[2..];
            let at = |id: &str| ids.iter().position(|each| each == id);
            saved
                .pins
                .sort_by_key(|each| at(each.id()).unwrap_or(ids.len()));
        }
        other => {
            return Err(io::Error::other(format!("unknown pins command {other:?}")));
        }
    }
    saved.rev += 1;
    save(data, &saved)?;
    Ok(reply(&saved))
}
