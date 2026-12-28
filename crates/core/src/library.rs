//! The library [D2043, D2046]: `library/items.json`, each item with its switch and scope and no
//! secret, and `library/skills/<name>/` in the Agent Skills format; secrets in the one Keychain
//! item. An agent that runs skills itself gets those on for its project linked; any other's start
//! text lists them (`listed`), and `brigadier skill` and `brigadier mcp` reach them.

pub mod secrets;

use crate::Spec;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// What a library server's name is given in every agent's config, so it never meets the user's own.
pub const PREFIX: &str = "b-";

pub fn dir(data: &Path) -> PathBuf {
    data.join("library")
}

/// The JSON kept at `path`, to be changed and saved again: only a missing file is empty, so one that
/// can't be read or parsed is never saved over.
pub fn saved<T: Default + DeserializeOwned>(path: &Path) -> io::Result<T> {
    let kept = match fs::read(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(T::default()),
        read => read.and_then(|b| Ok(serde_json::from_slice(&b)?)),
    };
    kept.map_err(|e| io::Error::other(format!("Couldn't read {}: {e}", path.display())))
}

/// Every item: `{key, kind: "server"|"skill", name, description, on, scope: {all}|{projects}}`, a
/// server's `url` or `command` and `args`, and the names of its `secrets`; unknown fields kept.
pub fn items(data: &Path) -> Vec<Value> {
    saved_items(data).unwrap_or_default()
}

/// `items`, to be changed and saved again.
pub fn saved_items(data: &Path) -> io::Result<Vec<Value>> {
    let v: Value = saved(&dir(data).join("items.json"))?;
    Ok(v["items"].as_array().cloned().unwrap_or_default())
}

pub fn save(data: &Path, items: &[Value]) -> io::Result<()> {
    fs::create_dir_all(dir(data))?;
    let bytes = serde_json::to_vec_pretty(&json!({ "items": items }))?;
    crate::write_atomic(&dir(data).join("items.json"), &bytes)
}

/// The keys of the skills the user removed, left out though an agent has them [D721]: their own
/// file, as `items` reads only what's in the library.
pub fn removed(data: &Path) -> Vec<String> {
    saved_removed(data).unwrap_or_default()
}

/// `removed`, to be changed and saved again.
pub fn saved_removed(data: &Path) -> io::Result<Vec<String>> {
    saved(&dir(data).join("removed.json"))
}

pub fn save_removed(data: &Path, keys: &[String]) -> io::Result<()> {
    fs::create_dir_all(dir(data))?;
    let bytes = serde_json::to_vec_pretty(keys)?;
    crate::write_atomic(&dir(data).join("removed.json"), &bytes)
}

/// The user's switch and scope of found items no agent has right now, by where they were found
/// [D721]: `{"<key> <found> <from>": {on?, scope?}}`. Read only to be changed and saved again.
pub fn switches(data: &Path) -> io::Result<serde_json::Map<String, Value>> {
    saved(&dir(data).join("switches.json"))
}

pub fn save_switches(data: &Path, kept: &serde_json::Map<String, Value>) -> io::Result<()> {
    fs::create_dir_all(dir(data))?;
    let bytes = serde_json::to_vec_pretty(kept)?;
    crate::write_atomic(&dir(data).join("switches.json"), &bytes)
}

/// Whether an item is on for a session in `project`: switched on, for all projects or chosen ones
/// [D2046 D727].
pub fn on(item: &Value, project: Option<&str>) -> bool {
    let chosen = item["scope"]["projects"].as_array();
    let here = project.is_some_and(|p| chosen.is_some_and(|l| l.iter().any(|x| x == p)));
    item["on"] == true && (item["scope"]["all"] == true || here)
}

/// A library server's name in an agent's config.
pub fn named(name: &str) -> String {
    format!("{PREFIX}{name}")
}

/// A library server's key from its name in an agent's config, as `plugins add` makes it.
pub fn key(server: &str) -> String {
    format!("server:{}", plain(server))
}

