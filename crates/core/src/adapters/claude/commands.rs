//! Claude Code's own commands and skills, from its init line and its folders [D164, D2098].

use super::super::{Event, cli_home};
use crate::{Run, Spec};
use brigadier_frames::system::{home_path, s};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// Never in its `/` list: its terminal's screens, wizards, debug, or what Brigadier's Settings and
/// Accounts own (research/builtins-rivals §3.6). Brigadier's own controls go in `commands.rs`.
const HIDDEN: [&str; 24] = [
    "autocompact",
    "config",
    "usage-credits",
    "extra-usage",
    "import",
    "auto-mode-setup",
    "agents",
    "list-agents",
    "doctor",
    "color",
    "focus",
    "heapdump",
    "__remote-workflow",
    "workflow-launch-exec",
    "reload-plugins",
    "help",
    "status",
    "memory",
    "hooks",
    "export",
    "release-notes",
    "plugin",
    "login",
    "logout",
];

/// A row of its list, with its description (`menuDescription` first), argument hint and aliases as
/// its `initialize` answer gave them, kept by `keep`: its init line names them only [D54].
fn row(name: &str, kind: &str, known: &[Value]) -> Value {
    let c = (known.iter().find(|c| c["name"] == name)).cloned();
    let c = c.unwrap_or_default();
    let said = |k: &str| c[k].as_str().filter(|s| !s.is_empty()).map(String::from);
    let description = said("menuDescription").or(said("description"));
    json!({"name": name, "description": description.unwrap_or_default(), "hint": said("argumentHint"),
        "aliases": c["aliases"], "kind": kind, "path": null, "instant": false})
}

