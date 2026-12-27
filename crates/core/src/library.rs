//! The library [D2043, D2046]: `library/items.json`, each item with its switch and scope and no
//! secret, and `library/skills/<name>/` in the Agent Skills format; secrets in the one Keychain
//! item. Every agent's launch, a naked one's too, gets the items on for its project under
//! `sessions/<id>/plugins/` [D62].

pub mod secrets;

use crate::Spec;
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

/// Every item: `{key, kind: "server"|"skill", name, description, on, scope: {all}|{projects}}`, a
/// server's `url` or `command` and `args`, and the names of its `secrets`; unknown fields kept.
pub fn items(data: &Path) -> Vec<Value> {
    let bytes = fs::read(dir(data).join("items.json")).unwrap_or_default();
    let v: Value = serde_json::from_slice(&bytes).unwrap_or_default();
    v["items"].as_array().cloned().unwrap_or_default()
}

pub fn save(data: &Path, items: &[Value]) -> io::Result<()> {
    fs::create_dir_all(dir(data))?;
    let bytes = serde_json::to_vec_pretty(&json!({ "items": items }))?;
    crate::write_atomic(&dir(data).join("items.json"), &bytes)
}

/// The keys of the skills the user removed, left out though an agent has them [D721]: their own
/// file, as `items` reads only what's in the library.
pub fn removed(data: &Path) -> Vec<String> {
    let bytes = fs::read(dir(data).join("removed.json")).unwrap_or_default();
    serde_json::from_slice(&bytes).unwrap_or_default()
}

pub fn save_removed(data: &Path, keys: &[String]) -> io::Result<()> {
    fs::create_dir_all(dir(data))?;
    let bytes = serde_json::to_vec_pretty(keys)?;
    crate::write_atomic(&dir(data).join("removed.json"), &bytes)
}