/// A server as the thread names it: a library one by its plain name ("Used Linear") [D176].
pub fn plain(server: &str) -> &str {
    server.strip_prefix(PREFIX).unwrap_or(server)
}

/// A skill's or server's name as the library takes it [D176]: `plugin:slack:slack` → `slack`,
/// `my_db` → `my-db`.
pub fn key_name(name: &str) -> String {
    let own = name.rsplit(':').next().unwrap_or(name);
    let dashed = own.chars().map(|c| match c.is_ascii_alphanumeric() {
        true => c,
        false => '-',
    });
    dashed
        .take(64)
        .collect::<String>()
        .trim_start_matches('-')
        .to_string()
}

/// The user's skills left out for a project, by library name, each with why: removed, or not on there.
pub struct Hidden(BTreeMap<String, &'static str>);

pub fn hidden(data: &Path, project: Option<&str>) -> Hidden {
    let mut all: BTreeMap<String, &'static str> = (removed(data).iter())
        .filter_map(|k| k.strip_prefix("skill:"))
        .map(|n| (n.to_string(), "removed"))
        .collect();
    // One in the library again goes by its switch and scope, as Settings shows it.
    for i in items(data).iter().filter(|i| i["kind"] == "skill") {
        let name = key_name(plain_str(&i["name"]));
        match on(i, project) {
            true => all.remove(&name),
            false if i["on"] == true => all.insert(name, "off here"),
            false => all.insert(name, "off"),
        };
    }
    Hidden(all)
}

impl Hidden {
    /// Why the user's skill of this name is left out; None for a plugin's `plugin:skill`.
    pub fn why(&self, name: &str) -> Option<&'static str> {
        match name.contains(':') {
            true => None,
            false => self.0.get(&key_name(name)).copied(),
        }
    }

    /// Whether a listed command is one of these: a skill of the user's, in a folder, by its name
    /// or the folder's, which the library names it by; one an agent lists with no file (as a
    /// command) by its name alone. Not Codex's, in `skills/.system` or its admin's `/etc/codex`.
    pub fn has(&self, k: &Value) -> bool {
        let name = plain_str(&k["name"]);
        let Some(path) = k["path"].as_str() else {
            return self.why(name).is_some();
        };
        let folder = (Path::new(path).parent().and_then(Path::file_name))
            .map_or(String::new(), |n| n.to_string_lossy().into_owned());
        k["kind"] == "skill"
            && !name.contains(':')
            && !path.contains("/skills/.system/")
            && !path.starts_with("/etc/codex/")
            && self.why(name).or(self.why(&folder)).is_some()
    }
}

/// A command list with each name once, its first.
pub fn unique(list: &mut Vec<Value>) {
    let mut seen = std::collections::HashSet::new();
    list.retain(|c| seen.insert(c["name"].to_string()));
}

/// The names of an agent's own servers the library found and holds off for `project`: off, or
/// not on there, as Settings › Plugins says (owner, 2026-11-25).
pub fn own_off(data: &Path, project: Option<&str>, own: &[Value]) -> Vec<String> {
    let held: Vec<Value> = (items(data).into_iter())
        .filter(|i| i["kind"] == "server" && i["found"].is_array() && !on(i, project))
        .collect();
    (own.iter().filter(|o| held.iter().any(|i| same(o, i))))
        .filter_map(|o| o["name"].as_str().map(String::from))
        .collect()
}

/// A server's URL, else its command line.
pub fn detail(s: &Value) -> String {
    s["url"].as_str().map(String::from).unwrap_or_else(|| {
        let args = (s["args"].as_array().into_iter().flatten()).filter_map(Value::as_str);
        let line = std::iter::once(s["command"].as_str().unwrap_or("")).chain(args);
        line.collect::<Vec<_>>().join(" ")
    })
}

/// What Plugins shows of a server: a URL's scheme and host only, as its user, path or query can
/// hold a token [D112]; else its command line.
pub fn shown(s: &Value) -> String {
    let Some(url) = s["url"].as_str() else {
        return detail(s);
    };
    let scheme = url.split_once("://").map_or("", |(scheme, _)| scheme);
    host(url).map_or_else(String::new, |host| format!("{scheme}://{host}"))
}

