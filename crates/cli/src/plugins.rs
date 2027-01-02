//! `plugins [add '<json>' | install <id> '<scope>' [client_id] ['<agents>'] | sync | ask | set <key> '<json>' |
//! remove|restore <key> [part] | show|reveal <key> | signin|wait|cancel|signout <key> | browse server|skill <query>]`:
//! Add-ons [D2043, D2046]. Each prints the add-ons, the library's items, what the agents have on this machine among them
//! [D721], and the projects; `signin` its URL, `browse` what it found. A key is an add-on's (`addon:<id>`) or, for the
//! phone, one of its items' or plugins'.

mod addons;
mod brought;
pub(crate) use brought::off;
mod browse;
pub(crate) mod catalog;
pub(crate) use catalog::{label, mark};
mod found;
mod profiles;
pub use profiles::servers;
mod view;

use brigadier_core::library::{self, secrets};
use brigadier_core::projects;
use serde_json::{Map, Value, json};
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;

/// One change of the library at a time.
static LOCK: Mutex<()> = Mutex::new(());

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let arg = |i: usize| args.get(i).map(String::as_str).unwrap_or("");
    let json = |i: usize| {
        serde_json::from_str::<Value>(arg(i)).map_err(|e| io::Error::other(format!("plugins: {e}")))
    };
    // A sign-in is the daemon's, outside the library's lock: `wait` waits on a browser.
    if let verb @ ("signin" | "wait" | "cancel" | "signout") = arg(1) {
        let r = crate::signin::run(data, &[verb, arg(2)]);
        return Ok(match (verb, r["ok"] == true) {
            ("signin", _) | (_, false) => r,
            _ => list(data),
        });
    }
    // A search reaches the internet, outside the library's lock [D434].
    if arg(1) == "browse" {
        return browse::run(data, arg(2), &args[3.min(args.len())..].join(" "));
    }
    match arg(1) {
        "show" => return view::show(data, arg(2)),
        "reveal" => return view::reveal(data, arg(2)),
        // After `sync`, outside the lock: the page waits on this, not the changes behind it [D721].
        "ask" => {
            found::ask(data);
            return Ok(list(data));
        }
        _ => {}
    }
    let _one = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if !matches!(arg(1), "" | "sync") {
        crate::signin::DENIED.store(false, std::sync::atomic::Ordering::SeqCst);
    }
    match arg(1) {
        "" => {}
        // The page shows the library first, then asks for this [D721].
        "sync" => found::sync(data)?,
        verb @ ("add" | "install") => {
            let added = match verb {
                "add" => add(data, json(2)?),
                _ => {
                    let agents = if arg(5).is_empty() {
                        Value::Null
                    } else {
                        json(5)?
                    };
                    catalog::install(data, arg(2), json(3)?, arg(4), agents)
                }
            };
            let _ = std::fs::remove_dir_all(browse::incoming(data));
            let mut page = list(data);
            page["added"] = added?.into();
            return Ok(page);
        }
        "set" => set(data, arg(2), json(3)?)?,
        "remove" => {
            remove(data, arg(2), arg(3))?;
            // Once Undo is over; one this misses ends at the next `sync`.
            let data = data.to_path_buf();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(addons::UNDO_MS));
                addons::purge(&data);
            });
        }
        "restore" => addons::restore(data, arg(2), arg(3))?,
        _ => {
            return Err(io::Error::other(
                "usage: brigadier plugins [add '<json>' | install <id> '<scope>' [client_id] ['<agents>'] | sync | ask | set <key> '<json>' | remove|restore <key> [part] | show|reveal <key> | signin|wait|cancel|signout <key> | browse server|skill <query>]",
            ));
        }
    }
    Ok(list(data))
}

/// What the agents have, into the library as a new session starts [D721]: in the background, so
/// the session starts at once with what's installed already.
pub fn sync(data: &Path) {
    let data = data.to_path_buf();
    std::thread::spawn(move || {
        addons::purge(&data);
        {
            let _one = LOCK.lock().unwrap_or_else(|e| e.into_inner());
            // A failure leaves the library as it was.
            let _ = found::sync(&data);
        }
        found::ask(&data);
    });
}

