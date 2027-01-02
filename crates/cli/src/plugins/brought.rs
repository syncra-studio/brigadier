//! The plugins the agents have on this computer: each one the user's to switch whole, for every
//! agent and account, with the skills, servers and hooks inside it.

use super::{profiles, str};
use brigadier_core::{adapters, library};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};

/// A plugin an agent has: the agent's label, the plugin's id there, its key, folder and manifest.
pub(super) struct Plugin {
    label: &'static str,
    id: String,
    key: String,
    root: PathBuf,
    manifest: &'static str,
    /// The hook event Brigadier runs for every agent, not only this one.
    begins_on: Option<&'static str>,
}

/// Each plugin of each agent's every account.
pub(super) fn all(data: &Path) -> Vec<Plugin> {
    (crate::setup::available().into_iter())
        .flat_map(|a| had(data, a))
        .collect()
}

/// Each plugin of an agent's every account.
fn had(data: &Path, a: &dyn adapters::Adapter) -> Vec<Plugin> {
    let mut all = vec![];
    for (_, _, spec) in profiles::of(data, a) {
        all.extend(
            a.plugins(&spec)
                .into_iter()
                .map(|(id, root, manifest)| Plugin {
                    label: a.label(),
                    key: library::plugin_key(&id, &root),
                    id,
                    root,
                    manifest,
                    begins_on: a.begins_on(),
                }),
        );
    }
    all
}

/// A plugin's switch and scope without the user's word.
pub(super) fn everywhere() -> Value {
    json!({"on": true, "scope": {"all": true}})
}

/// What the page shows of them, one maker's of a name once for all the agents that have it; none
/// while the user's own plugins are off (Settings › Behavior), as no launch loads one. `word` is
/// what the user chose for it, if anything; a removed one is listed too.
pub(super) fn page(data: &Path) -> Vec<Value> {
    let words = library::plugins(data).unwrap_or_default();
    let mut shown: Vec<Value> = vec![];
    if !adapters::user_hooks() {
        return shown;
    }
    let mut had = HashSet::new();
    for Plugin {
        label,
        id,
        key,
        root,
        manifest,
        begins_on,
    } in all(data)
    {
        // An agent's first account with it says what's inside.
        if !had.insert((label, key.clone())) {
            continue;
        }
        let m = read(&root.join(manifest));
        let name = library::plugin_name(&id);
        let key = format!("plugin:{key}");
        let at = shown.iter().position(|p| p["key"] == *key);
        let at = at.unwrap_or_else(|| {
            let word = library::plugin_word(&words, &key["plugin:".len()..]);
            let is = word.cloned().unwrap_or_else(everywhere);
            shown.push(
                json!({"key": key, "name": name, "description": "", "word": word,
                "on": is["on"], "scope": is["scope"], "agents": [], "skills": [], "hooks": []}),
            );
            shown.len() - 1
        });
        let p = &mut shown[at];
        if str(&p["description"]).is_empty() {
            p["description"] = str(&m["description"]).into();
        }
        let maker = m["author"]["name"].as_str().or(m["author"].as_str());
        let (title, short) = (
            &m["interface"]["displayName"],
            &m["interface"]["shortDescription"],
        );
        for (field, said) in [
            ("maker", maker),
            ("version", m["version"].as_str()),
            ("title", title.as_str()),
            ("short", short.as_str()),
        ] {
            if p[field].is_null() {
                p[field] = said.into();
            }
        }
        push(&mut p["agents"], label.into());
        for (skill, text) in skills(&root) {
            let had =
                (p["skills"].as_array()).is_some_and(|s| s.iter().any(|k| k["name"] == *skill));
            if !had {
                let line = library::described(&text);
                push(&mut p["skills"], json!({"name": skill, "line": line}));
            }
        }
        for (event, command) in hooks(&root, &m) {
            let hook = json!({"agent": label, "event": event, "command": command,
                "everywhere": begins_on == Some(&*event)});
            push(&mut p["hooks"], hook);
        }
    }
    shown.sort_by(|a, b| str(&a["name"]).cmp(str(&b["name"])));
    shown
}

fn push(list: &mut Value, one: Value) {
    if let Some(list) = list.as_array_mut().filter(|l| !l.contains(&one)) {
        list.push(one);
    }
}

