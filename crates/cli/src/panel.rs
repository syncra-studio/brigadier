//! The side's memory [D1014, D1033], per chat: open or closed, its cards (the summary, plan and
//! files, shown together) and whether the device has it to itself, in the session's folder and gone with it [D35]; Home's drafts (`@home`,
//! `@home:<key>`) beside its width, one for the whole app, in `panel.json`. Every change is safe
//! to send twice and answers a `rev` that only grows, each chat's its own and the width's `wrev`,
//! so the app tells Rust's newer word from an older one [D30, D71].

use crate::{HOME_DRAFT, USAGE, arg};
use brigadier_core::{self as core, projects, worktrees};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Chat {
    rev: u64,
    open: bool,
    /// An older one's one view, `summary` (also when empty), `files` or `device`: read when `cards` is absent.
    view: String,
    /// `summary`, `plan` and `files`, in that order.
    cards: Option<Vec<String>>,
    device: bool,
    /// An agent opened it on the device, and it hasn't closed since: it closes with its last device.
    agent: bool,
}

const CARDS: [&str; 3] = ["summary", "plan", "files"];

impl Chat {
    fn cards(&self) -> Vec<String> {
        match &self.cards {
            Some(cards) => cards.clone(),
            None if self.view == "files" => vec!["files".into()],
            None if self.view == "device" => vec![],
            None => vec!["summary".into()],
        }
    }
}

/// `panel.json`: an older one's app-wide `open` and `view` are dropped, so every chat starts closed.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct App {
    rev: u64,
    width: Option<u32>,
    /// The terminal panel's, one for the whole app too.
    height: Option<u32>,
    homes: BTreeMap<String, Chat>,
}

const FILE: &str = "panel.json";

fn is_home(owner: &str) -> io::Result<bool> {
    match owner.strip_prefix("@home:") {
        Some(key) => core::check_id(key).map(|_| true),
        None if owner == HOME_DRAFT => Ok(true),
        None => core::check_id(owner).map(|_| false),
    }
}

fn read<T: Default + for<'a> Deserialize<'a>>(path: &Path) -> T {
    crate::workers::read_json(path).unwrap_or_default()
}

fn write(path: &Path, value: &impl Serialize) -> io::Result<()> {
    core::write_atomic(path, &serde_json::to_vec(value)?)
}

fn chat_file(data: &Path, id: &str) -> PathBuf {
    core::session_dir(data, id).join(FILE)
}

fn state(chat: &Chat) -> Value {
    let device = chat.device || (chat.cards.is_none() && chat.view == "device");
    json!({"rev": chat.rev, "open": chat.open, "cards": chat.cards(), "device": device})
}

fn on_off(word: &str) -> io::Result<bool> {
    match word {
        "on" => Ok(true),
        "off" => Ok(false),
        _ => Err(io::Error::other(USAGE)),
    }
}

/// Every chat's that has one, and the width: what the app reads on connect, so a chat shows its
/// own from the first frame.
fn all(data: &Path) -> Value {
    let app: App = read(&data.join(FILE));
    let mut owners: Map<String, Value> = (app.homes.iter())
        .map(|(key, chat)| (key.clone(), state(chat)))
        .collect();
    for entry in fs::read_dir(data.join("sessions")).into_iter().flatten() {
        let Ok(entry) = entry else { continue };
        let chat = crate::workers::read_json::<Chat>(&entry.path().join(FILE));
        if let (Some(id), Some(chat)) = (entry.file_name().to_str(), chat) {
            owners.insert(id.into(), state(&chat));
        }
    }
    json!({"ok": true, "wrev": app.rev, "width": app.width, "height": app.height, "owners": owners})
}

