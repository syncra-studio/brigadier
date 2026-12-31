//! Splits (app/shared/splits.ts): two to four panes of one space shown together in the main area,
//! in rows and columns inside one another. A pane is a chat, by its id, or one tab of a chat beside
//! it, `<chat>/<tab>`.

use super::{Saved, check, err, project_of};
use crate::projects::{Project, Roots};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::io;
use std::path::Path;

/// The most panes a split takes.
const MOST: usize = 4;
/// The main area's width and height, and a pane's least of each: four still stand in one row or
/// column.
const WHOLE: u64 = 1000;
const LEAST: u64 = 200;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Dir {
    Row,
    Col,
}

/// A pane, or a row or column of nodes.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[serde(untagged)]
pub enum Node {
    Pane(String),
    Line {
        dir: Dir,
        /// From its start, or its top.
        of: Vec<Node>,
        /// Each node's thousandths of the main area along it.
        sizes: Vec<u64>,
    },
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Split {
    pub id: String,
    /// The user's own name; None: its chats' titles.
    #[serde(default)]
    pub name: Option<String>,
    /// Its chats' space, given by them alone.
    #[serde(default)]
    pub space: String,
    pub layout: Node,
}

/// The splits kept, without any that can't be read: it alone goes, not the file.
pub(super) fn kept<'de, D: Deserializer<'de>>(from: D) -> Result<Vec<Split>, D::Error> {
    let Value::Array(all) = Value::deserialize(from)? else {
        return Ok(Vec::new());
    };
    Ok((all.into_iter())
        .filter_map(|each| serde_json::from_value(each).ok())
        .filter(|split: &Split| split.check().is_ok())
        .collect())
}

/// The chat a pane is, or is a tab of, and that tab.
fn parts(pane: &str) -> (&str, Option<&str>) {
    match pane.split_once('/') {
        Some((chat, tab)) => (chat, Some(tab)),
        None => (pane, None),
    }
}

impl Node {
    fn panes(&self) -> Vec<&String> {
        match self {
            Node::Pane(id) => vec![id],
            Node::Line { of, .. } => of.iter().flat_map(Node::panes).collect(),
        }
    }

    /// The chat of each block of it, in its panes' order: the nodes side by side that are one chat's.
    fn blocks(&self) -> Vec<&str> {
        let Node::Line { of, .. } = self else {
            return self.panes().iter().map(|pane| parts(pane).0).collect();
        };
        let mut all = Vec::new();
        let mut last = None;
        for one in of {
            let its = one.blocks();
            let only = (its.len() == 1).then(|| its[0]);
            if only.is_none() || only != last {
                all.extend(its);
            }
            last = only;
        }
        all
    }

    /// Each row and column has a size for each node, none of them nothing or past the whole.
    fn is_sized(&self) -> bool {
        match self {
            Node::Pane(_) => true,
            Node::Line { of, sizes, .. } => {
                !of.is_empty()
                    && of.len() == sizes.len()
                    && sizes.iter().all(|size| (1..=WHOLE).contains(size))
                    && of.iter().all(Node::is_sized)
            }
        }
    }

    /// The least it takes along `along`.
    fn least(&self, along: Dir) -> u64 {
        match self {
            Node::Pane(_) => LEAST,
            Node::Line { dir, of, .. } => {
                let each = of.iter().map(|one| one.least(along));
                if *dir == along {
                    each.sum()
                } else {
                    each.max().unwrap_or(LEAST)
                }
            }
        }
    }

    /// It filling `w` by `h`: its sizes in proportion, none under its least, and a row in a row, or
    /// a column in a column, one with it.
    fn fit(self, w: u64, h: u64) -> Node {
        let Node::Line { dir, of, sizes } = self else {
            return self;
        };
        let room = if dir == Dir::Row { w } else { h };
        let all = sizes.iter().sum::<u64>().max(1);
        let least: Vec<u64> = of.iter().map(|one| one.least(dir)).collect();
        // What each has over its least gives way to those under theirs.
        let over: Vec<u64> = (sizes.iter().zip(&least))
            .map(|(size, least)| (size * room / all).saturating_sub(*least))
            .collect();
        let left = room.saturating_sub(least.iter().sum());
        let given = over.iter().sum::<u64>().max(1);
        let mut fitted: Vec<u64> = (least.iter().zip(&over))
            .map(|(least, over)| least + over * left / given)
            .collect();
        let rest = room.saturating_sub(fitted.iter().sum());
        if let Some(last) = fitted.last_mut() {
            *last += rest;
        }
        let (mut nodes, mut sizes) = (Vec::new(), Vec::new());
        for (one, size) in of.into_iter().zip(fitted) {
            let one = match dir {
                Dir::Row => one.fit(size, h),
                Dir::Col => one.fit(w, size),
            };
            match one {
                Node::Line {
                    dir: its,
                    of: inner,
                    sizes: each,
                } if its == dir => {
                    nodes.extend(inner);
                    sizes.extend(each);
                }
                one => {
                    nodes.push(one);
                    sizes.push(size);
                }
            }
        }
        Node::Line {
            dir,
            of: nodes,
            sizes,
        }
    }