/// Its skills' texts, as View reads them; none of a plugin no agent has.
pub(super) fn files(data: &Path, key: &str) -> Vec<Value> {
    let mut files: Vec<Value> = vec![];
    for Plugin { root, .. } in all(data).iter().filter(|p| p.key == key) {
        for (skill, text) in skills(root) {
            if !files.iter().any(|f| f["name"] == *skill) {
                let path = root.join("skills").join(&skill).join("SKILL.md");
                files.push(json!({"name": skill, "path": path, "text": text, "own": false}));
            }
        }
    }
    files
}

/// Each skill folder's name and its SKILL.md.
fn skills(root: &Path) -> Vec<(String, String)> {
    let mut all: Vec<_> = (std::fs::read_dir(root.join("skills")).into_iter().flatten())
        .flatten()
        .filter_map(|e| {
            let text = std::fs::read_to_string(e.path().join("SKILL.md")).ok()?;
            Some((e.file_name().to_string_lossy().into_owned(), text))
        })
        .collect();
    all.sort();
    all
}

/// What it runs by itself, each with when: the files agents read hooks from, and those its
/// manifest names or holds.
fn hooks(root: &Path, manifest: &Value) -> Vec<(String, String)> {
    let mut files = vec![
        read(&root.join("hooks/hooks.json")),
        read(&root.join("hooks.json")),
    ];
    let named = match &manifest["hooks"] {
        Value::Array(all) => all.clone(),
        one => vec![one.clone()],
    };
    files.extend(named.into_iter().map(|n| match n.as_str() {
        Some(file) => read(&root.join(file)),
        None => n,
    }));
    let mut all = vec![];
    files.iter().for_each(|f| events(f, &mut all));
    all
}

/// The commands under each event of a hooks file, however its agent nests them: events alone,
/// under `hooks`, or under a name.
fn events(v: &Value, all: &mut Vec<(String, String)>) {
    for (key, inside) in v.as_object().into_iter().flatten() {
        let Some(list) = inside.as_array() else {
            events(inside, all);
            continue;
        };
        for each in list {
            let group = each["hooks"].as_array().cloned();
            for h in group.unwrap_or_else(|| vec![each.clone()]) {
                if let Some(command) = h["command"].as_str().or(h["tool"].as_str()) {
                    all.push((key.clone(), command.into()));
                }
            }
        }
    }
}

fn read(path: &Path) -> Value {
    serde_json::from_slice(&std::fs::read(path).unwrap_or_default()).unwrap_or_default()
}

/// The key of the plugin the agent of this label has a server from, by its `source`, a file or a
/// plugin; None for one the user has by itself.
pub(super) fn of(label: &str, source: &Value, plugins: &[Plugin]) -> Option<String> {
    let here = |p: &&Plugin| match str(source).strip_prefix("plugin ") {
        Some(id) => p.label == label && p.id == id,
        None => Path::new(str(source)).starts_with(&p.root),
    };
    Some(plugins.iter().find(here)?.key.clone())
}

/// Which of agent `a`'s `own` servers are held off in this place: a plugin's by the user's word on
/// that maker's plugin, as another's may bring one of the same name; any other as the library says.
pub(crate) fn off(
    data: &Path,
    at: library::Place,
    a: &dyn adapters::Adapter,
    own: &[Value],
) -> impl Fn(&Value) -> bool + use<> {
    let (label, plugins) = (a.label(), had(data, a));
    let held: BTreeMap<String, bool> = (library::plugins(data).unwrap_or_default().into_iter())
        .map(|(key, is)| (key, !library::on(&is, at)))
        .collect();
    let names = library::own_off(data, at, own);
    // Those turned off or removed by themselves, whatever their plugin's own switch says.
    let gone = library::removed(data);
    let mut alone = library::saved_items(data).unwrap_or_default();
    alone.retain(|i| {
        i["kind"] == "server" && (i["off"] == true || gone.iter().any(|k| i["key"] == **k))
    });
    move |s| {
        let key = of(label, &s["source"], &plugins);
        if key.is_some() && !adapters::user_hooks() {
            return true;
        }
        match key.and_then(|key| library::plugin_word(&held, &key)) {
            Some(held) => *held || alone.iter().any(|i| library::same(s, i)),
            None => names.iter().any(|n| s["name"] == n.as_str()),
        }
    }
}
