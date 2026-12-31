//! Splits (app/shared/splits.ts): two to four chats of one space shown side by side in the main
//! area, in one or two columns of one or two.

use super::{Saved, check, err, project_of};
use crate::projects::{Project, Roots};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io;
use std::path::Path;

/// The columns, and the chats in each, a split takes.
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
    /// Its chats by column, the left one first, each from the top.
    pub cols: Vec<Vec<String>>,
    /// The left column's share of the width, in thousandths.
    #[serde(default = "half")]
    pub share: u16,
    /// The top chat's share of the height in each column, in thousandths.
    #[serde(default)]
    pub tops: [Option<u16>; COLS],
}

fn half() -> u16 {
    HALF
}

impl Split {
    pub fn chats(&self) -> impl Iterator<Item = &String> {
        self.cols.iter().flatten()
    }

    /// Only the chats `keep` takes; two left one above the other go side by side.
    fn retain(&mut self, keep: impl Fn(&String) -> bool) {
        let before = self.chats().count();
        for col in &mut self.cols {
            col.retain(&keep);
        }
        self.cols.retain(|col| !col.is_empty());
        if self.chats().count() < before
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
        let ids: Vec<&String> = split.chats().collect();
        let twice = (ids.iter().enumerate()).any(|(at, id)| ids[..at].contains(id));
        let full = split.cols.len() > COLS || split.cols.iter().any(|col| col.len() > ROWS);
        if ids.len() < 2 || twice || full {
            return err("A split holds two to four chats, in two columns at most.");
        }
        for other in self.splits.iter_mut().filter(|s| s.id != split.id) {
            other.retain(|id| !split.cols.iter().flatten().any(|mine| mine == id));
        }
        match self.splits.iter_mut().find(|s| s.id == split.id) {
            Some(kept) => *kept = split,
            None => self.splits.push(split),
        }
        Ok(())
    }

    /// After a change: a chat gone, archived or in another space leaves its split, which goes with
    /// one left.
    pub(super) fn tidy_splits(&mut self, data: &Path, list: &[Project], roots: &mut Roots) {
        let mut splits = std::mem::take(&mut self.splits);
        for split in &mut splits {
            // Each chat's space; None: it can't be read now, so it stays.
            let mut spaces: HashMap<String, Option<String>> = HashMap::new();
            for id in split.chats() {
                match project_of(data, id, list, roots) {
                    Ok(Some(_)) if is_archived(data, id) => {}
                    Ok(Some(project)) => {
                        let space = self.of_chat(id, project.as_deref()).to_string();
                        spaces.insert(id.clone(), Some(space));
                    }
                    Ok(None) => {}
                    Err(_) => {
                        spaces.insert(id.clone(), None);
                    }
                }
            }
            // All moved together, it goes with them.
            let known: Vec<String> = (split.chats())
                .filter_map(|id| spaces.get(id)?.clone())
                .collect();
            if !known.contains(&split.space)
                && let Some(first) = known.into_iter().next()
            {
                split.space = first;
            }
            let home = split.space.clone();
            split.retain(|id| {
                (spaces.get(id)).is_some_and(|space| space.as_ref().is_none_or(|s| *s == home))
            });
            let fit = |share: u16| share.clamp(LEAST, 1000 - LEAST);
            split.share = fit(split.share);
            split.tops = split.tops.map(|top| top.map(fit));
        }
        splits.retain(|split| split.chats().count() > 1);
        self.splits = splits;
    }
}

/// From the archive's start, as its row shows it.
fn is_archived(data: &Path, id: &str) -> bool {
    let dir = crate::session_dir(data, id);
    crate::session::archiving(&dir) || crate::session::lifecycle(&dir).0.is_some()
}
