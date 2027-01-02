//! The user's own permission rules, as a session's agy folder has them: their account's, with the
//! main login's for an account added in Brigadier, less every allow for all of its kind.
//! (antigravity.google/docs/permissions)

use super::control::own;
use super::worker::{json_file, unlink};
use crate::Run;
use crate::adapters::{cli_home, setup::setup_home};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

/// The homes whose rules count: the account's own, then the main login's for one added in Brigadier.
/// A linked profile keeps to its own.
fn homes(spec: &Run) -> Vec<PathBuf> {
    let mut homes = vec![cli_home(spec, ".gemini", ""), setup_home(spec, ".gemini")];
    homes.dedup();
    homes
}

/// Adds `more`'s rules to `mine`.
fn add(mine: &mut Value, more: &Value, keys: &[&str]) {
    for key in keys {
        let Some(more) = more[key].as_array().filter(|m| !m.is_empty()) else {
            continue;
        };
        if !mine.is_object() {
            *mine = json!({});
        }
        let mut all = mine[key].as_array().cloned().unwrap_or_default();
        for rule in more {
            if !all.contains(rule) {
                all.push(rule.clone());
            }
        }
        mine[key] = all.into();
    }
}

const ALL: [&str; 3] = ["allow", "ask", "deny"];
const HOLDS: [&str; 2] = ["ask", "deny"];

/// One of agy's files, its rules under `key` however it spells that: one that can't be read or parsed
/// is the error, never quietly none.
fn object(path: &Path, key: &str) -> Result<Value, String> {
    let mut value = match json_file(path)? {
        Value::Null => json!({}),
        value => value,
    };
    let Some(o) = value.as_object_mut() else {
        return Err(format!(
            "Antigravity expected a JSON object in {}",
            path.display()
        ));
    };
    let same = |k: &String| k != key && k.replace('_', "").eq_ignore_ascii_case(key);
    for other in o.keys().filter(|k| same(k)).cloned().collect::<Vec<_>>() {
        let rules = value[&other].take();
        add(&mut value[key], &rules, &ALL);
        value.as_object_mut().map(|o| o.remove(&other));
    }
    Ok(value)
}

/// The first of these files, with the others' rules under `key`.
fn joined(files: Vec<Value>, key: &str) -> Option<Value> {
    files.into_iter().reduce(|mut mine, other| {
        if other[key].is_object() {
            add(&mut mine[key], &other[key], &ALL);
        }
        mine
    })
}

/// The account's `settings.json`, with the rules of each one agy could read at its homes, and their
/// `config.json`s as one.
fn read(homes: &[PathBuf]) -> Result<[Option<Value>; 2], String> {
    let is = |p: &PathBuf| p.is_file();
    let mine = own(&homes[0], "settings.json");
    // None of its own: the others' rules alone, never the main login's model or trusted folders.
    let first = mine.map_or(Ok(json!({})), |p| object(&p, "permissions"))?;
    let all = homes
        .iter()
        .flat_map(|h| ["antigravity-acp", "antigravity-cli"].map(|a| h.join(a)));
    let rest = (all.map(|a| a.join("settings.json")).filter(is)).map(|p| object(&p, "permissions"));
    let settings: Result<Vec<_>, _> = [Ok(first)].into_iter().chain(rest).collect();
    let config = homes.iter().map(|h| h.join("config/config.json"));
    let config = config
        .filter(is)
        .map(|p| object(&p, "globalPermissionGrants"));
    let config: Result<Vec<_>, _> = config.collect();
    Ok([
        joined(settings?, "permissions"),
        joined(config?, "globalPermissionGrants"),
    ])
}

/// The user's `settings.json` and `config.json`, with the rules every chat's copies keep.
pub(super) fn rules(spec: &Run) -> Result<[Value; 2], String> {
    let mut both = read(&homes(spec))?.map(Option::unwrap_or_default);
    both.iter_mut().for_each(unlifted);
    Ok(both)
}

