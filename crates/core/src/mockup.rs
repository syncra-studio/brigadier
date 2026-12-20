//! A session's lightweight visual mockups: 1–6 self-contained HTML pages, static images or local preview URLs kept
//! under `sessions/<id>/mockups/<mid>/` and pushed with the session's thread. Only Rust writes
//! them; everything lives inside the session folder and goes away on delete.

use crate::thread::MockupMark;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// What an option renders: a self-contained HTML page (`mockup://…`), a static image, or a local
/// preview URL (`http://localhost:<port>/…`) kept with a captured PNG for when the server stops.
#[derive(Serialize, Deserialize, Clone, Copy, Default, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    #[default]
    Html,
    Image,
    Url,
}

/// The target frame aspect ratio for HTML capture and preview framing.
#[derive(Serialize, Deserialize, Clone, Copy, Default, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Viewport {
    #[default]
    Desktop,
    Mobile,
}

/// One option inside a mockup set (`A`..`F`).
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(default)]
pub struct OptionItem {
    pub key: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
    pub kind: Kind,
    /// Filename inside `sessions/<session>/mockups/<id>/` (e.g. `A.html` or `A.png`).
    pub file: String,
    /// Full disk path so the agent can read the exact file when implementing a chosen option.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// Live URL: `mockup://<session>/<id>/<key>?<at>` for HTML, `/attachment/<session>/<att>?v=<at>` for images,
    /// the loopback address itself for a local preview.
    pub url: String,
    /// Thumbnail image URL (`/attachment/<session>/<att>?v=<at>`) for the inline card and Compare grid.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shot: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub recommended: bool,
    /// Non-fatal warnings from thumbnail capture (e.g. console errors), never blocking display.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

/// One immutable mockup set created by a `brigadier mockup` call.
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(default)]
pub struct Mockup {
    /// `m-<ms>`.
    pub id: String,
    pub session: String,
    pub title: String,
    pub viewport: Viewport,
    pub items: Vec<OptionItem>,
    pub at: u64,
    /// The worker that drew it, whose dev server stays up while it's unpicked or open.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worker: Option<String>,
    /// The folder of the pages its live options render.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fixtures: Option<String>,
}

impl Mockup {
    pub fn option(&self, key: &str) -> Option<&OptionItem> {
        self.items
            .iter()
            .find(|item| item.key.eq_ignore_ascii_case(key))
    }
}

/// The folder holding session `session`'s mockup records and files.
pub fn dir(session: &Path) -> PathBuf {
    session.join("mockups")
}

/// The JSON record path for mockup `id` in session folder `session`.
pub fn path(session: &Path, id: &str) -> PathBuf {
    dir(session).join(format!("{id}.json"))
}

/// The folder holding mockup `id`'s copied HTML / image files.
pub fn files_dir(session: &Path, id: &str) -> PathBuf {
    dir(session).join(id)
}

/// Reads a single mockup record; returns None for older/incompatible records from previous builds.
pub fn read(file: &Path) -> Option<Mockup> {
    let parsed: Mockup = serde_json::from_slice(&fs::read(file).ok()?).ok()?;
    if parsed.id.is_empty() || parsed.items.is_empty() {
        return None;
    }
    Some(parsed)
}

pub fn write(session: &Path, mockup: &Mockup) -> io::Result<()> {
    fs::create_dir_all(dir(session))?;
    crate::write_atomic(
        &path(session, &mockup.id),
        &serde_json::to_vec_pretty(mockup)?,
    )
}

/// Every mockup set in session folder `session`, oldest first.
pub fn all(session: &Path) -> Vec<Mockup> {
    let mut items: Vec<Mockup> = fs::read_dir(dir(session))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "json"))
        .filter_map(|entry| read(&entry.path()))
        .collect();
    items.sort_by(|a, b| a.at.cmp(&b.at).then_with(|| a.id.cmp(&b.id)));
    items
}

/// The session's mockups as the app shows them: each with its card's row (`n`), to go back to, and
/// the option a Build message picked, both from the thread.
pub fn marked(list: Vec<Mockup>, marks: &[(String, MockupMark)]) -> Value {
    list.into_iter()
        .map(|mockup| {
            let mark = marks
                .iter()
                .find(|(id, _)| *id == mockup.id)
                .map(|(_, m)| m);
            let mut shown = json!(mockup);
            if let Some(mark) = mark {
                shown["n"] = mark.n.into();
                shown["picked"] = json!(mark.picked);
            }
            shown
        })
        .collect()
}

/// The session's mockups as `brigadier mockup list` prints them, each set with what was picked.
pub fn listing(list: &[Mockup], marks: &[(String, MockupMark)]) -> String {
    if list.is_empty() {
        return "No mockups in this session.".to_string();
    }
    let sets = list
        .iter()
        .map(|m| {
            let opts: Vec<String> = m
                .items
                .iter()
                .map(|o| {
                    format!(
                        "  {} · {} ({})",
                        o.key,
                        o.name,
                        o.path.as_deref().unwrap_or(&o.url)
                    )
                })
                .collect();
            let picked = marks.iter().find(|(id, _)| *id == m.id);
            let picked = picked.and_then(|(_, mark)| mark.picked.as_deref());
            let picked = picked.map_or(String::new(), |key| format!(" · picked {key}"));
            format!("{} · {}{picked}\n{}", m.id, m.title, opts.join("\n"))
        })
        .collect::<Vec<_>>()
        .join("\n\n");
    format!(
        "{sets}\n\nThis list opens nothing for the user. Before asking them to choose, show the variants. Name the set in the question and keep its exact option letters, names and order so the card can show the pictures."
    )
}