/// The same as the `/` menu asks for its list, at once: one added since shows in that list. While
/// the library is being changed the menu doesn't wait, and shows it as it is.
pub fn sync_now(data: &Path) {
    if let Ok(_one) = LOCK.try_lock() {
        let _ = found::sync(data);
    }
    let data = data.to_path_buf();
    std::thread::spawn(move || found::ask(&data));
}

/// A project's folders its own are read from: its folder, and a folder of repositories' each
/// repository too, where the agents keep a repository's own [D494, D669].
fn folders_of(p: &projects::Project) -> Vec<PathBuf> {
    let top = PathBuf::from(&p.folder);
    let repos = match p.kind == brigadier_core::folder::KIND {
        true => brigadier_core::folder::repos(&top),
        false => vec![],
    };
    let inside: Vec<PathBuf> = repos.iter().map(|r| top.join(r)).collect();
    [top].into_iter().chain(inside).collect()
}

fn str(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}

fn list(data: &Path) -> Value {
    let items = addons::items(data);
    let all = projects::list(data).unwrap_or_default();
    let agents: Vec<_> = crate::setup::available().into_iter().collect();
    let projects: Vec<Value> = (all.iter())
        .map(|p| json!({"id": p.id, "name": p.name}))
        .collect();
    // A project's folder is read only once trusted, as the "/" menu's [D2098].
    let folders: Vec<PathBuf> = (all.iter())
        .filter(|p| p.trusted == Some(true))
        .flat_map(folders_of)
        .collect();
    // Each agent's own copies at home, or in a project's folder [D2098].
    let mut own: Vec<Value> = vec![];
    for a in &agents {
        for f in folders.iter().map(|f| Some(f.as_path())).chain([None]) {
            let skills = a.fixed_commands(f, None).into_iter();
            own.extend(skills.filter(|k| k["kind"] == "skill"));
        }
    }
    let shown: Vec<Value> = (items.iter())
        .map(|i| {
            let detail = match i["kind"] == "skill" {
                true => json!(library::skill_dir(data, i)),
                false => library::shown(i).into(),
            };
            // The user's own folders of it, which Remove leaves as they are.
            let mut own_folders: Vec<&Path> = (own.iter())
                .filter(|k| i["kind"] == "skill" && found::is(k, str(&i["name"])))
                .flat_map(|k| [&k["path"]].into_iter().chain(k["also"].as_array().into_iter().flatten()))
                .filter_map(|p| Path::new(str(p)).parent())
                .collect();
            let added = i["added_from"].as_str().map(Path::new);
            own_folders.extend(added.filter(|f| f.join("SKILL.md").is_file()));
            own_folders.sort();
            own_folders.dedup();
            let key = str(&i["key"]);
            let ours = i["sign_in"] == "brigadier";
            let on = i["on"] == true && i["off"] != true && i["removed"] != true;
            let status = match ours {
                true if !on => json!("off"),
                true => crate::signin::status(data, key).into(),
                false => Value::Null,
            };
            let signed_in = ours.then(|| crate::signin::signed_in(data, key));
            let icon = i["icon"].as_str().and_then(|k| browse::icon_data(data, k));
            json!({"key": i["key"], "kind": i["kind"], "name": i["name"], "description": str(&i["description"]),
                "detail": detail, "on": on, "removed": i["removed"], "scope": i["scope"], "status": status,
                "sign_in": i.get("sign_in"), "signed_in": signed_in, "agents": agents.iter().map(|a| a.label()).collect::<Vec<_>>(),
                "catalog": catalog::id(i), "icon": icon, "with": i.get("with"), "set": i.get("set"), "plugin": i["plugin"].as_str().map(|key| format!("plugin:{key}")), "from": i.get("from"), "found": i.get("found"), "repo": found::repo(i), "folders": own_folders})
        })
        .collect();
    let agents: Vec<Value> = (agents.iter())
        .map(|a| json!({"id": a.name(), "name": a.label()}))
        .collect();
    let plugins = brought::page(data);
    let addons = addons::page(&plugins, &items, &shown, &agents);
    // The phone's two lists, and the catalog, are of what's there.
    let here = |all: Vec<Value>| -> Vec<Value> {
        let gone = |v: &Value| v["removed"] == true || v["word"]["removed"] == true;
        all.into_iter().filter(|v| !gone(v)).collect()
    };
    let mut catalog = catalog::page(&here(items));
    // One the user has at another address is here too.
    for e in catalog["entries"].as_array_mut().into_iter().flatten() {
        let has = (addons.iter()).find(|a| a["catalog"] == e["id"] && a["removed"] != true);
        if let Some(a) = has.filter(|_| e["installed"].is_null()) {
            let mut parts = a["parts"].as_array().into_iter().flatten();
            let item = parts.find(|p| p["removed"] != true && p["item"].is_string());
            e["installed"] = item.map_or(a["key"].clone(), |p| p["item"].clone());
        }
    }
    json!({"ok": true, "addons": addons, "agents": agents, "items": here(shown), "projects": projects,
        "plugins": here(plugins), "catalog": catalog})
}

