//! The model and effort a new chat starts on, the last picked: one per project, and "" for chats in
//! none. `picks.json` in the data folder is the one store both apps read, through the daemon's list.

use crate::{projects::lock, write_atomic};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;
use std::{fs, io};

const FILE: &str = "picks.json";

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug, Default)]
pub struct Pick {
    pub provider: String,
    pub model: String,
    /// None: the model has no effort to pick, or its CLI's own default.
    pub effort: Option<String>,
    /// On the model's fast tier.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub fast: bool,
}

/// Each pick by project id, "" for chats in no project.
pub type Picks = BTreeMap<String, Pick>;

/// Every pick saved; a missing or damaged file reads as none.
pub fn read(data: &Path) -> Picks {
    let bytes = fs::read(data.join(FILE)).unwrap_or_default();
    serde_json::from_slice(&bytes).unwrap_or_default()
}

/// Changes the picks under `picks.lock`, written only when `f` says they changed.
fn change(data: &Path, f: impl FnOnce(&mut Picks) -> bool) -> io::Result<()> {
    let _lock = lock(data, "picks.lock")?;
    let mut all = read(data);
    if f(&mut all) {
        write_atomic(&data.join(FILE), &serde_json::to_vec(&all)?)?;
    }
    Ok(())
}

/// Keeps `pick` as `project`'s (None: no project's) last.
pub fn save(data: &Path, project: Option<&str>, pick: Pick) -> io::Result<()> {
    let key = project.unwrap_or_default().to_string();
    change(data, |all| all.insert(key, pick.clone()) != Some(pick))
}

/// A removed project's pick goes with it.
pub fn drop_project(data: &Path, id: &str) -> io::Result<()> {
    change(data, |all| all.remove(id).is_some())
}
