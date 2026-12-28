//! The plugins the agents have on this computer: each one the user's to switch whole, for every
//! agent and account, with the skills, servers and hooks inside it.

use super::{profiles, scope_of, str};
use brigadier_core::{adapters, library};
use serde_json::{Map, Value, json};
use std::io;
use std::path::{Path, PathBuf};

/// Each plugin of each agent's every account: the agent's label, its name, folder and manifest.
/// None while the user's own plugins are off (Settings › Behavior), as no launch loads one.
fn all(data: &Path) -> Vec<(&'static str, String, PathBuf, &'static str)> {
    let mut all = vec![];
    if !adapters::user_hooks() {
        return all;
    }
    for a in crate::setup::available() {
        for (_, _, spec) in profiles::of(data, a) {
            for (id, root, manifest) in a.plugins(&spec) {
                let name = library::plugin_name(&id).to_string();
                if !all
                    .iter()
                    .any(|(label, n, ..)| *label == a.label() && *n == name)
                {
                    all.push((a.label(), name, root, manifest));
                }
            }
        }
    }
    all
}

/// A plugin's switch and scope: the user's word, else on everywhere.
fn chosen(words: &Map<String, Value>, name: &str) -> Value {
    let everywhere = || json!({"on": true, "scope": {"all": true}});
    words.get(name).cloned().unwrap_or_else(everywhere)
}

/// What the page shows of them, one of a name for all the agents that have it.
pub(super) fn page(data: &Path) -> Vec<Value> {
    let words = library::plugins(data).unwrap_or_default();
    let mut shown: Vec<Value> = vec![];
    for (label, name, root, manifest) in all(data) {
        let m = read(&root.join(manifest));
        let at = shown.iter().position(|p| p["name"] == *name);
        let at = at.unwrap_or_else(|| {
            let is = chosen(&words, &name);
            shown.push(
                json!({"key": format!("plugin:{name}"), "name": name, "description": "",
                "on": is["on"], "scope": is["scope"], "agents": [], "skills": [], "hooks": []}),
            );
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
pub(super) fn files(data: &Path, name: &str) -> Vec<Value> {
    let mut files: Vec<Value> = vec![];
    for (_, _, root, _) in all(data).iter().filter(|(_, n, ..)| n == name) {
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

/// The plugin each of a found server's `sources` is from; None where the user has it by itself too.
pub(super) fn of(sources: &Value, roots: &[PathBuf]) -> Option<String> {
    let names: Option<Vec<String>> = (sources.as_object()?.values())
        .map(|s| match str(s).strip_prefix("plugin ") {
            Some(id) => Some(library::plugin_name(id).to_string()),
            None => {
                let root = roots.iter().find(|r| Path::new(str(s)).starts_with(r))?;
                Some(root.file_name()?.to_string_lossy().into_owned())
            }
        })
        .collect();
    names?.into_iter().next()
}

/// The folders of every plugin the agents have.
pub(super) fn roots(data: &Path) -> Vec<PathBuf> {
    all(data).into_iter().map(|(_, _, root, _)| root).collect()
}

/// The user's word on a plugin onto the servers inside it, which reach agents by their own.
pub(super) fn follow(data: &Path, items: &mut [Value]) -> io::Result<()> {
    if !adapters::user_hooks() {
        return Ok(());
    }
    let words = library::plugins(data)?;
    for i in items.iter_mut().filter(|i| i["found"].is_array()) {
        if let Some(is) = i["plugin"].as_str().and_then(|p| words.get(p)) {
            (i["on"], i["scope"]) = (is["on"].clone(), is["scope"].clone());
        }
    }
    Ok(())
}

/// `set plugin:<name>`: one switch for all that's inside it.
pub(super) fn set(data: &Path, name: &str, v: &Value) -> io::Result<()> {
    if !all(data).iter().any(|(_, n, ..)| n == name) {
        return Err(super::refuse("That plugin is no longer on this computer."));
    }
    let mut words = library::plugins(data)?;
    let mut items = library::saved_items(data)?;
    let mut is = chosen(&words, name);
    if let Some(on) = v["on"].as_bool() {
        is["on"] = on.into();
    }
    if !v["scope"].is_null() {
        is["scope"] = scope_of(&v["scope"])?;
    }
    words.insert(name.into(), is);
    library::save_plugins(data, &words)?;
    follow(data, &mut items)?;
    library::save(data, &items)
}
