//! The plugins the agents have on this computer: each one the user's to switch whole, for every
//! agent and account, with the skills, servers and hooks inside it.

use super::{profiles, scope_of, str};
use brigadier_core::{adapters, library};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use std::io;
use std::path::{Path, PathBuf};

/// A plugin an agent has: the agent's label, the plugin's id there, its key, folder and manifest.
pub(super) struct Plugin {
    label: &'static str,
    id: String,
    key: String,
    root: PathBuf,
    manifest: &'static str,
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
                }),
        );
    }
    all
}

/// A plugin's switch and scope: the user's word, else on everywhere.
fn chosen(words: &BTreeMap<String, Value>, key: &str) -> Value {
    let everywhere = || json!({"on": true, "scope": {"all": true}});
    (library::plugin_word(words, key).cloned()).unwrap_or_else(everywhere)
}

/// What the page shows of them, one maker's of a name once for all the agents that have it; none
/// while the user's own plugins are off (Settings › Behavior), as no launch loads one.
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
            let is = chosen(&words, &key["plugin:".len()..]);
            shown.push(json!({"key": key, "name": name, "description": "",
                "on": is["on"], "scope": is["scope"], "agents": [], "skills": [], "hooks": []}));
            shown.len() - 1
        });
        let p = &mut shown[at];
        if str(&p["description"]).is_empty() {
            p["description"] = str(&m["description"]).into();
        }
        let maker = m["author"]["name"].as_str().or(m["author"].as_str());
        for (field, said) in [("maker", maker), ("version", m["version"].as_str())] {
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
            let hook = json!({"agent": label, "event": event, "command": command});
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

/// Which of agent `a`'s `own` servers are held off for `project`: a plugin's by the user's word on
/// that maker's plugin, as another's may bring one of the same name; any other as the library says.
pub(crate) fn off(
    data: &Path,
    project: Option<&str>,
    a: &dyn adapters::Adapter,
    own: &[Value],
) -> impl Fn(&Value) -> bool + use<> {
    let (label, plugins) = (a.label(), had(data, a));
    let words = library::plugins(data).unwrap_or_default();
    let names = library::own_off(data, project, own);
    let project = project.map(String::from);
    move |s| {
        let key = of(label, &s["source"], &plugins);
        if key.is_some() && !adapters::user_hooks() {
            return true;
        }
        match key.and_then(|key| library::plugin_word(&words, &key)) {
            Some(is) => !library::on(is, project.as_deref()),
            None => names.iter().any(|n| s["name"] == n.as_str()),
        }
    }
}

/// `set plugin:<key>`: one switch for all that's inside it.
pub(super) fn set(data: &Path, key: &str, v: &Value) -> io::Result<()> {
    let all = all(data);
    if !all.iter().any(|p| p.key == key) {
        return Err(super::refuse("That plugin is no longer on this computer."));
    }
    let mut words = library::plugins(data)?;
    let mut is = chosen(&words, key);
    if let Some(on) = v["on"].as_bool() {
        is["on"] = on.into();
    }
    if !v["scope"].is_null() {
        is["scope"] = scope_of(&v["scope"])?;
    }
    // Another maker's of its name says its own too, so a skill known by name alone goes by both.
    let name = library::plugin_name(key);
    for p in all.iter().filter(|p| library::plugin_name(&p.id) == name) {
        let own = chosen(&words, &p.key);
        words.entry(p.key.clone()).or_insert(own);
    }
    words.insert(key.into(), is);
    library::save_plugins(data, &words)
}
