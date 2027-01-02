//! Reading and trimming the files a CLI keeps for itself.

use super::{Done, Event, Tool, all, setup};
use brigadier_frames::system::{home_path, uuid};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// A one-question PendingQuestion (D177) from a CLI that asks one at a time.
pub fn question(id: &str, text: &str, options: &[String]) -> super::Event {
    let options: Vec<Value> = options.iter().map(|o| json!({"label": o})).collect();
    super::Event::Question(json!({"id": id, "title": null, "items": [
        {"text": text, "options": options, "recommended": null, "multiSelect": false}]}))
}

/// The computer's own login's home for the CLI whose default home is `default`: where its home
/// variable (Codex's `CODEX_HOME`) points in the user's terminal, else `default` under HOME.
pub fn own_home(default: &str) -> PathBuf {
    let var = (all().into_iter().filter_map(|a| a.accounts())).find(|x| x.home == default);
    var.and_then(|x| setup::login().vars.get(x.var).map(PathBuf::from))
        .unwrap_or_else(|| home_path(default))
}

/// A CLI's home as this shell has it: its variable `var` (an added account's), else the computer's
/// own login's.
pub(super) fn shell_home(var: &str, default: &str) -> PathBuf {
    std::env::var_os(var).map_or_else(|| own_home(default), PathBuf::from)
}

/// The computer's own login's `file`: in the home its variable points at, else `default` under HOME.
pub fn own_file(home: &str, default: &str, file: &str) -> PathBuf {
    let own = own_home(home);
    if own == home_path(home) {
        home_path(default)
    } else {
        own.join(file)
    }
}

/// Whether `(var, home)` is that CLI's built-in default home: passing the var explicitly can
/// change how a CLI keys its credentials, so omitting it keeps the default login.
pub(super) fn is_default_home(var: &str, home: &Path) -> bool {
    all()
        .into_iter()
        .filter_map(|a| a.accounts())
        .any(|x| x.var == var && home == home_path(x.home))
}

/// Whether an account's `home` was made in Brigadier, not linked from a profile of the user's.
pub(super) fn added(home: &Path) -> bool {
    home.starts_with(crate::data_dir().join("accounts"))
}

/// Links what an account added in Brigadier shares of the main setup into its `home`, at each
/// start, so what the user adds there later comes too. Nothing it has of its own is replaced.
pub fn share(var: &str, home: &Path) -> std::io::Result<()> {
    let of = (all().into_iter().filter_map(|a| a.accounts())).find(|a| a.var == var);
    let Some(of) = of.filter(|_| added(home) && home.is_dir()) else {
        return Ok(());
    };
    let main = own_home(of.home);
    for folder in of.links {
        std::fs::create_dir_all(main.join(folder))?;
    }
    (of.links.iter().chain(of.shared)).try_for_each(|e| link(&main.join(e), &home.join(e), 4))
}

/// Links `to` to `from`; where the CLI made its own folder first, what that one lacks, `deep` down.
pub(super) fn link(from: &Path, to: &Path, deep: u32) -> std::io::Result<()> {
    let Ok(there) = std::fs::metadata(from) else {
        return Ok(());
    };
    let made = match std::fs::symlink_metadata(to) {
        Ok(own) if own.is_dir() && there.is_dir() && deep > 0 => {
            return std::fs::read_dir(from)?
                .flatten()
                .try_for_each(|e| link(&e.path(), &to.join(e.file_name()), deep - 1));
        }
        Ok(_) => return Ok(()),
        // A folder by junction and a file by hard link on Windows: neither needs Developer Mode. A
        // CLI that saves a shared file by rename leaves that account its own copy (port.md).
        Err(_) if cfg!(windows) && there.is_file() => std::fs::hard_link(from, to),
        Err(_) => crate::library::link_dir(from, to),
    };
    // Another start of the same account linked it meanwhile.
    made.or_else(|e| match e.kind() {
        std::io::ErrorKind::AlreadyExists => Ok(()),
        _ => Err(e),
    })
}