/// An http(s) URL's host, without its user info, port, path or query; none for anything else.
pub fn host(url: &str) -> Option<&str> {
    let (scheme, rest) = url.split_once("://")?;
    if !matches!(scheme, "http" | "https") {
        return None;
    }
    let authority = rest.split(['/', '?', '#', '\\']).next()?;
    let host = authority.rsplit('@').next()?;
    let port = |suffix: &str| {
        suffix.is_empty()
            || suffix
                .strip_prefix(':')
                .is_some_and(|p| p.parse::<u16>().is_ok())
    };
    let name = match host.strip_prefix('[') {
        Some(address) => {
            let (ip, suffix) = address.split_once(']')?;
            if ip.parse::<std::net::Ipv6Addr>().is_err() || !port(suffix) {
                return None;
            }
            &host[..ip.len() + 2]
        }
        None => {
            let (name, suffix) = host.split_at(host.find(':').unwrap_or(host.len()));
            let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_');
            if !port(suffix) || !name.chars().all(plain) {
                return None;
            }
            name
        }
    };
    (!name.is_empty()).then_some(name)
}

/// Whether an agent's own server is this library one: by name, or by URL or command [D407].
pub fn same(own: &Value, item: &Value) -> bool {
    own["name"] == item["name"] || (!detail(own).is_empty() && detail(own) == detail(item))
}

/// A skill's folder: one found on this machine where the agent keeps it [D721], else the library's copy.
pub fn skill_dir(data: &Path, item: &Value) -> PathBuf {
    match item["folder"].as_str() {
        Some(f) => PathBuf::from(f),
        None => dir(data).join("skills").join(plain_str(&item["name"])),
    }
}

/// The library items on for `project`, a skill's folder as its `path`.
pub fn on_for(data: &Path, project: Option<&str>) -> Vec<Value> {
    let mut all: Vec<Value> = (items(data).into_iter())
        .filter(|i| on(i, project))
        .collect();
    for i in all.iter_mut().filter(|i| i["kind"] == "skill") {
        i["path"] = json!(skill_dir(data, i));
    }
    all
}

/// The `description:` of a SKILL.md's front matter, on one line; a `>` or `|` block's lines joined.
pub fn described(text: &str) -> String {
    let mut lines = front(text).lines();
    let Some(first) = lines.find_map(|l| l.strip_prefix("description:")) else {
        return String::new();
    };
    let first = first.trim();
    let d = match first.starts_with(['>', '|']) {
        true => (lines
            .take_while(|l| l.starts_with([' ', '\t']))
            .map(str::trim))
        .collect::<Vec<_>>()
        .join(" "),
        false => first.trim_matches(['"', '\'']).to_string(),
    };
    d.chars().take(200).collect()
}

fn front(text: &str) -> &str {
    let inside = text
        .strip_prefix("---")
        .and_then(|t| t.split("\n---").next());
    inside.unwrap_or("")
}

/// The skills `spec`'s session can read, each its `name` and `path`: the library's on for its
/// project, then its folder's own and plugins', whichever `agent` keeps them, less those held off.
pub fn skills(spec: &Spec) -> Vec<Value> {
    let (data, project) = (crate::data_of(spec), scope(spec));
    let hidden = hidden(&data, project);
    let mut all: Vec<Value> = (on_for(&data, project).into_iter())
        .filter(|i| i["kind"] == "skill")
        .collect();
    for i in &mut all {
        i["path"] = json!(Path::new(plain_str(&i["path"])).join("SKILL.md"));
    }
    // An untrusted project's folder is never read [D166].
    let home = crate::standing::rules::home(spec).0;
    let folder = (!crate::projects::held(&data, spec)).then_some(home.as_path());
    // A plugin's go with the user's switch for their plugins [D43].
    let plugins = crate::adapters::user_hooks();
    for a in crate::adapters::all() {
        for mut k in a.fixed_commands(folder, None) {
            let plugin = plain_str(&k["name"]).contains(':');
            if k["kind"] == "skill" && !hidden.has(&k) && (plugins || !plugin) {
                k["agent"] = a.name().into();
                all.push(k);
            }
        }
    }
    unique(&mut all);
    all
}

