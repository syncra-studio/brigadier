//! The favorite notes, and the older pinned notes they took in.

use super::{Pin, drop_where, read, run, save, validate};
use crate::attach::note::name_of;
use brigadier_core::{self as core, projects};
use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::Path;

/// The favorite notes' ids.
pub(crate) fn notes(data: &Path) -> HashSet<String> {
    let pins = read(data).map_or(vec![], |loaded| loaded.saved.pins);
    (pins.into_iter())
        .filter_map(|each| match each {
            Pin::Note { note, .. } => Some(note),
            _ => None,
        })
        .collect()
}

/// Makes the note in `dir`, whose text is `text`, a favorite.
pub(crate) fn add_note(data: &Path, dir: &Path, note: &str, text: &str) -> io::Result<()> {
    let pin = serde_json::to_string(&note_pin(data, dir, note, text))?;
    run(data, &["pins".into(), "add".into(), pin]).map(|_| ())
}

fn note_pin(data: &Path, dir: &Path, note: &str, text: &str) -> Pin {
    let project = (dir.strip_prefix(data.join("projects")).ok())
        .and_then(|p| p.iter().next()?.to_str())
        .unwrap_or_default();
    let (label, emoji) = name_of(text);
    Pin::Note {
        id: format!("note:{}", brigadier_frames::system::uuid()),
        project: project.into(),
        note: note.into(),
        label,
        emoji: Some(emoji.into()),
    }
}

/// Notes were once pinned in their own list too, one id a line in their folder's `.pins`: each still
/// there is a favorite now, and the file goes. One that can't be read or saved stays for the next time.
pub(crate) fn take_old(data: &Path, dir: &Path) {
    let old = dir.join(".pins");
    if !old.is_file() {
        return;
    }
    let take = || -> io::Result<()> {
        let _lock = projects::lock(data, "pins.lock")?;
        let mut loaded = read(data)?;
        let had = loaded.saved.pins.len();
        for note in fs::read_to_string(&old)?.lines() {
            let known = |each: &Pin| matches!(each, Pin::Note { note: id, .. } if id == note);
            if core::check_id(note).is_err() || loaded.saved.pins.iter().any(known) {
                continue;
            }
            if let Ok(text) = fs::read_to_string(dir.join(format!("{note}.md"))) {
                let pin = validate(note_pin(data, dir, note, &text))?;
                loaded.saved.pins.push(pin);
            }
        }
        if loaded.saved.pins.len() != had {
            loaded.saved.rev += 1;
            save(data, &loaded)?;
        }
        fs::remove_file(&old)
    };
    let _ = take();
}

pub(super) fn take_all_old(data: &Path) {
    let projects = fs::read_dir(data.join("projects"));
    for project in projects.into_iter().flatten().flatten() {
        take_old(data, &project.path().join("notes"));
    }
    take_old(data, &data.join("notes"));
}

pub(crate) fn drop_note(data: &Path, note: &str) -> io::Result<()> {
    drop_where(
        data,
        |each| matches!(each, Pin::Note { note: id, .. } if id == note),
    )
}
