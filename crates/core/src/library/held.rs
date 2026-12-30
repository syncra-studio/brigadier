//! What the user holds off for a project: skills by library name, and agents' plugins whole.

use super::{dir, items, key_name, on, plain_str, removed, saved};
use serde_json::Value;
use std::collections::BTreeMap;
use std::io;
use std::path::Path;

/// The user's one switch and scope for each plugin their agents have, by its key in every agent
/// and account: `{"<name>@<maker>": {on, scope}}`. One not here is on everywhere, or as one saved
/// before makers were kept says, by its name alone.
pub fn plugins(data: &Path) -> io::Result<BTreeMap<String, Value>> {
    saved(&dir(data).join("plugins.json"))
}

pub fn save_plugins(data: &Path, chosen: &BTreeMap<String, Value>) -> io::Result<()> {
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

/// The key of the plugin of this id in the folder `root`: its name and its maker's, so two makers'
/// plugins of one name are two, and one maker's is one in every agent.
pub fn plugin_key(id: &str, root: &Path) -> String {
    format!("{}@{}", plugin_name(id), maker(root))
}

/// Who a plugin says made it, in whichever manifest it has; else the marketplace it's kept under,
/// `<marketplace>/<plugin>/<version>`.
fn maker(root: &Path) -> String {
    // A package's name, no folder.
    if !root.is_absolute() {
        return String::new();
    }
    let mut manifests: Vec<_> = (std::fs::read_dir(root).into_iter().flatten().flatten())
        .map(|e| e.path())
        .filter(|p| p.to_string_lossy().ends_with("-plugin"))
        .chain([root.to_path_buf()])
        .map(|p| p.join("plugin.json"))
        .collect();
    manifests.sort();
    let said = manifests.iter().find_map(|p| {
        let m: Value = serde_json::from_slice(&std::fs::read(p).ok()?).ok()?;
        let author = m["author"]["name"].as_str().or(m["author"].as_str());
        author.filter(|a| !a.trim().is_empty()).map(String::from)
    });
    let kept = || {
        Some(
            root.ancestors()
                .nth(2)?
                .file_name()?
                .to_string_lossy()
                .into(),
        )
    };
    let maker: String = said.or_else(kept).unwrap_or_default();
    maker.trim().to_lowercase().replace('@', "")
}

/// The user's word on the plugin of this key, of `plugins`.
pub fn plugin_word<'a, T>(words: &'a BTreeMap<String, T>, key: &str) -> Option<&'a T> {
    words.get(key).or_else(|| words.get(plugin_name(key)))
}

/// The user's skills left out for a project, by library name, and their word on each plugin, by
/// key, each with why: removed, or not on there.
pub struct Hidden {
    skills: BTreeMap<String, &'static str>,
    plugins: BTreeMap<String, Option<&'static str>>,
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
        .map(|(key, i)| (key, off(&i, project)))
        .collect();
    Hidden { skills, plugins }
}

impl Hidden {
    /// Whether the plugin of this id, in the folder `root`, is held off.
    pub fn plugin(&self, id: &str, root: &Path) -> bool {
        let name = plugin_name(id);
        self.plugins.keys().any(|k| plugin_name(k) == name)
            && matches!(
                plugin_word(&self.plugins, &plugin_key(id, root)),
                Some(Some(_))
            )
    }

    /// Why the user's skill of this name is left out; a plugin's `plugin:skill` goes with it, where
    /// every maker's plugin of that name is.
    pub fn why(&self, name: &str) -> Option<&'static str> {
        match name.split_once(':') {
            Some((plugin, _)) => {
                let of = |k: &String| k.contains('@') && plugin_name(k) == plugin;
                let mut all = (self.plugins.iter())
                    .filter(|(k, _)| of(k))
                    .map(|(_, why)| *why);
                match all.next() {
                    Some(first) => first.filter(|_| all.all(|why| why.is_some())),
                    None => self.plugins.get(plugin).copied().flatten(),
                }
            }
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
            && match name.split_once(':') {
                // In its plugin's `skills/<skill>/SKILL.md`.
                Some((plugin, _)) => (Path::new(path).ancestors().nth(3))
                    .is_some_and(|root| self.plugin(plugin, root)),
                None => self.why(name).or(self.why(&folder)).is_some(),
            }
    }
}