fn refuse(why: &str) -> io::Error {
    io::Error::other(why.to_string())
}

/// A name every agent's config takes as a key, and the thread splits back out [D176].
fn plain(name: &str) -> io::Result<()> {
    let ok = |c: char| c.is_ascii_alphanumeric() || c == '-';
    match !name.is_empty() && name.len() <= 64 && !name.starts_with('-') && name.chars().all(ok) {
        true => Ok(()),
        false => Err(refuse(&format!(
            "{name:?} can't be a name: use letters, digits and dashes."
        ))),
    }
}

/// Every skill a repo holds, kept together as one that came `with` it; those the library has by
/// name stay as they are. Answers the first one's key.
fn add_all(data: &Path, source: &str, v: &Value) -> io::Result<String> {
    let mut first = None;
    let held = held(data)?;
    for folder in browse::fetch(data, source, &[], v)? {
        let name = folder.file_name().unwrap_or_default().to_string_lossy();
        if !held
            .iter()
            .any(|i| i["kind"] == "skill" && i["name"] == *name)
        {
            let one = json!({"kind": "skill", "folder": folder, "with": source, "on": v["on"], "scope": v["scope"], "agents": v["agents"]});
            let key = add(data, one)?;
            first.get_or_insert(key);
        }
    }
    first.ok_or_else(|| refuse("The library already has every skill in that repo."))
}