/// `dir` and each folder above it up to its repo's root, where every CLI looks for a project's
/// commands and skills; `dir` alone outside a repo.
pub fn up_to_repo(dir: &Path) -> impl Iterator<Item = &Path> {
    let up = (dir.ancestors().position(|d| d.join(".git").exists())).map_or(1, |above| above + 1);
    dir.ancestors().take(up)
}

/// The skills a CLI keeps as `<folder>/<name>/SKILL.md`, each named with its folder's prefix (a
/// plugin's `plugin:`), by name once, the first folder's first [D100], the others' files its `also`.
pub fn skills_in(folders: impl IntoIterator<Item = (PathBuf, String)>) -> Vec<Value> {
    let mut list: Vec<Value> = vec![];
    for (folder, prefix) in folders {
        let mut found: Vec<(String, PathBuf)> = (std::fs::read_dir(&folder).into_iter().flatten())
            .flatten()
            .map(|e| {
                (
                    e.file_name().to_string_lossy().to_string(),
                    e.path().join("SKILL.md"),
                )
            })
            .filter(|(_, path)| path.is_file())
            .collect();
        found.sort();
        for (name, path) in found {
            let name = format!("{prefix}{name}");
            match list.iter_mut().find(|l| l["name"] == *name) {
                Some(first) => match first["also"].as_array_mut() {
                    Some(also) => also.push(json!(path)),
                    None => first["also"] = json!([path]),
                },
                None => list.push(json!({"name": name, "description": "", "kind": "skill", "path": path, "instant": false})),
            }
        }
    }
    list
}

/// A plugin's MCP servers: its `.mcp.json`'s and those its manifest names, inline or in a file,
/// each named `plugin:<plugin>:<server>` with the plugin as its `source`, and `var`, where its CLI
/// has one, in its values standing for its root [D565].
pub fn plugin_servers(root: &Path, manifest: &str, key: &str, var: Option<&str>) -> Vec<Value> {
    let read = |p: &Path| -> Value {
        serde_json::from_slice(&std::fs::read(p).unwrap_or_default()).unwrap_or_default()
    };
    // Its manifest's, after its `.mcp.json`'s and replacing them: a file, servers, or a list of both.
    let named = read(&root.join(manifest))["mcpServers"].clone();
    let named = match named {
        Value::Array(all) => all,
        one => vec![one],
    };
    let files = std::iter::once(read(&root.join(".mcp.json"))).chain(named.into_iter().map(|n| {
        match n.as_str() {
            Some(file) => read(&root.join(file)),
            None => n,
        }
    }));
    let (plugin, at) = (crate::library::plugin_name(key), root.display().to_string());
    let mut all: Vec<Value> = vec![];
    for file in files {
        let servers = file.get("mcpServers").unwrap_or(&file).as_object().cloned();
        for (name, d) in servers.into_iter().flatten() {
            let name = format!("plugin:{plugin}:{name}");
            let mut d = d;
            if let Some(var) = var {
                fill(&mut d, var, &at);
            }
            // Its folder is told from the plugin's.
            if let Some(cwd) = d["cwd"].as_str() {
                d["cwd"] = root.join(cwd).display().to_string().into();
            }
            (d["name"], d["source"]) = (name.as_str().into(), format!("plugin {key}").into());
            all.retain(|s| s["name"] != *name);
            all.push(d);
        }
    }
    all
}

/// `var` as `with` in every text of `v`.
fn fill(v: &mut Value, var: &str, with: &str) {
    match v {
        Value::String(s) => *s = s.replace(var, with),
        Value::Array(all) => all.iter_mut().for_each(|v| fill(v, var, with)),
        Value::Object(all) => all.values_mut().for_each(|v| fill(v, var, with)),
        _ => {}
    }
}

/// Fast substring check on raw bytes so `drop_lines` skips JSON parsing & rewriting whenever
/// `id` doesn't appear anywhere in a multi-megabyte JSONL file (e.g. `~/.claude/history.jsonl`).
fn has_bytes(haystack: &[u8], needle: &[u8]) -> bool {
    if needle.is_empty() {
        return true;
    }
    haystack.windows(needle.len()).any(|w| w == needle)
}