/// The folders of `skills`, whose other files a session reads without asking, as its text names them.
pub fn skill_folders(spec: &Spec) -> std::collections::BTreeSet<String> {
    (skills(spec).iter())
        .filter_map(|k| Path::new(k["path"].as_str()?).parent().map(PathBuf::from))
        .flat_map(|p| [brigadier_frames::canonical(&p).ok(), Some(p)])
        .flatten()
        .map(|p| p.display().to_string())
        .collect()
}

/// The `name:` of a SKILL.md's front matter, which may differ from its folder's.
pub fn called(text: &str) -> Option<&str> {
    let name = front(text).lines().find_map(|l| l.strip_prefix("name:"))?;
    Some(name.trim().trim_matches(['"', '\''])).filter(|n| !n.is_empty())
}

/// Whether a skill says only the user starts it, in its front matter or beside it.
pub fn only_asked(path: &Path, text: &str) -> bool {
    let beside = path.parent().map(|d| d.join("agents"));
    front(text)
        .lines()
        .any(|l| l.trim() == "disable-model-invocation: true" || l.ends_with("autoinvoke: false"))
        || (beside
            .and_then(|d| fs::read_dir(d).ok())
            .into_iter()
            .flatten())
        .flatten()
        .filter_map(|f| fs::read_to_string(f.path()).ok())
        .any(|t| t.contains("allow_implicit_invocation: false"))
}

/// The most characters `listed` says of skills and of servers with what each is for, then of the
/// rest of each by name: some 1,400 tokens in all, however many the user has.
pub const SKILLS: usize = 3000;
const SERVERS: usize = 1000;
pub const NAMES: usize = 1200;

/// Whether `spec`'s launch gets the user's skills and servers: not the message writer's (not in the
/// session's own folder), nor a run with no tools.
pub fn reaches(spec: &Spec) -> bool {
    spec.dir == crate::session_dir(&crate::data_of(spec), &spec.id)
        && !spec.opts.contains_key("no_tools")
}

/// The characters each of `n` skills or servers gets to say what it's for, `most` in all.
pub fn width(most: usize, n: usize) -> usize {
    (most / n.max(1)).clamp(110, 240)
}

/// The user's skills and tool servers on for `spec`'s project, for its start text, less those its
/// agent `has` in a list of its own. Empty with none on.
pub fn listed(spec: &Spec, has: &[Value]) -> String {
    if !reaches(spec) {
        return String::new();
    }
    let data = crate::data_of(spec);
    let mut skills: Vec<(u8, String, String)> = vec![];
    for k in self::skills(spec) {
        // Another agent's bundled ones run on it alone.
        if (k["bundled"] == true && k["agent"] != *spec.backend)
            || has.iter().any(|h| h["name"] == k["name"])
        {
            continue;
        }
        let (name, path) = (plain_str(&k["name"]), Path::new(plain_str(&k["path"])));
        let text = fs::read_to_string(path).unwrap_or_default();
        if only_asked(path, &text) {
            continue;
        }
        let said = Some(plain_str(&k["description"]).to_string()).filter(|d| !d.is_empty());
        let said = said.unwrap_or_else(|| described(&text));
        // The project's own first, then the user's everywhere, a plugin's, and by name an agent's own.
        let (at, said) = match k["bundled"] == true {
            true => (3, String::new()),
            false if name.contains(':') => (2, said),
            false => ((k["scope"]["all"] == true).into(), said),
        };
        skills.push((at, name.to_string(), said));
    }
    skills.sort_by_key(|k| k.0);
    let skills: Vec<_> = skills.into_iter().map(|(_, name, d)| (name, d)).collect();
    let servers: Vec<(String, String)> = (on_for(&data, scope(spec)).iter())
        .filter(|i| i["kind"] == "server")
        .filter(|i| crate::adapters::guard::browser::competes(i).is_none())
        .map(|i| {
            let said = Some(plain_str(&i["description"])).filter(|d| !d.is_empty());
            let said = said.or_else(|| host(plain_str(&i["url"]))).unwrap_or("");
            (plain_str(&i["name"]).to_string(), said.to_string())
        })
        .collect();
    let mut text = String::new();
    if !skills.is_empty() {
        text += "\nSkills, each read first with `brigadier skill <name>`:";
        text += &rows(&skills, SKILLS, "brigadier skill");
    }
    if !servers.is_empty() {
        text += "\nTool servers, each one's tools from `brigadier mcp tools <server>`:";
        text += &rows(&servers, SERVERS, "brigadier mcp list");
    }
    if !text.is_empty() {
        let own = "\n\nThe user's own; use one that fits the task without being told.";
        text.insert_str(0, own);
    }
    text
}