/// `{kind: "skill", folder}`, or with only `source` every skill there; `{kind: "skill", source, skill}` from Browse, its folder fetched from GitHub first;
/// `{kind: "server", name, url, client_id?}`; `{kind: "server", name, command, args, env}`, its
/// command shown in the install dialog first. An install is on where picked, `scope` [D571 D727],
/// all projects without one, for `agents`, every one without; `on: false` keeps it off. Answers the new item's key.
fn add(data: &Path, mut v: Value) -> io::Result<String> {
    let (on, scope) = (v["on"] != false, v["scope"].clone());
    let agents = addons::agents_of(&v["agents"])?;
    let icon_key = v["icon_key"]
        .as_str()
        .filter(|k| browse::icon_data(data, k).is_some())
        .map(String::from);
    if let Some(source) = v["source"].as_str() {
        let Some(skill) = v["skill"].as_str() else {
            return add_all(data, source, &v);
        };
        let folder = browse::fetch(data, source, &[skill], &v)?.remove(0);
        v = json!({"kind": "skill", "folder": folder});
    }
    // A path as typed: `~/` is home, and a program there is a server to run.
    if let Some(rest) = v["folder"].as_str().and_then(|f| f.strip_prefix("~/")) {
        v["folder"] = json!(brigadier_frames::system::home_path(rest));
    }
    let at = str(&v["folder"]).to_string();
    if !at.is_empty() && Path::new(&at).is_file() {
        let name = Path::new(&at).file_stem().unwrap_or_default();
        v = json!({"kind": "server", "name": library::key_name(&name.to_string_lossy()), "command": at});
    }
    let mut items = library::saved_items(data)?;
    let gone = library::saved_removed(data)?;
    let skill = v["kind"] == "skill";
    let name = match skill {
        true => Path::new(str(&v["folder"]))
            .file_name()
            .map(|n| library::key_name(&n.to_string_lossy())),
        false => v["name"].as_str().map(String::from),
    };
    let name = name.unwrap_or_default();
    plain(&name)?;
    let key = format!("{}:{name}", if skill { "skill" } else { "server" });
    if held(data)?.iter().any(|i| i["key"] == *key) {
        return Err(refuse(&format!("The library already has {name}.")));
    }
    // One removed before gives way to this one, with the keys it had.
    if items.iter().any(|i| i["key"] == *key) {
        forget(data, &key, &name)?;
        items.retain(|i| i["key"] != *key);
    }
    let mut item = json!({"key": key, "kind": if skill { "skill" } else { "server" }, "name": name,
        "on": on, "scope": {"all": true}});
    // The catalog's service a skill came with [D572].
    if let Some(with) = v["with"].as_str() {
        item["with"] = with.into();
    }
    if let Some(icon) = icon_key {
        item["icon"] = icon.into();
    }
    if !scope.is_null() {
        item["scope"] = scope_of(&scope)?;
    }
    if !agents.is_null() {
        item["agents"] = agents;
    }
    if skill {
        // A linked skill's own folder, so the copy outlives the link.
        let from = brigadier_frames::canonical(str(&v["folder"]))
            .map_err(|_| refuse("That folder has no SKILL.md."))?;
        let text = std::fs::read_to_string(from.join("SKILL.md"))
            .map_err(|_| refuse("That folder has no SKILL.md."))?;
        item["description"] = library::described(&text).into();
        // The user's folder it's copied from; one fetched from Browse isn't theirs.
        if !Path::new(str(&v["folder"])).starts_with(browse::incoming(data)) {
            item["added_from"] = v["folder"].clone();
        }
        let to = library::dir(data).join("skills");
        std::fs::create_dir_all(&to)?;
        // An earlier add's leftover, never listed.
        let _ = std::fs::remove_dir_all(to.join(&name));
        let to = to.join(&name);
        let copied = match cfg!(windows) {
            true => brigadier_core::os::copy_dir(&from, &to).is_ok(),
            false => (Command::new("/bin/cp").arg("-R").args([&from, &to]))
                .status()?
                .success(),
        };
        if !copied {
            return Err(refuse(&format!("Couldn't copy {}.", from.display())));
        }
    } else if let Some(url) = v["url"].as_str() {
        item["url"] = url.into();
        // An API key's header: its value to the Keychain item, only its name here. A server given
        // one isn't asked how it signs in.
        let headers: Map<String, Value> = v["headers"].as_object().cloned().unwrap_or_default();
        // A public client id, for a server that won't let Brigadier register itself [D578].
        let client = v["client_id"].as_str().filter(|c| !c.trim().is_empty());
        if let Some(id) = client {
            item["client_id"] = id.trim().into();
        }
        if headers.is_empty() {
            item["sign_in"] = crate::signin::kind(url, client.is_some())
                .map_err(|e| refuse(&e))?
                .into();
        }
        item["headers"] = headers.keys().cloned().collect::<Vec<_>>().into();
        if !headers.is_empty() {
            secrets::update(data, |p| {
                p.insert(key.clone(), json!({ "headers": headers }));
            })?;
        }
    } else {
        let command = v["command"].as_str().filter(|c| !c.trim().is_empty());
        item["command"] = command
            .ok_or_else(|| refuse("A server needs a URL or a command."))?
            .into();
        item["args"] = v["args"].as_array().cloned().unwrap_or_default().into();
        // Every value goes to the Keychain item, only its name here.
        let env: Map<String, Value> = v["env"].as_object().cloned().unwrap_or_default();
        item["secrets"] = env.keys().cloned().collect::<Vec<_>>().into();
        if !env.is_empty() {
            secrets::update(data, |p| {
                p.insert(key.clone(), json!({ "env": env }));
            })?;
        }
    }
    items.push(item);
    // Added again, it's no longer removed; a failure leaves nothing added and it still removed.
    let left: Vec<String> = gone.iter().filter(|k| **k != key).cloned().collect();
    let back = left.len() < gone.len();
    let cleared = match back {
        true => library::save_removed(data, &left),
        false => Ok(()),
    };
    if let Err(e) = cleared.and_then(|()| library::save(data, &items)) {
        let _ = forget(data, &key, &name);
        if back {
            let _ = library::save_removed(data, &gone);
        }
        return Err(e);
    }
    // One found of its name is the user's own now; failing, the old word stays unused while
    // theirs holds the key.
    let _ = found::forget(data, &[&key]);
    Ok(key)
}

