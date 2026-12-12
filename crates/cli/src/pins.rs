//! `pins [add <json> | remove <id> | order <id>...]`: the sidebar's pinned places, kept in
//! `pins.json` in the data folder across every project. Every change answers the whole list with a
//! `rev` that only grows so the app reconciles by id.

use crate::arg;
use brigadier_core::{self as core, projects};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::Path;

const PAGES: [&str; 5] = ["home", "pulls", "notes", "extensions", "usage"];
const URL_MAX: usize = 8192;
const ICON_MAX: usize = 16 * 1024;
const ICON_PREFIX: &str = "data:image/png;base64,iVBORw0KGgo";
const LABEL_MAX: usize = 120;
const EMOJI_MAX: usize = 32;
const MAX_PINS: usize = 64;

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
}

impl Pin {
    fn id(&self) -> &str {
        match self {
            Pin::Page { id, .. } | Pin::Web { id, .. } | Pin::Note { id, .. } => id,
        }
    }

    fn same_place(&self, other: &Pin) -> bool {
        match (self, other) {
            (Pin::Page { page: a, .. }, Pin::Page { page: b, .. }) => a == b,
            (Pin::Web { url: a, .. }, Pin::Web { url: b, .. }) => a == b,
            (
                Pin::Note {
                    project: pa,
                    note: na,
                    ..
                },
                Pin::Note {
                    project: pb,
                    note: nb,
                    ..
                },
            ) => pa == pb && na == nb,
            _ => false,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Saved {
    #[serde(default)]
    rev: u64,
    #[serde(default)]
    pins: Vec<Pin>,
}

fn defaults() -> Saved {
    Saved {
        rev: 0,
        pins: vec![
            Pin::Page {
                id: "page:home".into(),
                page: "home".into(),
            },
            Pin::Page {
                id: "page:pulls".into(),
                page: "pulls".into(),
            },
        ],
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
    }
}

fn read(data: &Path) -> io::Result<Saved> {
    let path = data.join("pins.json");
    match fs::read(&path) {
        Ok(bytes) => {
            let mut saved: Saved = serde_json::from_slice(&bytes).unwrap_or_else(|_| defaults());
            saved.pins = saved
                .pins
                .into_iter()
                .filter_map(|p| validate(p).ok())
                .collect();
            Ok(saved)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(defaults()),
        Err(e) => Err(e),
    }
}

fn save(data: &Path, saved: &Saved) -> io::Result<()> {
    fs::create_dir_all(data)?;
    core::write_atomic(&data.join("pins.json"), &serde_json::to_vec_pretty(saved)?)
}

fn reply(saved: &Saved) -> Value {
    json!({"ok": true, "rev": saved.rev, "pins": saved.pins})
}

pub(crate) fn drop_note(data: &Path, note: &str) -> io::Result<()> {
    let _lock = projects::lock(data, "pins.lock")?;
    let mut saved = read(data)?;
    let before = saved.pins.len();
    saved
        .pins
        .retain(|each| !matches!(each, Pin::Note { note: id, .. } if id == note));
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
                    (
                        Pin::Note { label, emoji, .. },
                        Pin::Note {
                            label: next_label,
                            emoji: next_emoji,
                            ..
                        },
                    ) => {
                        *label = next_label;
                        *emoji = next_emoji;
                    }
                    _ => {}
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
            return Err(io::Error::other(format!(
                "unknown pins command {other:?}"
            )));
        }
    }
    saved.rev += 1;
    save(data, &saved)?;
    Ok(reply(&saved))
}