/// Writes the session's `config.json` and `projects` into `config`, made afresh at each start, so none
/// is left from the account before a switch's, and gives the settings its `settings.json` starts from.
/// agy puts these files' grants and policies before its settings.json's: one that allows anything holds
/// every ask and deny of the other files too, or its allow could win over them.
pub(super) fn write(spec: &Run, config: &Path) -> Result<Value, String> {
    let made = |p: &Path, r: std::io::Result<()>| {
        r.map_err(|e| format!("Antigravity couldn't set up {}: {e}", p.display()))
    };
    let projects = config.join("projects");
    // An older start's link must be gone first, or the copies would land in the account's own folder.
    match unlink(&projects).or_else(|_| std::fs::remove_dir_all(&projects)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => made(&projects, Err(e))?,
        _ => {}
    }
    made(&projects, std::fs::create_dir_all(&projects))?;
    let homes = homes(spec);
    let [settings, global] = read(&homes)?;
    let settings = settings.unwrap_or_default();
    let mut holds = json!({});
    add(&mut holds, &settings["permissions"], &HOLDS);
    if let Some(global) = &global {
        add(&mut holds, &global["globalPermissionGrants"], &HOLDS);
    }
    let save = |mut value: Value, key: &str, to: &Path| {
        unlifted(&mut value);
        if value[key]["allow"]
            .as_array()
            .is_some_and(|a| !a.is_empty())
        {
            add(&mut value[key], &holds, &HOLDS);
        }
        made(to, crate::write_atomic(to, value.to_string().as_bytes()))
    };
    let shared = config.join("config.json");
    match global {
        Some(global) => save(global, "globalPermissionGrants", &shared)?,
        None => drop(unlink(&shared)),
    }
    let dirs: Vec<_> = homes.iter().map(|h| h.join("config/projects")).collect();
    let names: BTreeSet<_> = (dirs.iter().filter_map(|d| std::fs::read_dir(d).ok()))
        .flat_map(|dir| dir.flatten().map(|e| e.file_name()))
        .collect();
    for name in names {
        let files = dirs.iter().map(|d| d.join(&name)).filter(|p| p.is_file());
        // One agy can't read either lifts nothing, and is no reason to hold the chat up.
        let files = files.filter_map(|p| object(&p, "permissionGrants").ok());
        if let Some(project) = joined(files.collect(), "permissionGrants") {
            save(project, "permissionGrants", &projects.join(&name))?;
        }
    }
    Ok(settings)
}

/// Takes out what makes agy run any step without asking, wherever it is in one of its files: the
/// policies that proceed, its sandbox among them, which is there to run commands unasked, and an
/// allow rule for everything of its kind, as `command(*)`. The user's other rules stay.
pub(super) fn unlifted(v: &mut Value) {
    const LIFTS: [&str; 7] = [
        "allowedcommands",
        "autoexecutionpolicy",
        "browserjsexecutionpolicy",
        "enableterminalsandbox",
        "permissionpreset",
        "sandboxmode",
        "toolpermission",
    ];
    match v {
        Value::Object(o) => {
            // Its files name a key either way: `allowedCommands` or `allowed_commands`.
            o.retain(|k, v| match k.replace('_', "").to_lowercase().as_str() {
                "allow" => (v.as_array_mut())
                    .map(|a| a.retain(|r| !everything(r)))
                    .is_some(),
                k => !LIFTS.contains(&k),
            });
            o.values_mut().for_each(unlifted);
        }
        Value::Array(a) => a.iter_mut().for_each(unlifted),
        _ => {}
    }
}

/// Commands no rule of the user's would mean: a regex that matches one matches about any. None is a
/// script, by its ending or its folder, as a rule for the user's own scripts is a narrow one.
const MADE_UP: [&str; 8] = [
    "qz",
    "qzx",
    "vexilqua",
    "qzx vexil",
    "qzx vexil qua jyxo",
    "Qz7-x_v.y --vexil=qua /qua/x.y 12",
    "/qzx/vexil qua",
    r"C:\qzx\vexil.exe qua",
];

/// Whether an allow rule names everything of its kind, or nothing that can be read: `*`, a root
/// folder however it's spelled, or a regex that matches whatever it's given.
fn everything(rule: &Value) -> bool {
    let rule = rule.as_str().and_then(|r| r.trim().strip_suffix(')'));
    let Some((kind, what)) = rule.and_then(|r| r.split_once('(')) else {
        return true;
    };
    let what = what.trim();
    if what.starts_with("regex:") {
        return MADE_UP.iter().any(|line| {
            let words: Vec<_> = line.split(' ').map(String::from).collect();
            covers(what, &words, false).unwrap_or(true)
        });
    }
    let what = what.replace('\\', "/").to_lowercase();
    let root = r"^(file:(//localhost)?|https?:|\*:)?[/.~?*\s]*([a-z]:)?[/.~?*\s]*$";
    regex::Regex::new(root).is_ok_and(|root| root.is_match(&what))
        // `/tmp/..` is a root too.
        || (kind.contains("_file") && what.split('/').any(|part| part == ".."))
}

/// Whether a command rule's target covers the command of these words: by its first words, or, by a
/// `regex:`, its first words each by one of the regex's, or the whole line at once. `whole`: only by
/// the whole line. None when it's a regex that can't be read.
pub(super) fn covers(target: &str, words: &[String], whole: bool) -> Option<bool> {
    let Some(regex) = target.strip_prefix("regex:") else {
        let named: Vec<&str> = target.split_whitespace().collect();
        let fits = match whole {
            true => named.len() == words.len(),
            false => !named.is_empty() && named.len() <= words.len(),
        };
        return Some(named.concat() == "*" || fits && named.iter().zip(words).all(|(n, w)| n == w));
    };
    let read = |p: &str| regex::Regex::new(&format!("^(?s:{p})$")).ok();
    let line = read(regex.trim()).map(|p| p.is_match(&words.join(" ")));
    if whole {
        return line;
    }
    let each: Option<Vec<_>> = regex.split_whitespace().map(read).collect();
    let each = each.map(|each| {
        each.is_empty()
            || each.len() <= words.len() && each.iter().zip(words).all(|(p, w)| p.is_match(w))
    });
    // Either one is enough, and one that reads is an answer: None < Some(false) < Some(true).
    line.max(each)
}
