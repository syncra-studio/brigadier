//! What the user holds off for a project or an agent: skills by library name, and agents' plugins,
//! whole or a skill at a time.

use super::{Place, dir, every, key_name, on, plain_str, saved};
use serde_json::Value;
use std::collections::BTreeMap;
use std::io;
use std::path::Path;

/// The keys of the items the user removed, held off though an agent has them [D721]: their own
/// file, so one found again later stays out.
pub fn removed(data: &Path) -> Vec<String> {
    saved_removed(data).unwrap_or_default()
}

/// `removed`, to be changed and saved again.
pub fn saved_removed(data: &Path) -> io::Result<Vec<String>> {
    saved(&dir(data).join("removed.json"))
}

pub fn save_removed(data: &Path, keys: &[String]) -> io::Result<()> {
    std::fs::create_dir_all(dir(data))?;
    let bytes = serde_json::to_vec_pretty(keys)?;
    crate::write_atomic(&dir(data).join("removed.json"), &bytes)
}

/// The user's switch and scope of found items no agent has right now, by where they were found
/// [D721]: `{"<key> <found> <from>": {on?, scope?, agents?, off?}}`. Read only to be changed and saved again.
pub fn switches(data: &Path) -> io::Result<serde_json::Map<String, Value>> {
    saved(&dir(data).join("switches.json"))
}

pub fn save_switches(data: &Path, kept: &serde_json::Map<String, Value>) -> io::Result<()> {
    std::fs::create_dir_all(dir(data))?;
    let bytes = serde_json::to_vec_pretty(kept)?;
    crate::write_atomic(&dir(data).join("switches.json"), &bytes)
}

/// The user's one switch and scope for each plugin their agents have, by its key in every agent
/// and account: `{"<name>@<maker>": {on, scope, agents?, removed?, parts?: {"skill:<name>":
/// "off"|"removed"}}}`, its servers' parts kept by the library. One not here is on everywhere, or
/// as one saved before makers were kept says, by its name alone.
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

/// The user's skills left out in a place, by library name, and their word on each plugin, by
/// key, each with why: removed, or not on there.
pub struct Hidden {
    skills: BTreeMap<String, &'static str>,
    plugins: BTreeMap<String, Word>,
}

/// Why a plugin is left out whole, and each of its skills that is alone, by library name.
struct Word {
    whole: Option<&'static str>,
    skills: BTreeMap<String, &'static str>,
}

impl Word {
    fn skill(&self, name: &str) -> Option<&'static str> {
        self.whole
            .or_else(|| self.skills.get(&key_name(name)).copied())
    }
}

/// Why an item isn't on in this place; None where it is.
fn off(item: &Value, at: Place) -> Option<&'static str> {
    match on(item, at) {
        true => None,
        false if item["removed"] == true => Some("removed"),
        false if item["on"] == true && item["off"] != true => Some("off here"),
        false => Some("off"),
    }
}

pub fn hidden<'a>(data: &Path, at: impl Into<Place<'a>>) -> Hidden {
    let at = at.into();
    let mut skills: BTreeMap<String, &'static str> = (removed(data).iter())
        .filter_map(|k| k.strip_prefix("skill:"))
        .map(|n| (n.to_string(), "removed"))
        .collect();
    // One in the library goes by its switch and scope, as Add-ons shows it.
    for i in every(data).iter().filter(|i| i["kind"] == "skill") {
        let name = key_name(plain_str(&i["name"]));
        match off(i, at) {
            None => skills.remove(&name),
            Some(why) => skills.insert(name, why),
        };
    }
    let plugins = (plugins(data).unwrap_or_default().into_iter())
        .map(|(key, i)| {
            let skills = (i["parts"].as_object().into_iter().flatten())
                .filter_map(|(part, is)| {
                    let why = match is.as_str()? {
                        "removed" => "removed",
                        _ => "off",
                    };
                    Some((part.strip_prefix("skill:")?.to_string(), why))
                })
                .collect();
            let whole = off(&i, at);
            (key, Word { whole, skills })
        })
        .collect();
    Hidden { skills, plugins }
}

impl Hidden {
    /// The user's word on the plugin of this id, in the folder `root`.
    fn word(&self, id: &str, root: &Path) -> Option<&Word> {
        let name = plugin_name(id);
        let said = self.plugins.keys().any(|k| plugin_name(k) == name);
        plugin_word(&self.plugins, &plugin_key(id, root)).filter(|_| said)
    }

    /// Whether the plugin of this id, in the folder `root`, is held off whole.
    pub fn plugin(&self, id: &str, root: &Path) -> bool {
        self.word(id, root).is_some_and(|w| w.whole.is_some())
    }

    /// Every plugin held off whole, and each skill held off alone in one.
    pub fn off(&self) -> Vec<String> {
        let each = self.plugins.iter().flat_map(|(key, word)| {
            let whole = word.whole.map(|_| key.clone());
            let parts = word
                .skills
                .keys()
                .map(move |skill| format!("{key}:{skill}"));
            whole.into_iter().chain(parts)
        });
        each.collect()
    }

    /// The skills held off alone in the plugin of this id, in the folder `root`.
    pub fn parts(&self, id: &str, root: &Path) -> impl Iterator<Item = &str> {
        let word = self.word(id, root).into_iter();
        word.flat_map(|w| w.skills.keys().map(String::as_str))
    }

    /// Why the user's skill of this name is left out; a plugin's `plugin:skill` goes with it or
    /// alone, where every maker's plugin of that name says so.
    pub fn why(&self, name: &str) -> Option<&'static str> {
        match name.split_once(':') {
            Some((plugin, skill)) => {
                let of = |k: &String| k.contains('@') && plugin_name(k) == plugin;
                let mut all = (self.plugins.iter())
                    .filter(|(k, _)| of(k))
                    .map(|(_, word)| word.skill(skill));
                match all.next() {
                    Some(first) => first.filter(|_| all.all(|why| why.is_some())),
                    None => self.plugins.get(plugin)?.skill(skill),
                }
            }
            None => self.skills.get(&key_name(name)).copied(),
        }
    }

    /// What says so to whoever asks for it.
    pub fn said(&self, name: &str) -> Option<String> {
        let why = self.why(name)?;
        Some(format!("The skill {name:?} is {why} in Add-ons."))
    }

    /// The same for a skill an agent opens as a file: `args`, its tool call's, name its SKILL.md.
    pub fn opened(&self, args: &Value) -> Option<String> {
        let paths = args.as_object()?.values().filter_map(Value::as_str);
        paths.filter(|p| p.ends_with("SKILL.md")).find_map(|p| {
            let folder = Path::new(p).parent()?;
            let skill = folder.file_name()?.to_str()?;
            // One of a plugin's, kept under the plugin's name.
            let mut above = (folder.ancestors().skip(1)).filter_map(|f| f.file_name()?.to_str());
            above
                .find_map(|name| self.said(&format!("{name}:{skill}")))
                .or_else(|| self.said(skill))
        })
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
                Some((plugin, skill)) => (Path::new(path).ancestors().nth(3))
                    .and_then(|root| self.word(plugin, root))
                    .and_then(|w| w.skill(skill).or_else(|| w.skill(&folder)))
                    .is_some(),
                None => self.why(name).or(self.why(&folder)).is_some(),
            }
    }
}
