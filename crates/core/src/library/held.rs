//! What the user holds off for a project: skills by library name, and agents' plugins whole.

use super::{dir, items, key_name, on, plain_str, removed, saved};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::io;
use std::path::Path;

/// The user's one switch and scope for each plugin their agents have, by its name in every agent
/// and account: `{"<name>": {on, scope}}`. One not here is on everywhere.
// shortcut: two makers' plugins of one name share a switch; key by marketplace if that's ever met.
pub fn plugins(data: &Path) -> io::Result<Map<String, Value>> {
    saved(&dir(data).join("plugins.json"))
}

pub fn save_plugins(data: &Path, chosen: &Map<String, Value>) -> io::Result<()> {
    std::fs::create_dir_all(dir(data))?;
    let bytes = serde_json::to_vec_pretty(chosen)?;
    crate::write_atomic(&dir(data).join("plugins.json"), &bytes)
}

/// A plugin's name from its id: `slack@market` and `slack@1.2` are `slack`, `@me/slack` itself.
pub fn plugin_name(id: &str) -> &str {
    match id.rfind('@') {
        Some(at) if at > 0 => &id[..at],
        _ => id,
    }
}

/// The user's skills left out for a project, by library name, and the plugins, each with why:
/// removed, or not on there.
pub struct Hidden {
    skills: BTreeMap<String, &'static str>,
    plugins: BTreeMap<String, &'static str>,
}

/// Why an item isn't on for `project`; None where it is.
fn off(item: &Value, project: Option<&str>) -> Option<&'static str> {
    match on(item, project) {
        true => None,
        false if item["on"] == true => Some("off here"),
        false => Some("off"),
    }
}

pub fn hidden(data: &Path, project: Option<&str>) -> Hidden {
    let mut skills: BTreeMap<String, &'static str> = (removed(data).iter())
        .filter_map(|k| k.strip_prefix("skill:"))
        .map(|n| (n.to_string(), "removed"))
        .collect();
    // One in the library again goes by its switch and scope, as Settings shows it.
    for i in items(data).iter().filter(|i| i["kind"] == "skill") {
        let name = key_name(plain_str(&i["name"]));
        match off(i, project) {
            None => skills.remove(&name),
            Some(why) => skills.insert(name, why),
        };
    }
    let plugins = (plugins(data).unwrap_or_default().into_iter())
        .filter_map(|(name, i)| Some((name, off(&i, project)?)))
        .collect();
    Hidden { skills, plugins }
}

impl Hidden {
    /// Whether the plugin of this id is held off.
    pub fn plugin(&self, id: &str) -> bool {
        self.plugins.contains_key(plugin_name(id))
    }

    /// Why the user's skill of this name is left out; a plugin's `plugin:skill` goes with it.
    pub fn why(&self, name: &str) -> Option<&'static str> {
        match name.split_once(':') {
            Some((plugin, _)) => self.plugins.get(plugin).copied(),
            None => self.skills.get(&key_name(name)).copied(),
        }
    }

    /// What says so to whoever asks for it.
    pub fn said(&self, name: &str) -> Option<String> {
        let why = self.why(name)?;
        Some(format!(
            "The skill {name:?} is {why} in Settings › Plugins."
        ))
    }

    /// The same for a skill an agent opens as a file: `args`, its tool call's, name its SKILL.md.
    pub fn opened(&self, args: &Value) -> Option<String> {
        let paths = args.as_object()?.values().filter_map(Value::as_str);
        paths
            .filter(|p| p.ends_with("SKILL.md"))
            .find_map(|p| self.said(Path::new(p).parent()?.file_name()?.to_str()?))
    }

    /// Whether a listed command is one of these: a skill of the user's, in a folder, by its name
    /// or the folder's, which the library names it by; one an agent lists with no file (as a
    /// command) by its name alone. Never one its agent ships (`bundled`).
    pub fn has(&self, k: &Value) -> bool {
        let name = plain_str(&k["name"]);
        let Some(path) = k["path"].as_str() else {
            return self.why(name).is_some();
        };
        let folder = (Path::new(path).parent().and_then(Path::file_name))
            .map_or(String::new(), |n| n.to_string_lossy().into_owned());
        k["kind"] == "skill"
            && k["bundled"] != true
            && match name.contains(':') {
                true => self.why(name).is_some(),
                false => self.why(name).or(self.why(&folder)).is_some(),
            }
    }
}