/// The user's switch and scope of found items no agent has right now, by where they were found
/// [D721]: `{"<key> <found> <from>": {on?, scope?}}`.
pub fn switches(data: &Path) -> serde_json::Map<String, Value> {
    let bytes = fs::read(dir(data).join("switches.json")).unwrap_or_default();
    serde_json::from_slice(&bytes).unwrap_or_default()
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

/// How much of a skill's description `listed` says.
const LISTED: usize = 110;

/// The user's skills on for `spec`'s project, a short line each, for the start text of an agent
/// whose own list lacks them or what they're for: its adapter adds this. Empty with none on.
pub fn listed(spec: &Spec) -> String {
    let lines: String = (on_for(&crate::data_of(spec), scope(spec)).iter())
        .filter(|i| i["kind"] == "skill")
        .map(|i| {
            let (mut said, all) = (String::new(), plain_str(&i["description"]));
            for word in all.split_whitespace() {
                if said.chars().count() + word.chars().count() >= LISTED {
                    said += "…";
                    break;
                }
                said += if said.is_empty() { ": " } else { " " };
                said += word;
            }
            format!("\n- {}{said}", plain_str(&i["name"]))
        })
        .collect();
    match lines.is_empty() {
        true => lines,
        false => format!(
            "\n\nThe user's own skills. When one fits the task, read it first with `brigadier skill <name>`:{lines}"
        ),
    }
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

/// Where `brigadier tool-server` keeps what a local server lists: by its command, arguments and
/// the names of its env, never their values, and its project, as a server may list by its folder.
pub fn lists_file(spec: &Spec, server: &Value) -> PathBuf {
    let env: Vec<&String> = (server["env"].as_object().into_iter().flatten())
        .map(|(k, _)| k)
        .collect();
    let what = json!([server["command"], server["args"], env, scope(spec)]).to_string();
    let name = crate::adapters::sha1(what.as_bytes());
    (dir(&crate::data_of(spec)).join("lists")).join(format!("{name}.json"))
}

fn plain_str(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}

/// What a launch gets of the library [D2031, D2043].
pub struct Kit {
    /// `sessions/<id>/plugins`, beside the host's own files there.
    pub dir: PathBuf,
    /// Its folder of skill links, `.claude/skills` so an added folder takes it whole [D2044].
    pub skills: PathBuf,
    /// The skills linked there, by name.
    pub names: Vec<String>,
    /// Each server on: its item, a local one's `env` its secrets, a remote one's `to` and
    /// `headers` what the agent reaches it at and with.
    pub servers: Vec<Value>,
}

/// Whether an agent that has its own copy of this library server keeps it, env and sign-in: one
/// found on this machine [D721], or one only each agent signs in to [wave4 D2045].
pub fn keeps(server: &Value) -> bool {
    server["sign_in"] == "cli" || server["found"].is_array()
}

/// The library servers an agent is given, and the names of its own servers that go off for them
/// [D407]; a server only each agent signs in to yields to the agent's own copy [wave4 D2045].
pub fn split(servers: &[Value], own: &[Value]) -> (Vec<Value>, Vec<String>) {
    let (mut given, mut off) = (vec![], vec![]);
    for s in servers {
        let mine = own.iter().filter(|o| same(o, s));
        let names: Vec<String> = mine
            .filter_map(|o| o["name"].as_str().map(String::from))
            .collect();
        if keeps(s) && !names.is_empty() {
            continue;
        }
        off.extend(names);
        given.push(s.clone());
    }
    (given, off)
}

/// The project whose library `spec` reads: its own, else a skill run's caller's (`scope`) [D62].
pub fn scope(spec: &Spec) -> Option<&str> {
    spec.project
        .as_deref()
        .or(spec.opts.get("scope").map(String::as_str))
}

/// The library for a launch of `spec`, a naked one's too [D62], its skills linked by their plain
/// names but those in `skip` (the agent's own copy wins there, D415), its servers only when
/// `servers` (an agent that reaches them only through `brigadier mcp` gets none, D209); None for
/// the message writer's (not in the session's own folder), a run with no tools (the queue's
/// judge), or nothing on.
pub fn kit(spec: &Spec, skip: &[String], servers: bool) -> Option<Kit> {
    let data = crate::data_of(spec);
    if spec.dir != crate::session_dir(&data, &spec.id) || spec.opts.contains_key("no_tools") {
        return None;
    }
    let dir = spec.dir.join("plugins");
    // Only its own files: the links go, never what they point at [D35].
    let _ = fs::remove_dir_all(dir.join(".claude"));
    let mut all = on_for(&data, scope(spec));
    all.retain(|i| servers || i["kind"] != "server");
    let own_skills = project_skills(&data, spec);
    if all.is_empty() && own_skills.is_empty() {
        return None;
    }
    let skills = dir.join(".claude/skills");
    fs::create_dir_all(&skills).ok()?;
    let mut names = vec![];
    for k in all.iter().filter(|i| i["kind"] == "skill") {
        let name = plain_str(&k["name"]);
        if !skip.iter().any(|s| s == name)
            && link_dir(Path::new(plain_str(&k["path"])), &skills.join(name)).is_ok()
        {
            names.push(name.to_string());
        }
    }
    for (name, path) in own_skills {
        if !skip.iter().any(|s| s == &name)
            && !names.contains(&name)
            && link_dir(&path, &skills.join(&name)).is_ok()
        {
            names.push(name);
        }
    }
    // A remote server goes through this session's proxy, which holds its sign-in or key; one only
    // each agent signs in to goes as it is [wave4 D2043, D2045]. No proxy, none of them.
    let proxy: Value = fs::read(dir.join("proxy.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    all.retain_mut(|i| {
        let Some(url) = i["url"].as_str().map(String::from) else {
            return true;
        };
        (i["to"], i["headers"]) = match (i["sign_in"] == "cli", proxy["port"].as_u64()) {
            (true, _) => (url.into(), json!({})),
            (false, Some(port)) => (
                format!(
                    "http://127.0.0.1:{port}/mcp/{}",
                    named(plain_str(&i["name"]))
                )
                .into(),
                json!({"Authorization": format!("Bearer {}", plain_str(&proxy["secret"]))}),
            ),
            (false, None) => return false,
        };
        true
    });
    with_secrets(&data, &mut all);
    let servers = all.into_iter().filter(|i| i["kind"] == "server");
    Some(Kit {
        dir,
        skills,
        names,
        servers: servers.collect(),
    })
}

/// A trusted project's own skills for a session in a scratch folder of its own, whose CLI finds none
/// there: those its agent would load in the project's folder, but any the library holds off.
fn project_skills(data: &Path, spec: &Spec) -> Vec<(String, PathBuf)> {
    let (folder, native) = crate::standing::rules::home(spec);
    if native || !crate::projects::trusted(data, spec) {
        return vec![];
    }
    let Some(agent) = crate::adapters::get(&spec.backend) else {
        return vec![];
    };
    let hidden = hidden(data, scope(spec));
    let top = crate::adapters::up_to_repo(&folder).last();
    (agent.fixed_commands(Some(&folder), None).iter())
        .filter(|k| k["kind"] == "skill" && !hidden.has(k))
        .filter_map(|k| {
            let dir = Path::new(k["path"].as_str()?).parent()?;
            (top.is_some_and(|t| dir.starts_with(t)))
                .then(|| (plain_str(&k["name"]).to_string(), dir.to_path_buf()))
        })
        .collect()
}

/// The servers this session's proxy couldn't connect its CLI to, last it tried (the host's
/// `plugins/unreached.json`): a CLI that failed one never dials it again unless asked.
pub fn unreached(spec: &Spec) -> Vec<String> {
    (fs::read(spec.dir.join("plugins").join("unreached.json")).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// A link to a folder: a junction on Windows, which needs no Developer Mode.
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

pub fn link_dir(target: &Path, link: &Path) -> io::Result<()> {
    #[cfg(unix)]
    return std::os::unix::fs::symlink(target, link);
    #[cfg(windows)]
    return crate::os::junction(target, link);
}
