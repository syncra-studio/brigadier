//! `pins [add <json> | remove <id> | order <id>...]`: the sidebar's pinned places (app pages, web
//! pages, notes, sessions, tabs, live folders, Settings and Extensions pages and devices), kept in
//! `pins.json` in the data folder across every project. Every change answers the whole list with a
//! `rev` that only grows so the app reconciles by id.

use crate::arg;
use brigadier_core::{self as core, projects};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::Path;

mod valid;
pub use valid::check_pin_id;
use valid::validate;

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
            | Pin::Device { id, .. } => id,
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
            | Pin::Device { label, .. } => Some(label),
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
        pins: ["notes", "scheduled", "extensions"]
            .map(|page| Pin::Page {
                id: format!("page:{page}"),
                page: page.into(),
            })
            .into(),
    }
}

struct Loaded {
    saved: Saved,
    /// Valid legacy PR pins whose host or checkout could not be resolved on this read; kept on disk
    /// for retry without being emitted to the UI until they resolve into `Pin::Web`.
    pending: Vec<Value>,
}

enum PinMigration {
    Keep(Value),
    Pending(Value),
    Drop,
}

fn read(data: &Path) -> io::Result<Loaded> {
    let path = data.join("pins.json");
    match fs::read(&path) {
        Ok(bytes) => {
            let Ok(kept) = serde_json::from_slice::<Kept>(&bytes) else {
                return Ok(Loaded {
                    saved: defaults(),
                    pending: Vec::new(),
                });
            };
            let live = live_folders(data);
            let mut pins: Vec<Pin> = Vec::new();
            let mut pending = Vec::new();
            for raw in kept.pins {
                match pull_to_page(data, raw) {
                    PinMigration::Keep(val) => {
                        let Some(pin) = serde_json::from_value(val)
                            .ok()
                            .and_then(|p| validate(p).ok())
                        else {
                            continue;
                        };
                        if matches!(&pin, Pin::Folder { folder, .. } if !live.contains(folder)) {
                            continue;
                        }
                        if !pins
                            .iter()
                            .any(|each| each.id() == pin.id() || each.same_place(&pin))
                        {
                            pins.push(pin);
                        }
                    }
                    PinMigration::Pending(val) => pending.push(val),
                    PinMigration::Drop => {}
                }
            }
            Ok(Loaded {
                saved: Saved {
                    rev: kept.rev,
                    pins,
                },
                pending,
            })
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Loaded {
            saved: defaults(),
            pending: Vec::new(),
        }),
        Err(e) => Err(e),
    }
}

/// A pin saved on a pull request, when Brigadier had its own view of one: its host's page now,
/// kept pending on disk when its host or checkout is unavailable, or dropped if invalid.
fn pull_to_page(data: &Path, pin: Value) -> PinMigration {
    let said = |key: &str| pin[key].as_str().filter(|s| !s.is_empty());
    let (id, target) = match (said("kind"), said("tabKind")) {
        (Some("pr"), _) => {
            if said("id").is_none_or(|id| check_pin_id(id).is_err()) {
                return PinMigration::Drop;
            }
            (None, said("ref"))
        }
        (Some("tab"), Some("pr")) => {
            let bad_id = said("id").is_none_or(|id| check_pin_id(id).is_err());
            let bad_owner = said("owner").is_some_and(|o| core::check_id(o).is_err());
            let bad_project = said("project").is_some_and(|p| core::check_id(p).is_err());
            if bad_id || bad_owner || bad_project {
                return PinMigration::Drop;
            }
            (said("owner").or(said("project")), said("target"))
        }
        _ => return PinMigration::Keep(pin),
    };
    let Some(target) = target.filter(|t| crate::host::link::valid_target(t)) else {
        return PinMigration::Drop;
    };
    let Some(url) = crate::host::link::link(data, id.unwrap_or(core::host::REVIEW), target) else {
        return PinMigration::Pending(pin);
    };
    PinMigration::Keep(json!({
        "kind": "web",
        "id": pin["id"],
        "url": url,
        "label": pin["label"].as_str().unwrap_or_default()
    }))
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

fn save(data: &Path, loaded: &Loaded) -> io::Result<()> {
    fs::create_dir_all(data)?;
    let mut pins: Vec<Value> = loaded
        .saved
        .pins
        .iter()
        .map(serde_json::to_value)
        .collect::<Result<_, _>>()?;
    pins.extend(loaded.pending.iter().cloned());
    let bytes = serde_json::to_vec_pretty(&json!({"rev": loaded.saved.rev, "pins": pins}))?;
    core::write_atomic(&data.join("pins.json"), &bytes)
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

/// Whether a session or one of its tabs is pinned; pins that can't be read say yes.
pub(crate) fn has_session(data: &Path, session: &str) -> bool {
    read(data).map_or(true, |loaded| {
        (loaded.saved.pins.iter()).any(|each| match each {
            Pin::Session { session: id, .. } | Pin::Tab { owner: id, .. } => id == session,
            _ => false,
        })
    })
}

/// A deleted session's pins go with it: its own and its tabs'.
pub(crate) fn drop_session(data: &Path, session: &str) -> io::Result<()> {
    drop_matching(
        data,
        |each| match each {
            Pin::Session { session: id, .. } | Pin::Tab { owner: id, .. } => id == session,
            _ => false,
        },
        |raw| raw["kind"] == "tab" && raw["owner"].as_str() == Some(session),
    )
}

/// A removed project's pins go with it: its notes' and its Home tabs'.
pub(crate) fn drop_project(data: &Path, project: &str) -> io::Result<()> {
    drop_matching(
        data,
        |each| match each {
            Pin::Note { project: id, .. } => id == project,
            Pin::Tab {
                owner, project: id, ..
            } => owner.is_empty() && id == project,
            _ => false,
        },
        |raw| {
            raw["kind"] == "tab"
                && raw["owner"].as_str().unwrap_or("").is_empty()
                && raw["project"].as_str() == Some(project)
        },
    )
}

pub(crate) fn drop_device(data: &Path, device: &str) -> io::Result<()> {
    drop_where(
        data,
        |each| matches!(each, Pin::Device { device: id, .. } if id == device),
    )
}

pub(crate) fn drop_where(data: &Path, gone: impl Fn(&Pin) -> bool) -> io::Result<()> {
    drop_matching(data, gone, |_| false)
}

fn drop_matching(
    data: &Path,
    gone: impl Fn(&Pin) -> bool,
    gone_pending: impl Fn(&Value) -> bool,
) -> io::Result<()> {
    let _lock = projects::lock(data, "pins.lock")?;
    let mut loaded = read(data)?;
    let before = loaded.saved.pins.len();
    let pending_before = loaded.pending.len();
    loaded.saved.pins.retain(|each| !gone(each));
    loaded.pending.retain(|each| !gone_pending(each));
    if loaded.saved.pins.len() != before || loaded.pending.len() != pending_before {
        if loaded.saved.pins.len() != before {
            loaded.saved.rev += 1;
        }
        save(data, &loaded)?;
    }
    Ok(())
}

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    if args.len() == 1 {
        return Ok(reply(&read(data)?.saved));
    }
    let _lock = projects::lock(data, "pins.lock")?;
    let mut loaded = read(data)?;
    let saved = &mut loaded.saved;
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
            loaded
                .pending
                .retain(|each| each["id"].as_str() != Some(id));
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
    loaded.saved.rev += 1;
    save(data, &loaded)?;
    Ok(reply(&loaded.saved))
}