    /// Only the panes `keep` takes, one gone leaving its room to the nodes either side of it in its
    /// row or column; None: none stays.
    fn keep(&self, keep: &impl Fn(&str) -> bool) -> Option<Node> {
        let Node::Line { dir, of, sizes } = self else {
            return (self.panes().iter().all(|id| keep(id))).then(|| self.clone());
        };
        let mut left: Vec<(Node, u64)> = Vec::new();
        let mut free = 0;
        for (one, size) in of.iter().zip(sizes) {
            let Some(one) = one.keep(keep) else {
                free += size;
                continue;
            };
            let mut before = 0;
            if let Some((_, last)) = left.last_mut() {
                before = free / 2;
                *last += before;
            }
            left.push((one, size + free - before));
            free = 0;
        }
        left.last_mut()?.1 += free;
        if left.len() == 1 {
            return left.pop().map(|(one, _)| one);
        }
        let (of, sizes) = left.into_iter().unzip();
        Some(Node::Line {
            dir: *dir,
            of,
            sizes,
        })
    }
}

impl Split {
    fn check(&self) -> io::Result<()> {
        let ids = self.layout.panes();
        let twice = (ids.iter().enumerate()).any(|(at, id)| ids[..at].contains(id));
        if !(2..=MOST).contains(&ids.len()) || twice || !self.layout.is_sized() {
            return err("A split holds two to four sessions or tabs, each once and with its size.");
        }
        for id in &ids {
            if let (chat, Some(tab)) = parts(id) {
                check::check_id(tab)?;
                if !ids.iter().any(|other| *other == chat) {
                    return err("A tab goes in a split beside its session.");
                }
            }
        }
        if self.layout.blocks().len() != self.chats().len() {
            return err("A session and its tabs stand together in a split.");
        }
        Ok(())
    }

    /// Its chats, each once, those of its tabs too.
    pub fn chats(&self) -> Vec<String> {
        let mut chats: Vec<String> = Vec::new();
        for pane in self.layout.panes() {
            let (chat, _) = parts(pane);
            if !chats.iter().any(|id| id == chat) {
                chats.push(chat.to_string());
            }
        }
        chats
    }

    /// Only the panes `keep` takes, and a tab only beside its chat, laid out within the bounds;
    /// whether it's still a split, of more than one.
    fn retain(&mut self, keep: impl Fn(&str) -> bool) -> bool {
        let left = (self.layout).keep(&|pane: &str| keep(pane) && keep(parts(pane).0));
        match left {
            Some(left @ Node::Line { .. }) => {
                self.layout = left.fit(WHOLE, WHOLE);
                true
            }
            _ => false,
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
        split.check()?;
        let mine = split.layout.panes();
        (self.splits)
            .retain_mut(|s| s.id == split.id || s.retain(|id| !mine.iter().any(|m| *m == id)));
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
        splits.retain_mut(|split| {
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
            })
        });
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
        Ok(bytes) => serde_json::from_slice(&bytes).map_or(true, |kept: Value| {
            (kept["tabs"].as_array()).is_some_and(|tabs| tabs.iter().any(|t| t["id"] == tab))
        }),
        Err(e) => e.kind() != io::ErrorKind::NotFound,
    }
}

/// Tabs of `chat` closed: a split showing one drops it.
pub fn tabs_closed(data: &Path, chat: &str) -> io::Result<()> {
    let shown = |pane: &&String| matches!(parts(pane), (of, Some(_)) if of == chat);
    if (super::read(data)?.splits.iter()).any(|split| split.layout.panes().iter().any(shown)) {
        super::settle(data)?;
    }
    Ok(())
}