/// A line for each of `all` with what it's for while `most` holds them, then the rest by name.
fn rows(all: &[(String, String)], most: usize, list: &str) -> String {
    let width = width(most, all.len());
    let (mut lines, mut names, mut left) = (String::new(), vec![], 0);
    for (name, said) in all {
        let mut line = format!("\n- {name}: ");
        for word in said.split_whitespace() {
            if line.chars().count() + word.chars().count() >= width {
                line += "…";
                break;
            }
            line += word;
            line += " ";
        }
        if !said.is_empty() && lines.len() + line.len() <= most {
            lines += line.trim_end();
        } else if names.iter().map(|n: &&str| n.len() + 2).sum::<usize>() < NAMES {
            names.push(name);
        } else {
            left += 1;
        }
    }
    if !names.is_empty() {
        lines += &format!("\n- also: {}", names.join(", "));
    }
    if left > 0 {
        lines += &format!(", and {left} more in `{list}`");
    }
    lines
}

/// Each server's secrets as its `env`, from the Keychain item, read only where one has any.
pub fn with_secrets(data: &Path, all: &mut [Value]) {
    let secret = |i: &Value| i["secrets"].as_array().is_some_and(|s| !s.is_empty());
    if !all.iter().any(secret) {
        return;
    }
    // shortcut: a Keychain that can't be read starts the server without its secrets; it says why itself.
    let payload = secrets::read(data).unwrap_or_default();
    for i in all.iter_mut().filter(|i| secret(i)) {
        let mine = payload.get(i["key"].as_str().unwrap_or(""));
        i["env"] = mine.map_or(Value::Null, |v| v["env"].clone());
    }
}

fn plain_str(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}

/// The project whose library `spec` reads: its own, else a skill run's caller's (`scope`) [D62].
pub fn scope(spec: &Spec) -> Option<&str> {
    spec.project
        .as_deref()
        .or(spec.opts.get("scope").map(String::as_str))
}

/// The servers this session's proxy couldn't connect its CLI to, last it tried (the host's
/// `plugins/unreached.json`): a CLI that failed one never dials it again unless asked.
pub fn unreached(spec: &Spec) -> Vec<String> {
    (fs::read(spec.dir.join("plugins").join("unreached.json")).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// A skill run's skill (`opts["skill"]`, its SKILL.md) linked alone into `into` by its folder's
/// name, for a naked child whose own folders may not hold it (a library one, a project's left out)
/// [D60]; `into` once linked. Only its own link goes, never what it points at [D35].
pub fn run_skill(spec: &Spec, into: &Path) -> Option<PathBuf> {
    let skill = Path::new(spec.opts.get("skill")?).parent()?;
    let _ = fs::remove_dir_all(into);
    fs::create_dir_all(into).ok()?;
    link_dir(skill, &into.join(skill.file_name()?)).ok()?;
    Some(into.to_path_buf())
}

/// A link to a folder: a junction on Windows, which needs no Developer Mode.
pub fn link_dir(target: &Path, link: &Path) -> io::Result<()> {
    #[cfg(unix)]
    return std::os::unix::fs::symlink(target, link);
    #[cfg(windows)]
    return crate::os::junction(target, link);
}