/// Its commands as its last `initialize` answer described them.
fn described() -> Vec<Value> {
    (std::fs::read(kept()).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// Its own commands, from its init line or `commands_changed`: skills and MCP prompts
/// (`mcp__<server>__<prompt>`) by name, the rest as commands, less those bound to its terminal or
/// hidden; none runs at once, each is sent as text [D164, D2009, D54]. The line names no files:
/// `locate` finds them, knowing the account [D2098].
pub fn commands(v: &Value) -> Option<Event> {
    let shown = |name: &&str| !HIDDEN.contains(name);
    // A list given whole, as `initialize` gives it.
    if let Some(all) = v["commands"].as_array() {
        let names = all.iter().filter_map(|c| c["name"].as_str()).filter(shown);
        let mut list: Vec<Value> = names.map(|n| row(n, "command", all)).collect();
        crate::library::unique(&mut list);
        return Some(Event::Commands(list));
    }
    let names = |key: &str| -> Vec<&str> {
        (v[key].as_array().into_iter().flatten())
            .filter_map(Value::as_str)
            .collect()
    };
    let (skills, terminal) = (names("skills"), names("terminal_slash_commands"));
    keep_skills(&skills);
    let listed = names("slash_commands");
    let unlisted = skills
        .iter()
        .filter(|name| !listed.contains(name))
        .copied()
        .collect::<Vec<_>>();
    let list = (listed.iter().chain(&unlisted))
        .copied()
        .filter(|name| !terminal.contains(name))
        .filter(shown);
    let known = described();
    let list = list.map(|name| {
        let kind = if skills.contains(&name) {
            "skill"
        } else if name.starts_with("mcp__") {
            "prompt"
        } else {
            "command"
        };
        row(name, kind, &known)
    });
    let mut list: Vec<Value> = list.collect();
    crate::library::unique(&mut list);
    v["slash_commands"]
        .is_array()
        .then_some(Event::Commands(list))
}

/// Where it keeps skills and commands, in the old app's order: the project's `.claude` folders, from
/// the session's up to its repo's root, then the account's home (its CLAUDE_CONFIG_DIR), else
/// ~/.claude (registry skills.rs, plugins/resolve.rs) [D2098].
fn roots(cwd: Option<&Path>, run: Option<&Run>) -> Vec<PathBuf> {
    let home = run.map_or_else(
        || home_path(".claude"),
        |spec| cli_home(spec, ".claude", ""),
    );
    (cwd.into_iter().flat_map(super::super::files::up_to_repo))
        .map(|d| d.join(".claude"))
        .chain([home])
        .collect()
}

/// A skill's or command's file under the first root holding it.
fn file_of(roots: &[PathBuf], kind: &str, name: &str) -> Option<PathBuf> {
    let rest = match kind {
        "skill" => format!("skills/{name}/SKILL.md"),
        "command" => format!("commands/{name}.md"),
        _ => return None,
    };
    roots
        .iter()
        .map(|root| root.join(&rest))
        .find(|path| path.is_file())
}

/// Each listed skill's or command's file, the project's before the account's; it looks in every
/// folder from the session's up to its repo's root. A list given whole calls skills commands: one
/// with a skill's file is a skill.
pub fn locate(run: &Run, list: &mut [Value]) {
    let roots = roots(Some(Path::new(&run.cwd)), Some(run));
    let mut own = fixed(Some(Path::new(&run.cwd)), Some(run));
    own.retain(|k| k["kind"] == "skill");
    for each in list {
        let (kind, name) = (s(each, &["kind"]), s(each, &["name"]));
        // A linked one's own file, as the link goes with its session.
        let linked = || {
            let link = std::fs::read_link(kit(run).join(".claude/skills").join(name)).ok();
            link.map(|d| d.join("SKILL.md"))
        };
        let skill = || {
            let mine = own.iter().find(|k| k["name"] == name);
            let mine = mine.and_then(|k| k["path"].as_str().map(PathBuf::from));
            mine.or_else(linked)
        };
        if let Some(path) = file_of(&roots, kind, name) {
            each["path"] = json!(path);
        } else if let ("skill" | "command", Some(path)) = (kind, skill()) {
            each["path"] = json!(path);
            each["kind"] = "skill".into();
        }
    }
}

/// Its own commands as its last check listed them, the same in every folder.
fn kept() -> PathBuf {
    crate::data_dir().join("agents/claude.commands")
}

/// Its built-in skills, as its init line names them: `initialize` calls skills and commands alike
/// built in, and only its init line tells them apart [D160].
fn kept_skills() -> PathBuf {
    crate::data_dir().join("agents/claude.skills")
}

pub(super) fn built_in_skills() -> Vec<String> {
    (std::fs::read(kept_skills()).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// The folder a launch adds for the user's skills, linked in its `.claude/skills`.
pub(super) fn kit(spec: &Spec) -> PathBuf {
    spec.dir.join("skill-kit")
}

/// Whether a session runs `name`, one of `library::skills`, itself: its plugin's, its project's
/// own, or one its last launch linked, as its next will before a first.
pub(super) fn runs_skill(spec: &Run, name: &str) -> bool {
    if name.contains(':') {
        return (super::mcp::plugin_skills(spec).iter()).any(|k| k["name"] == name);
    }
    let links = kit(spec).join(".claude/skills");
    own(Path::new(&spec.cwd), name) || !links.exists() || links.join(name).exists()
}

/// The skill or command a session's Claude starts as `name`: its folder's name, else the one its
/// file gives it; `skill-kit:` leads a linked one's whose name another has
/// (code.claude.com/docs/en/skills).
pub(super) fn started(spec: &Run, name: &str) -> Option<Value> {
    let name = name.strip_prefix("skill-kit:").unwrap_or(name);
    let links = std::fs::read_dir(kit(spec).join(".claude/skills"));
    let links = links.into_iter().flatten().flatten().map(|l| {
        json!({"name": l.file_name().to_string_lossy(), "kind": "skill", "path": l.path().join("SKILL.md")})
    });
    let mut all: Vec<Value> = links.collect();
    all.extend(fixed(Some(Path::new(&spec.cwd)), Some(spec)));
    let called = |k: &&Value| {
        let text = std::fs::read_to_string(s(k, &["path"])).unwrap_or_default();
        k["kind"] == "skill" && crate::library::called(&text) == Some(name)
    };
    (all.iter().find(|k| k["name"] == name))
        .or_else(|| all.iter().find(called))
        .cloned()
}

/// Whether the project of a session in `cwd` has its own skill `name`.
pub(super) fn own(cwd: &Path, name: &str) -> bool {
    let mut folders = super::super::files::up_to_repo(cwd);
    folders.any(|d| {
        d.join(".claude/skills")
            .join(name)
            .join("SKILL.md")
            .is_file()
    })
}

/// Whether its `initialize` answer calls `name` built in.
fn built_in(builtin: &[Value], name: &str) -> bool {
    (builtin.iter()).any(|c| c["name"] == name && c["builtin"] != false)
}

/// Keeps which of its built-ins its init line names as skills; the project's own vary, so not those.
fn keep_skills(skills: &[&str]) {
    let builtin = described();
    let mine: Vec<&str> = (skills.iter().copied())
        .filter(|k| built_in(&builtin, k))
        .collect();
    let (path, text) = (kept_skills(), json!(mine).to_string());
    if mine.is_empty() || std::fs::read_to_string(&path).ok().as_ref() == Some(&text) {
        return;
    }
    let _ = std::fs::create_dir_all(path.parent().unwrap());
    if let Err(e) = crate::write_atomic(&path, text.as_bytes()) {
        eprintln!("Claude's skills weren't kept: {e}");
    }
}

/// What of its list another agent's chat may show or run: all but its built-in commands, those
/// `initialize` calls built in that its init line doesn't call skills. A built-in new to its
/// version is one of them by itself, with no list here to grow [D160].
pub fn lent(mut list: Vec<Value>) -> Vec<Value> {
    let builtin = described();
    // Never checked yet: which are built in isn't known, so only skills go.
    if builtin.is_empty() {
        list.retain(|row| row["kind"] == "skill");
        return list;
    }
    let skills = built_in_skills();
    list.retain(|row| {
        let name = s(row, &["name"]);
        !built_in(&builtin, name) || row["kind"] == "skill" || skills.iter().any(|k| k == name)
    });
    list
}

/// Keeps the commands its `initialize` answer lists, for a session's menu before its first init line.
pub fn keep(commands: &Value) {
    if commands.as_array().is_none_or(|l| l.is_empty()) {
        return;
    }
    let (path, text) = (kept(), commands.to_string());
    if std::fs::read_to_string(&path).ok().as_ref() != Some(&text) {
        let _ = std::fs::create_dir_all(path.parent().unwrap());
        if let Err(e) = crate::write_atomic(&path, text.as_bytes()) {
            eprintln!("Claude's commands weren't kept: {e}");
        }
    }
}

/// Before its first init line: its builtin commands as its last check listed them, then the commands and skills its
/// folders hold, each by name once, as the old app scanned them [D2098].
pub fn fixed(cwd: Option<&Path>, run: Option<&Run>) -> Vec<Value> {
    let builtin = described();
    let mut list: Vec<Value> = (builtin.iter())
        .filter(|c| c["builtin"] != false)
        .filter_map(|c| c["name"].as_str().filter(|n| !HIDDEN.contains(n)))
        .map(|name| row(name, "command", &builtin))
        .collect();
    let roots = roots(cwd, run);
    for (kind, folder) in [("command", "commands"), ("skill", "skills")] {
        let mut names: Vec<String> = (roots.iter())
            .flat_map(|root| {
                std::fs::read_dir(root.join(folder))
                    .into_iter()
                    .flatten()
                    .flatten()
            })
            .filter_map(|entry| {
                let name = entry.file_name().to_string_lossy().to_string();
                match kind {
                    "skill" => entry.path().join("SKILL.md").is_file().then_some(name),
                    _ => name.strip_suffix(".md").map(String::from),
                }
            })
            .collect();
        names.sort();
        names.dedup();
        for name in names {
            if list.iter().any(|l| l["name"] == *name) {
                continue;
            }
            let path = file_of(&roots, kind, &name);
            list.push(json!({"name": name, "description": "", "kind": kind, "path": path, "instant": false}));
        }
    }
    let home = run.map_or_else(|| home_path(".claude"), |s| cli_home(s, ".claude", ""));
    let plugins = (plugins(&home).into_iter()).map(|(key, root, _)| {
        let name = key.split('@').next().unwrap_or(&key);
        (root.join("skills"), format!("{name}:"))
    });
    for more in super::super::files::skills_in(plugins.collect::<Vec<_>>()) {
        if !list.iter().any(|l| l["name"] == more["name"]) {
            list.push(more);
        }
    }
    list
}

/// The words Claude Code fills in a skill (code.claude.com/docs/en/skills), so one written for it
/// reads the same on any agent.
pub(super) fn skill_word(run: &Run, skill: &Path, name: &str) -> Option<String> {
    let homes = || [cli_home(run, ".claude", ""), home_path(".claude")].into_iter();
    // Its plugin's id, folder and home.
    let plugin = || {
        homes().find_map(|home| {
            let (key, root, _) = plugins(&home)
                .into_iter()
                .find(|(_, root, _)| skill.starts_with(root))?;
            Some((key, root, home))
        })
    };
    let said = match name {
        "CLAUDE_SKILL_DIR" => skill.parent()?.into(),
        "CLAUDE_PROJECT_DIR" => PathBuf::from(&run.cwd),
        "CLAUDE_SESSION_ID" => run.id.clone().into(),
        "CLAUDE_EFFORT" => run.effort.clone()?.into(),
        "CLAUDE_PLUGIN_ROOT" => plugin()?.1,
        // Its data folder, named by its id (code.claude.com/docs/en/plugins-reference).
        "CLAUDE_PLUGIN_DATA" => {
            let (key, _, home) = plugin()?;
            let kept = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '-');
            let id = key.replace(|c| !kept(c), "-");
            home.join("plugins/data").join(id)
        }
        _ => return None,
    };
    Some(said.display().to_string())
}

/// The user's plugins on in `home`, each with its folder and its manifest there.
// shortcut: only user-scope plugins, as `plugin:skill`; a project-scope one's enabling isn't read.
pub(super) fn plugins(home: &Path) -> Vec<(String, PathBuf, &'static str)> {
    let read = |file: &str| -> Value {
        serde_json::from_slice(&std::fs::read(home.join(file)).unwrap_or_default())
            .unwrap_or_default()
    };
    let installed = read("plugins/installed_plugins.json");
    let user = read("settings.json");
    // `disableAllHooks` keeps their plugins out of a launch too (`hooks::add`).
    let on = |key: &str| user["disableAllHooks"] != true && user["enabledPlugins"][key] == true;
    (installed["plugins"].as_object().into_iter().flatten())
        .filter(|(key, _)| on(key))
        .filter_map(|(key, all)| {
            let at = (all.as_array().into_iter().flatten()).find(|i| i["scope"] == "user")?;
            let root = PathBuf::from(s(at, &["installPath"]));
            Some((key.clone(), root, ".claude-plugin/plugin.json"))
        })
        .collect()
}
