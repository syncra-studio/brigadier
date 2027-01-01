//! What a pin may hold: each kind's id, place, label and picture, checked and cleaned before it's kept.

use super::Pin;
use brigadier_core as core;
use std::io;

const PAGES: [&str; 3] = ["notes", "extensions", "scheduled"];
const URL_MAX: usize = 8192;
const ICON_MAX: usize = 16 * 1024;
const ICON_PREFIX: &str = "data:image/png;base64,iVBORw0KGgo";
const LABEL_MAX: usize = 120;
const EMOJI_MAX: usize = 32;
const PLACE_MAX: usize = 512;
// The session tab kinds a pin opens again; a browser tab and a note have pins of their own.
const TAB_KINDS: [&str; 12] = [
    "terminal",
    "file",
    "review",
    "attachment",
    "background",
    "actions",
    "mockups",
    "workers",
    "subagents",
    "files",
    "device",
    "schedule",
];

pub fn check_pin_id(id: &str) -> io::Result<()> {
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

pub(super) fn validate(pin: Pin) -> io::Result<Pin> {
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
                        if tab_kind == "mockups" && target.parse::<u32>().is_err() {
                            return Err(io::Error::other(format!(
                                "invalid mockups tab target {target:?}"
                            )));
                        }
                    }
                    "Tab"
                }
                Pin::Folder { folder, .. } => core::spaces::check_id(folder).map(|()| "Folder")?,
                Pin::Settings { route, .. } => {
                    check_place("Settings page", route).map(|()| "Settings")?
                }
                Pin::Device { device, .. } => check_place("device", device).map(|()| "Device")?,
                Pin::Page { .. } | Pin::Web { .. } | Pin::Note { .. } => unreachable!(),
            };
            if let Some(label) = pin.label_mut() {
                *label = label_or(label, fallback);
            }
            Ok(pin)
        }
    }
}