/// The items the library has, to be added to: those removed aren't in the way.
fn held(data: &Path) -> io::Result<Vec<Value>> {
    library::saved_items(data)?;
    Ok(library::items(data))
}

/// Whether `key` names this item: its own, or `skillset:<id>` for each skill that came with `id`,
/// or that was found in set `id` [D720].
fn is(i: &Value, key: &str) -> bool {
    let set = key.strip_prefix("skillset:");
    i["key"] == key
        || set.is_some_and(|w| i["kind"] == "skill" && (i["with"] == w || i["set"] == w))
}

/// `{all: true}` or `{projects: [<id>]}`.
fn scope_of(s: &Value) -> io::Result<Value> {
    match s {
        s if s["all"] == true => Ok(json!({"all": true})),
        s if s["projects"]
            .as_array()
            .is_some_and(|p| p.iter().all(Value::is_string)) =>
        {
            Ok(json!({"projects": s["projects"]}))
        }
        _ => Err(refuse(
            "A scope is {\"all\": true} or {\"projects\": [ids]}.",
        )),
    }
}

/// `{on?, scope?: {all: true} | {projects: [<id>]}, agents?: [<id>] | null}`; `skillset:<id>` is
/// every skill that came with the catalog's `id` [D580]; an add-on's, an agent's plugin's or a
/// plugin's server's key is the whole add-on.
fn set(data: &Path, key: &str, v: Value) -> io::Result<()> {
    let mut items = library::saved_items(data)?;
    let whole = key.starts_with("addon:") || key.starts_with("plugin:");
    if whole || (items.iter()).any(|i| i["key"] == key && i["plugin"].is_string()) {
        return addons::set(data, key, &v);
    }
    let these: Vec<&mut Value> = items.iter_mut().filter(|i| is(i, key)).collect();
    if these.is_empty() {
        return Err(refuse("That item is no longer in the library."));
    }
    let scope = match v["scope"].is_null() {
        true => None,
        false => Some(scope_of(&v["scope"])?),
    };
    let agents = v.get("agents").map(addons::agents_of).transpose()?;
    let keys: Vec<String> = these.iter().map(|i| str(&i["key"]).to_string()).collect();
    for item in these {
        if let Some(on) = v["on"].as_bool() {
            item["on"] = on.into();
            found::chose(item, "on");
            if on && item["off"] == true {
                item["off"] = false.into();
                found::chose(item, "off");
            }
        }
        for (field, to) in [("scope", &scope), ("agents", &agents)] {
            if let Some(to) = to {
                item[field] = to.clone();
                found::chose(item, field);
            }
        }
    }
    library::save(data, &items)?;
    // After the change, so a failure can't lose a kept word for a place that's gone. Failing,
    // it leaves the user's older word for a place that's gone, never a default; the item's own
    // is written over it when it goes.
    let _ = found::forget(data, &keys.iter().map(String::as_str).collect::<Vec<_>>());
    Ok(())
}

/// `remove <add-on> [part]`; an item's own key takes it out alone, a service's its skills too
/// [D572], and a plugin's key the whole add-on.
fn remove(data: &Path, key: &str, part: &str) -> io::Result<()> {
    if key.starts_with("addon:") || key.starts_with("plugin:") {
        let part = Some(part.to_string()).filter(|p| !p.is_empty());
        return addons::remove(data, key, part.as_slice());
    }
    let items = library::items(data);
    let Some(item) = items.iter().find(|i| i["key"] == key) else {
        return Ok(());
    };
    let with = catalog::id(item);
    let server = item["kind"] == "server" && !with.is_null();
    let gone =
        |i: &&Value| i["key"] == key || (server && i["kind"] == "skill" && i["with"] == with);
    let parts: Vec<String> = (items.iter().filter(gone))
        .map(|i| str(&i["key"]).to_string())
        .collect();
    addons::remove(data, key, &parts)
}

/// Its skill folder and its secrets; the Keychain item goes with the last [D2043].
fn forget(data: &Path, key: &str, name: &str) -> io::Result<()> {
    if key.starts_with("skill:") {
        let folder = library::dir(data).join("skills").join(name);
        std::fs::remove_dir_all(&folder).or_else(|e| match e.kind() {
            io::ErrorKind::NotFound => Ok(()),
            _ => Err(e),
        })?;
    }
    secrets::update(data, |p| {
        p.remove(key);
    })
}