/// Per-path in-process mutex so concurrent multi-deletes never race on shared CLI files or stores.
pub(super) fn file_lock(path: &Path) -> std::sync::Arc<std::sync::Mutex<()>> {
    use std::collections::BTreeMap;
    use std::sync::{Arc, Mutex};
    static LOCKS: Mutex<BTreeMap<PathBuf, Arc<Mutex<()>>>> = Mutex::new(BTreeMap::new());
    let key = brigadier_frames::canonical(path).unwrap_or_else(|_| path.to_path_buf());
    let mut map = LOCKS.lock().unwrap_or_else(|e| e.into_inner());
    Arc::clone(map.entry(key).or_insert_with(|| Arc::new(Mutex::new(()))))
}

/// Removes the lines of a CLI's shared JSON-lines file whose `key` is `id` [D35]. Other lines,
/// also ones the CLI appends meanwhile, stay: the swap happens only if the file didn't change
/// since it was read, else it reads again.
pub fn drop_lines(path: &Path, key: &str, id: &str) -> std::io::Result<usize> {
    let lock = file_lock(path);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let needle = id.as_bytes();
    for _ in 0..20 {
        let (before, perms) = match std::fs::metadata(path) {
            Ok(m) => ((m.len(), m.modified()?), m.permissions()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
            Err(e) => return Err(e),
        };
        let text = std::fs::read(path)?;
        if !has_bytes(&text, needle) {
            return Ok(0);
        }
        let mut gone = 0usize;
        let mut kept = Vec::with_capacity(text.len());
        for line in text.split_inclusive(|&b| b == b'\n') {
            if has_bytes(line, needle)
                && serde_json::from_slice::<Value>(line).is_ok_and(|v| v[key] == id)
            {
                gone += 1;
            } else {
                kept.extend_from_slice(line);
            }
        }
        if gone == 0 {
            return Ok(0);
        }
        // Its own name per call, so two deletes at once never write the same temp file.
        let tmp = path.with_extension(format!("brigadier-{}", uuid()));
        std::fs::write(&tmp, kept)?;
        std::fs::set_permissions(&tmp, perms)?;
        let now = std::fs::metadata(path)?;
        // shortcut: an append landing between this check and the rename is lost; a lock the CLIs
        // share would close that, if they ever publish one.
        if (now.len(), now.modified()?) == before {
            crate::os::trash::rename_with_retry(&tmp, path)?;
            return Ok(gone);
        }
        let _ = std::fs::remove_file(&tmp);
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    Err(std::io::Error::other(format!(
        "{} kept changing",
        path.display()
    )))
}

/// One changed file in the thread's FileChange shape [D74, D83]: what the CLI didn't report is null.
pub fn change(
    path: &str,
    change: &str,
    diff: Option<String>,
    added: Option<u64>,
    removed: Option<u64>,
) -> Value {
    let diff = diff.map(|d| hunks(&d)).filter(|d| !d.is_empty());
    serde_json::json!({"path": path, "change": change, "from": null, "diff": diff, "added": added, "removed": removed})
}

/// A web page a step found, or `opened`, as its CLI told it [`Done::pages`]: twenty a step, a
/// snippet's first words.
pub fn pages<'a>(found: impl Iterator<Item = &'a Value>) -> Vec<Value> {
    let text = |p: &Value, k: &str, most: usize| -> String {
        let words = p[k].as_str().unwrap_or("").split_whitespace();
        words
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(most)
            .collect()
    };
    found
        .filter(|p| p["url"].as_str().is_some_and(|url| url.starts_with("http")))
        .take(20)
        .map(|p| serde_json::json!({"url": p["url"], "title": text(p, "title", 200), "snippet": text(p, "snippet", 300)}))
        .collect()
}

/// A unified diff's hunks alone: the file headers (`Index:`, `===`, `---`, `+++`) dropped.
fn hunks(diff: &str) -> String {
    let mut hunk = false;
    let mut out = String::new();
    for line in diff.lines() {
        if line.starts_with("@@") {
            hunk = true;
        } else if line.starts_with("diff ") || line.starts_with("Index: ") {
            hunk = false;
        }
        if hunk {
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

/// Lines added and removed in a unified diff: only lines inside hunks, so file headers don't count
/// and a `+++counter` line does.
pub fn counts(diff: &str) -> (u64, u64) {
    let (mut added, mut removed, mut hunk) = (0, 0, false);
    for line in diff.lines() {
        if line.starts_with("@@") {
            hunk = true;
        } else if line.starts_with("diff ") || line.starts_with("Index: ") {
            hunk = false;
        } else if hunk && line.starts_with('+') {
            added += 1;
        } else if hunk && line.starts_with('-') {
            removed += 1;
        }
    }
    (added, removed)
}

/// What a skipped question or drawing form tells the agent: no choice was made, its own neither.
pub const SKIPPED: &str = "The user skipped this without choosing. That is no yes to any option, nor to the one you recommended: apply none of them, and if it asked to confirm or allow something, that is a no. Do what doesn't depend on it, then say in your reply that it's still open and what you need to know. Don't ask the same again; with other options to choose from, ask anew the same way.";

/// What a deny tells the agent: who denied it, the user or the session that started this worker
/// (`by: parent`), or Brigadier in a night, with their reason when they gave one [D192, D131].
pub fn denied(msg: &Value) -> String {
    let who = who(msg);
    match msg["reason"].as_str().unwrap_or("").trim() {
        "" => format!("{who} denied this."),
        why => format!("{who} denied this: {why}"),
    }
}

/// Whose answer `msg` is, as the agent hears it.
pub fn who(msg: &Value) -> &'static str {
    match msg["by"].as_str() {
        Some("parent") => "Your lead",
        Some("relayed") => "The user, through your lead,",
        Some("overnight") => "Brigadier",
        _ => "The user",
    }
}

/// A job the user stopped from the card, said plainly, for an agent whose CLI has no channel of its
/// own to hear it: else it reads an unexplained kill and may start it again [D117].
pub fn stopped(msg: &Value) -> String {
    let what =
        (msg["command"].as_str()).map_or("a background process".into(), |c| format!("`{c}`"));
    format!(
        "The user stopped {what} themselves, from Brigadier. Leave it stopped: don't start it again."
    )
}

/// A subagent's own events as steps under its call `parent`, for its side panel: only its steps,
/// never its words or its to-dos [D115].
pub fn under(events: &mut Vec<Event>, parent: &str) {
    events.retain_mut(|e| match e {
        Event::ToolStart(Tool { parent: p, .. }) | Event::ToolEnd(Done { parent: p, .. }) => {
            *p = Some(parent.into());
            true
        }
        _ => false,
    });
}

/// Whether a session grant is for this exact command in this folder, as Codex keys its own cache:
/// such a repeat is answered without asking the user [D193, D247, D389].
pub fn repeat(g: &Value, command: &Value, cwd: &Value) -> bool {
    // An unknown folder never matches: the user is asked again [D391].
    let folder = !cwd.is_null() && g["cli"]["cwd"] == *cwd;
    g["grant"]["scope"] == "command" && g["grant"]["pattern"] == *command && folder
}

/// Settings › Behavior's `account_connectors`: agents, workers too, may use the connectors of the
/// user's agent accounts, by `brigadier mcp` and in the sessions of an agent that loads its own.
/// Never set, it's on only for someone who had turned on an agent's own switch for them, which this
/// one replaced (`agents_apps`; issue 1074).
pub fn account_connectors(data: &Path) -> bool {
    let saved = std::fs::read(data.join("settings.json")).unwrap_or_default();
    let saved: Value = serde_json::from_slice(&saved).unwrap_or_default();
    match saved["account_connectors"].as_str() {
        Some(on) => on == "true",
        None => (saved["agents_apps"].as_array()).is_some_and(|on| !on.is_empty()),
    }
}

/// Settings' "Run my Claude Code hooks in agents": the user's own hooks and plugins on naked
/// agents, on unless turned off [D61].
pub fn user_hooks() -> bool {
    crate::writer::git_setting("user_hooks").as_deref() != Some("false")
}
