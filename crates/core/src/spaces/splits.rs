//! Splits (app/shared/splits.ts): two to four panes of one space shown side by side in the main
//! area, in one or two columns of one or two. A pane is a chat, by its id, or one tab of a chat
//! beside it, `<chat>/<tab>`.

use super::{Saved, check, err, project_of};
use crate::projects::{Project, Roots};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io;
use std::path::Path;

/// The columns, and the panes in each, a split takes.
const COLS: usize = 2;
const ROWS: usize = 2;
/// Half, in thousandths; neither side gets smaller than the bounds.
const HALF: u16 = 500;
const LEAST: u16 = 300;

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Split {
    pub id: String,
    /// The user's own name; None: its chats' titles.
    #[serde(default)]
    pub name: Option<String>,
    /// Its chats' space, given by them alone.
    #[serde(default)]
    pub space: String,
    /// Its panes by column, the left one first, each from the top.
    pub cols: Vec<Vec<String>>,
    /// The left column's share of the width, in thousandths.
    #[serde(default = "half")]
    pub share: u16,
    /// The top pane's share of the height in each column, in thousandths.
    #[serde(default)]
    pub tops: [Option<u16>; COLS],
}

fn half() -> u16 {
    HALF
}

/// The chat a pane is, or is a tab of, and that tab.
fn parts(pane: &str) -> (&str, Option<&str>) {
    match pane.split_once('/') {
        Some((chat, tab)) => (chat, Some(tab)),
        None => (pane, None),
    }
}

impl Split {
    fn panes(&self) -> impl Iterator<Item = &String> {
        self.cols.iter().flatten()
    }

    /// Its chats, each once, those of its tabs too.
    pub fn chats(&self) -> Vec<String> {
        let mut chats: Vec<String> = Vec::new();
        for pane in self.panes() {
            let (chat, _) = parts(pane);
            if !chats.iter().any(|id| id == chat) {
                chats.push(chat.to_string());
            }
        }
        chats
    }

    /// Only the panes `keep` takes, and a tab only beside its chat; two left one above the other go
    /// side by side.
    fn retain(&mut self, keep: impl Fn(&str) -> bool) {
        let before = self.panes().count();
        for col in &mut self.cols {
            col.retain(|pane| keep(pane) && keep(parts(pane).0));
        }
        self.cols.retain(|col| !col.is_empty());
        if self.panes().count() < before
            && let [col] = &mut self.cols[..]
            && col.len() == ROWS
        {
            let last = col.pop();
            self.cols.extend(last.map(|id| vec![id]));
        }
    }
}

impl Saved {
    /// Makes a split, or lays out again the one with its id; its chats leave any other.
    pub fn put_split(&mut self, mut split: Split) -> io::Result<()> {
        check::check_id(&split.id)?;
        split.name = (split.name)
            .filter(|n| !n.trim().is_empty())
            .map(|n| check::name(&n, "split"))
            .transpose()?;
        let ids: Vec<&String> = split.panes().collect();
        let twice = (ids.iter().enumerate()).any(|(at, id)| ids[..at].contains(id));
        let full = split.cols.len() > COLS || split.cols.iter().any(|col| col.len() > ROWS);
        if ids.len() < 2 || twice || full {
            return err("A split holds two to four sessions or tabs, in two columns at most.");
        }
        for id in &ids {
            if let (chat, Some(tab)) = parts(id) {
                check::check_id(tab)?;
                if !ids.iter().any(|other| *other == chat) {
                    return err("A tab goes in a split beside its session.");
                }
            }
        }
        for other in self.splits.iter_mut().filter(|s| s.id != split.id) {
            other.retain(|id| !split.panes().any(|mine| mine == id));
        }
        match self.splits.iter_mut().find(|s| s.id == split.id) {
            Some(kept) => *kept = split,
            None => self.splits.push(split),
        }
        Ok(())
    }

    /// After a change: a chat gone, archived or in another space leaves its split, its tabs with it,
    /// as does a tab closed; the split goes with one pane left.
    pub(super) fn tidy_splits(&mut self, data: &Path, list: &[Project], roots: &mut Roots) {
        let mut splits = std::mem::take(&mut self.splits);
        for split in &mut splits {
            // Each chat's space; None: it can't be read now, so it stays.
            let mut spaces: HashMap<String, Option<String>> = HashMap::new();
            for id in split.chats() {
                match project_of(data, &id, list, roots) {
                    Ok(Some(_)) if is_archived(data, &id) => {}
                    Ok(Some(project)) => {
                        let space = self.of_chat(&id, project.as_deref()).to_string();
                        spaces.insert(id, Some(space));
                    }
                    Ok(None) => {}
                    Err(_) => {
                        spaces.insert(id, None);
                    }
                }
            }
            // All moved together, it goes with them.
            let known: Vec<String> = (split.chats().iter())
                .filter_map(|id| spaces.get(id)?.clone())
                .collect();
            if !known.contains(&split.space)
                && let Some(first) = known.into_iter().next()
            {
                split.space = first;
            }
            let home = split.space.clone();
            split.retain(|pane| match parts(pane) {
                (chat, Some(tab)) => has_tab(data, chat, tab),
                (chat, None) => (spaces.get(chat))
                    .is_some_and(|space| space.as_ref().is_none_or(|s| *s == home)),
            });
            let fit = |share: u16| share.clamp(LEAST, 1000 - LEAST);
            split.share = fit(split.share);
            split.tops = split.tops.map(|top| top.map(fit));
        }
        splits.retain(|split| split.panes().count() > 1);
        self.splits = splits;
    }
}

/// From the archive's start, as its row shows it.
fn is_archived(data: &Path, id: &str) -> bool {
    let dir = crate::session_dir(data, id);
    crate::session::archiving(&dir) || crate::session::lifecycle(&dir).0.is_some()
}

/// Whether `chat`'s strip has `tab`; one that can't be read now keeps it.
fn has_tab(data: &Path, chat: &str, tab: &str) -> bool {
    match std::fs::read(crate::session_dir(data, chat).join("tabs.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_or(true, |kept: serde_json::Value| {
            (kept["tabs"].as_array()).is_some_and(|tabs| tabs.iter().any(|t| t["id"] == tab))
        }),
        Err(e) => e.kind() != io::ErrorKind::NotFound,
    }
}

/// Tabs of `chat` closed: a split showing one drops it.
pub fn tabs_closed(data: &Path, chat: &str) -> io::Result<()> {
    let shown = |pane: &String| matches!(parts(pane), (of, Some(_)) if of == chat);
    if (super::read(data)?.splits.iter()).any(|split| split.panes().any(shown)) {
        super::settle(data)?;
    }
    Ok(())
}