/// `panel` (every chat's) | `panel width|height <px>` | `panel <owner> [open on|off] [cards <a,b>|none]
/// [device on|off] [view summary|plan|files|device]`, `owner` a session or a Home draft. A view opens
/// it: the device to itself, a card added to those shown.
pub(super) fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let Some(owner) = args.get(1).map(String::as_str) else {
        return Ok(all(data));
    };
    if owner == "width" || owner == "height" {
        let px: u32 = (arg(args, 2)?.parse().ok())
            .filter(|w| (1..10_000).contains(w))
            .ok_or_else(|| io::Error::other(USAGE))?;
        let _lock = projects::lock(data, "panel.lock")?;
        let mut app: App = read(&data.join(FILE));
        match owner {
            "width" => app.width = Some(px),
            _ => app.height = Some(px),
        }
        app.rev += 1;
        write(&data.join(FILE), &app)?;
        return Ok(json!({"ok": true, "wrev": app.rev, "width": app.width, "height": app.height}));
    }
    let home = is_home(owner)?;
    // A session's holds its lifecycle lock, as its tabs do, so it never lands on one being deleted [D35].
    let _lock: File = if home {
        projects::lock(data, "panel.lock")?
    } else {
        // Looked up first, for a plain "no session", and again once held, as a delete may come between.
        core::load(data, owner)?;
        let lock = worktrees::lock(&core::session_dir(data, owner))?;
        core::load(data, owner)?;
        lock
    };
    let mut app: App = read(&data.join(FILE));
    let mut chat = match home {
        true => app.homes.get(owner).cloned().unwrap_or_default(),
        false => read(&chat_file(data, owner)),
    };
    let (was_device, mut cards) = (
        chat.device || (chat.cards.is_none() && chat.view == "device"),
        chat.cards(),
    );
    chat.device = was_device;
    for pair in args[2..].chunks(2) {
        let word = arg(pair, 1)?;
        match pair[0].as_str() {
            "open" => chat.open = on_off(word)?,
            "device" => chat.device = on_off(word)?,
            "cards" => {
                cards = match word {
                    "none" => vec![],
                    _ => word.split(',').map(String::from).collect(),
                };
                if cards.iter().any(|card| !CARDS.contains(&card.as_str())) {
                    return Err(io::Error::other(USAGE));
                }
            }
            // An agent's: the app says `device on`.
            "view" if word == "device" => {
                chat.agent |= !(chat.open && chat.device);
                (chat.device, chat.open) = (true, true);
            }
            "view" if CARDS.contains(&word) => {
                cards.push(word.into());
                (chat.device, chat.open) = (false, true);
            }
            _ => return Err(io::Error::other(USAGE)),
        }
    }
    chat.agent &= chat.open && chat.device;
    chat.cards = Some(
        CARDS
            .iter()
            .filter(|card| cards.iter().any(|c| c == *card))
            .map(|card| card.to_string())
            .collect(),
    );
    if args.len() > 2 {
        chat.rev += 1;
        if home {
            app.homes.insert(owner.into(), chat.clone());
            write(&data.join(FILE), &app)?;
        } else {
            write(&chat_file(data, owner), &chat)?;
        }
    }
    let mut reply = state(&chat);
    reply["ok"] = true.into();
    reply["owner"] = owner.into();
    Ok(reply)
}

/// Session `owner`'s Devices panel, if an agent opened it, closes, back to the files if they were
/// on, as the app's own close does. Whether it did.
pub(crate) fn close_agents(data: &Path, owner: &str) -> bool {
    let chat: Chat = read(&chat_file(data, owner));
    let files = match chat.cards().iter().any(|c| c == "files") {
        true => "on",
        false => "off",
    };
    let args = ["panel", owner, "device", "off", "open", files].map(String::from);
    chat.agent && run(data, &args).is_ok()
}

/// A session made from Home opens as its draft was. Never stops the start.
pub fn carry(data: &Path, home: &str, to: &str) {
    if !matches!(is_home(home), Ok(true)) || core::check_id(to).is_err() {
        return;
    }
    let app: App = read(&data.join(FILE));
    let Some(chat) = app.homes.get(home).filter(|chat| chat.open) else {
        return;
    };
    let Ok(_lock) = worktrees::lock(&core::session_dir(data, to)) else {
        return;
    };
    let path = chat_file(data, to);
    if !path.exists() {
        let _ = write(
            &path,
            &Chat {
                rev: 1,
                ..chat.clone()
            },
        );
    }
}
