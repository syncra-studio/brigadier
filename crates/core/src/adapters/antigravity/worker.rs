//! A session's own agy folder, which holds its hooks and no tool server, as `brigadier mcp` reaches
//! them, and a worker's fences, which make agy ask Brigadier first.

use super::super::cli_home;
use super::control::{account_flags, own};
use crate::Run;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

const TOKEN: &str = "antigravity-oauth-token";

/// `agy acp`'s folder flags: the session's own folder, or for a run with none, an added account's
/// home, if any.
pub fn run_flags(spec: &Run, resume: Option<&str>) -> Result<Vec<String>, String> {
    if spec.dir.as_os_str().is_empty() {
        return Ok(account_flags(spec));
    }
    let home = session_home(spec, &fences(&spec.dir), resume)?;
    Ok(vec![
        "--gemini-dir".into(),
        home.display().to_string(),
        "--app-data-dir".into(),
        "antigravity-acp".into(),
    ])
}

/// The session's own agy folder, as each start leaves it. Its login, rule files, plugins and the
/// rest of `config` are its account's, less its skills, which `library::listed` names; its hooks
/// Brigadier's, then the user's; its tool servers none. agy reads only the settings.json there, and
/// ignores `--settings`. What allows every step of a kind is left out of every copy, so the chat's
/// level decides (`unlifted`).
fn session_home(spec: &Run, fences: &[PathBuf], resume: Option<&str>) -> Result<PathBuf, String> {
    let from = cli_home(spec, ".gemini", "");
    let home = crate::os::unindex(&spec.dir, "antigravity");
    let (app, config) = (home.join("antigravity-acp"), home.join("config"));
    let made = |p: &Path, r: std::io::Result<()>| {
        r.map_err(|e| format!("Antigravity couldn't set up {}: {e}", p.display()))
    };
    // An older worker's `config` is a link to the user's own, never to be written through.
    if config.is_symlink() {
        made(&config, unlink(&config))?;
    }
    for dir in [&app, &config] {
        made(dir, std::fs::create_dir_all(dir))?;
    }
    // Off (Settings › Behavior), the user's own rule files aren't there for agy to read.
    for name in ["AGENTS.md", "GEMINI.md"] {
        match crate::writer::switch("global_rules") {
            true => link(&from.join(name), &home.join(name)),
            false => drop(unlink(&home.join(name))),
        }
    }
    // Its names here too: one the account before a switch's had, and this one's hasn't, goes.
    let names: BTreeSet<_> = [&from.join("config"), &config]
        .into_iter()
        .flat_map(|dir| std::fs::read_dir(dir).into_iter().flatten().flatten())
        .map(|e| e.file_name())
        .filter(|n| {
            n != "hooks.json" && n != "mcp_config.json" && n != "config.json" && n != "projects"
        })
        .collect();
    for name in names {
        if name == "plugins" {
            plugins(spec, &from.join("config/plugins"), &config.join("plugins"));
            continue;
        }
        match name != "skills" {
            true => link(&from.join("config").join(&name), &config.join(&name)),
            false => drop(unlink(&config.join(&name))),
        }
    }
    grants(&from.join("config"), &config)?;
    drop(unlink(&app.join("skills")));
    let at = ["antigravity-acp", "antigravity-cli"].map(|a| from.join(a).join("plugin_data"));
    let to = at.iter().find(|p| p.is_dir()).unwrap_or(&at[0]);
    link(to, &app.join("plugin_data"));
    // An earlier start linked agy's own sign-ins to servers here.
    drop(unlink(&home.join("antigravity")));
    login(&from, &home, &app)?;
    // Nor one agy would start by itself, a plugin's or the workspace's.
    for (at, body) in [
        (
            config.join("hooks.json"),
            super::hooks::file(&from.join("config")),
        ),
        (config.join("mcp_config.json"), json!({ "mcpServers": {} })),
        (app.join("settings.json"), settings(&from, fences)?),
    ] {
        made(&at, crate::write_atomic(&at, body.to_string().as_bytes()))?;
    }
    if let Some(id) = resume {
        migrate_resume(spec, &from, &app, id)?;
    }
    Ok(home)
}

/// The account's plugins at `at`, unless they're switched off: its folder linked whole, or, while
/// the user holds one off here, a folder of links to the others.
fn plugins(spec: &Run, from: &Path, at: &Path) {
    let inside = |dir: &Path| std::fs::read_dir(dir).into_iter().flatten().flatten();
    if !at.is_symlink() {
        for old in inside(at).filter(|e| e.path().is_symlink()) {
            let _ = unlink(&old.path());
        }
    }
    let _ = unlink(at);
    if !crate::adapters::user_hooks() {
        return;
    }
    let hidden = crate::library::hidden(&crate::data_of(spec), crate::library::scope(spec));
    let held = |e: &std::fs::DirEntry| hidden.plugin(&e.file_name().to_string_lossy(), &e.path());
    if !inside(from).any(|e| held(&e)) {
        return link(from, at);
    }
    let _ = std::fs::create_dir_all(at);
    for e in inside(from).filter(|e| !held(e)) {
        link(&e.path(), &at.join(e.file_name()));
    }
}

/// Links `at` to `to`, over a link that leads elsewhere: the account before a switch's. A file's on
/// Windows is a hard link, told by which file it is.
fn link(to: &Path, at: &Path) {
    let id = crate::os::file_id;
    if match std::fs::read_link(at) {
        Ok(was) => was != to,
        Err(_) => cfg!(windows) && at.is_file() && id(at) != id(to),
    } {
        let _ = unlink(at);
    }
    if to.exists() && at.symlink_metadata().is_err() {
        #[cfg(unix)]
        let _ = std::os::unix::fs::symlink(to, at);
        #[cfg(windows)]
        let _ = match to.is_dir() {
            true => crate::os::junction(to, at),
            false => std::fs::hard_link(to, at),
        };
    }
}

/// Removes a link, never what it leads to; Windows removes one to a folder as a folder.
fn unlink(at: &Path) -> std::io::Result<()> {
    std::fs::remove_file(at).or_else(|e| std::fs::remove_dir(at).map_err(|_| e))
}

/// Copies the account's sign-in, unless the session's own copy is that account's and as fresh: agy
/// refreshes it in place. A switch that can't replace the last account's is the error, never a start
/// on that one.
fn login(from: &Path, home: &Path, app: &Path) -> Result<(), String> {
    let (dst, mark) = (app.join(TOKEN), home.join("login-from"));
    let account = from.display().to_string();
    let same = std::fs::read_to_string(&mark).is_ok_and(|was| was == account);
    let at = |p: &Path| p.metadata().and_then(|m| m.modified()).ok();
    let src = own(from, TOKEN);
    if same {
        if let Some(src) = src.filter(|src| at(src) > at(&dst)) {
            let _ = std::fs::copy(src, &dst);
        }
        return Ok(());
    }
    // The mark goes first, so a switch that fails halfway is done again, whichever account is next.
    for old in [&mark, &dst] {
        match std::fs::remove_file(old) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                return Err(format!(
                    "Antigravity couldn't replace the last account's {}: {e}",
                    old.display()
                ));
            }
            _ => {}
        }
    }
    if let Some(src) = src {
        std::fs::copy(&src, &dst)
            .map_err(|e| format!("Antigravity couldn't copy {}: {e}", src.display()))?;
    }
    let _ = std::fs::write(mark, account);
    Ok(())
}

/// The account's settings with every tool server off, so a plugin's or a project's own
/// `.agents` ones, which agy still starts, give it no tool. They make agy ask before each step the
/// user's own rules don't allow: `server/perm.rs` answers by the chat's level. A worker's also make
/// it ask before every command and every write in a fenced folder in any of its modes, so the worker
/// guard judges each; as agy puts an ask over an allow, `ruled` then reads the user's rules.
fn settings(from: &Path, fences: &[PathBuf]) -> Result<Value, String> {
    let mut settings = read_settings(from)?;
    unlifted(&mut settings);
    if !settings["permissions"].is_object() {
        settings["permissions"] = json!({});
    }
    settings["toolPermission"] = "request-review".into();
    let add = |rules: &mut Value, more: Vec<String>| {
        let mut all = rules.as_array().cloned().unwrap_or_default();
        all.extend(more.into_iter().map(Value::from));
        *rules = all.into();
    };
    add(&mut settings["permissions"]["deny"], vec!["mcp(*)".into()]);
    if fences.is_empty() {
        return Ok(settings);
    }
    settings["enableTerminalSandbox"] = false.into();
    let writes = (fences.iter()).map(|f| format!("write_file({})", f.display()));
    let ask = writes.chain(["command(*)".into()]).collect();
    add(&mut settings["permissions"]["ask"], ask);
    Ok(settings)
}

/// Takes out what makes agy run any step without asking, wherever it is in one of its files: the
/// policies that proceed, its sandbox among them, which is there to run commands unasked, and an
/// allow rule for everything of its kind, as `command(*)`. The user's other rules stay.
fn unlifted(v: &mut Value) {
    const LIFTS: [&str; 7] = [
        "allowedcommands",
        "autoexecutionpolicy",
        "browserjsexecutionpolicy",
        "enableterminalsandbox",
        "permissionpreset",
        "sandboxmode",
        "toolpermission",
    ];
    let specific = |r: &Value| {
        let rule = r.as_str().and_then(|r| r.trim().strip_suffix(')'));
        (rule.and_then(|r| r.split_once('(')))
            .is_some_and(|(_, what)| what.contains(|c: char| !"*/\\.~ ".contains(c)))
    };
    match v {
        Value::Object(o) => {
            // Its files name a key either way: `allowedCommands` or `allowed_commands`.
            o.retain(|k, v| match k.replace('_', "").to_lowercase().as_str() {
                "allow" => (v.as_array_mut()).map(|a| a.retain(specific)).is_some(),
                k => !LIFTS.contains(&k),
            });
            o.values_mut().for_each(unlifted);
        }
        Value::Array(a) => a.iter_mut().for_each(unlifted),
        _ => {}
    }
}

/// What the user's own rules say of a command agy asks for: "ask" for one anywhere in the line, else
/// "allow" for the one command it is. `fences`: a worker's, whose agy asks by Brigadier's rule too.
pub(super) fn ruled(dir: &Path, cmd: &str, fences: bool) -> Option<&'static str> {
    let home = crate::os::unindexed(dir, "antigravity");
    let files = ["antigravity-acp/settings.json", "config/config.json"].map(|f| home.join(f));
    let [own, shared] = files.map(|f| json_file(&f).unwrap_or_default());
    let rules = |key: &str| -> Vec<Vec<String>> {
        let (own, shared) = (
            &own["permissions"][key],
            &shared["globalPermissionGrants"][key],
        );
        let own = own.as_array().map_or(&[][..], Vec::as_slice);
        // A worker's last ask is Brigadier's own (`settings`).
        let own = &own[..own.len() - usize::from(fences && key == "ask" && !own.is_empty())];
        (own.iter().chain(shared.as_array().into_iter().flatten()))
            .filter_map(|r| {
                r.as_str()?
                    .trim()
                    .strip_prefix("command(")?
                    .strip_suffix(')')
            })
            .map(|r| r.split_whitespace().map(String::from).collect())
            .collect()
    };
    let any = |rules: &[Vec<String>], words: &[String]| {
        (rules.iter()).any(|r| r.concat() == "*" || (!r.is_empty() && words.starts_with(r)))
    };
    let (asks, allows) = (rules("ask"), rules("allow"));
    let found = |file: &str, words: std::vec::IntoIter<String>| {
        let words: Vec<String> = [file.to_string()].into_iter().chain(words).collect();
        any(&asks, &words).then(String::new)
    };
    if crate::adapters::guard::started(cmd, &found, 0, cfg!(windows)).is_some() {
        return Some("ask");
    }
    let words = crate::agent::plain_words(cmd)?;
    any(&allows, &words).then_some("allow")
}

/// The account's `config.json` and `projects`, whose grants and policies agy puts before its
/// settings.json's: copies without what lifts every ask, made afresh at each start, so none is left
/// from the account before a switch's.
fn grants(from: &Path, config: &Path) -> Result<(), String> {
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
    let copy = |from: &Path, to: &Path| {
        let mut value = json_file(from)?;
        unlifted(&mut value);
        made(to, crate::write_atomic(to, value.to_string().as_bytes()))
    };
    let shared = config.join("config.json");
    match from.join("config.json") {
        at if at.is_file() => copy(&at, &shared)?,
        _ => drop(unlink(&shared)),
    }
    for e in (std::fs::read_dir(from.join("projects")).into_iter())
        .flatten()
        .flatten()
        .filter(|e| e.path().is_file())
    {
        // One agy can't read either lifts nothing, and is no reason to hold the chat up.
        let _ = copy(&e.path(), &projects.join(e.file_name()));
    }
    Ok(())
}

/// The account's `settings.json`, as `settings` starts from it: one that can't be read or parsed is
/// the error, never quietly none.
fn read_settings(from: &Path) -> Result<Value, String> {
    let Some(path) = own(from, "settings.json") else {
        return Ok(json!({}));
    };
    let value = json_file(&path)?;
    match value {
        Value::Null => Ok(json!({})),
        Value::Object(_) => Ok(value),
        _ => Err(format!(
            "Antigravity expected a JSON object in {}",
            path.display()
        )),
    }
}

/// The user's own `queuedMessages`: whether Enter goes into the running work; agy's default waits.
pub(super) fn sends_at_once(spec: &Run) -> bool {
    let path = cli_home(spec, ".gemini", "antigravity-cli/settings.json");
    json_file(&path).is_ok_and(|s| s["queuedMessages"] == "send-immediately")
}

/// One of agy's JSON files, read as agy does, without its UTF-8 BOM; null when it's empty.
pub(super) fn json_file(path: &Path) -> Result<Value, String> {
    let raw = std::fs::read(path)
        .map_err(|e| format!("Antigravity couldn't read {}: {e}", path.display()))?;
    let body = raw.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&raw);
    if body.trim_ascii().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(body)
        .map_err(|e| format!("Antigravity couldn't parse {}: {e}", path.display()))
}

/// Removes conversation `id` from the session's own agy folder, which agy's own `clean`, run on the
/// account's, never sees.
pub fn forget(spec: &Run, id: &str) {
    if spec.dir.as_os_str().is_empty() || !plain(id) {
        return;
    }
    let app = crate::os::unindexed(&spec.dir, "antigravity").join("antigravity-acp");
    for file in [
        format!("conversations/{id}.db"),
        format!("conversations/{id}.db-wal"),
        format!("conversations/{id}.db-shm"),
        format!("annotations/{id}.pbtxt"),
        format!("implicit/{id}.pb"),
    ] {
        let _ = std::fs::remove_file(app.join(file));
    }
    let _ = crate::os::remove_tree(&app.join("brain").join(id));
}

/// Whether a conversation's id is safe as a file's name.
fn plain(id: &str) -> bool {
    !id.is_empty() && (id.bytes()).all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

/// Copies an existing conversation from its account's store into `app` once, leaving the source files
/// untouched, so a session from before it had its own folder keeps native resume.
fn migrate_resume(spec: &Run, from: &Path, app: &Path, id: &str) -> Result<(), String> {
    if !plain(id) {
        return Ok(());
    }
    let dst_convs = app.join("conversations");
    let dst_db = dst_convs.join(format!("{id}.db"));
    if dst_db.exists() {
        return Ok(());
    }
    let order = if spec.account.is_some() {
        ["antigravity-acp", "antigravity-cli"]
    } else {
        ["antigravity-cli", "antigravity-acp"]
    };
    let Some(src_app) = order
        .into_iter()
        .map(|name| from.join(name))
        .find(|dir| dir.join("conversations").join(format!("{id}.db")).is_file())
    else {
        return Ok(());
    };
    let fail =
        |p: &Path, e: std::io::Error| format!("Antigravity couldn't copy {}: {e}", p.display());
    for (dir, file) in [
        ("annotations", format!("{id}.pbtxt")),
        ("implicit", format!("{id}.pb")),
    ] {
        let src = src_app.join(dir).join(&file);
        if src.is_file() {
            let to = app.join(dir);
            std::fs::create_dir_all(&to).map_err(|e| fail(&to, e))?;
            std::fs::copy(&src, to.join(&file)).map_err(|e| fail(&src, e))?;
        }
    }
    let src_brain = src_app.join("brain").join(id);
    if src_brain.is_dir() {
        copy_dir(&src_brain, &app.join("brain").join(id)).map_err(|e| fail(&src_brain, e))?;
    }
    std::fs::create_dir_all(&dst_convs).map_err(|e| fail(&dst_convs, e))?;
    let src_db = src_app.join("conversations").join(format!("{id}.db"));
    let tmp = dst_convs.join(format!(".{id}.{}.tmp", brigadier_frames::system::uuid()));
    let copy_db = || -> Result<(), String> {
        std::fs::copy(&src_db, &tmp).map_err(|e| fail(&src_db, e))?;
        for suffix in ["-wal", "-shm"] {
            let src = src_app
                .join("conversations")
                .join(format!("{id}.db{suffix}"));
            let dst = dst_convs.join(format!("{id}.db{suffix}"));
            if src.is_file() {
                std::fs::copy(&src, &dst).map_err(|e| fail(&src, e))?;
            } else {
                let _ = std::fs::remove_file(&dst);
            }
        }
        crate::os::trash::rename_with_retry(&tmp, &dst_db).map_err(|e| fail(&dst_db, e))
    };
    let res = copy_db();
    if res.is_err() {
        let _ = std::fs::remove_file(&tmp);
        for suffix in ["-wal", "-shm"] {
            let _ = std::fs::remove_file(dst_convs.join(format!("{id}.db{suffix}")));
        }
    }
    res
}

fn copy_dir(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let to = dst.join(entry.file_name());
        if kind.is_dir() {
            copy_dir(&entry.path(), &to)?;
        } else if kind.is_file() {
            std::fs::copy(entry.path(), to)?;
        }
    }
    Ok(())
}

/// The folders a worker's session `dir` is fenced off: its sessions' folder (its own worktree in
/// it), its lead's checkout and its project's main one, as the worker guard bounds them. None for
/// any other session.
pub fn fences(dir: &Path) -> Vec<PathBuf> {
    let Some(link) = std::fs::read(dir.join("worker.json")).ok() else {
        return vec![];
    };
    let link: Value = serde_json::from_slice(&link).unwrap_or_default();
    let (Some(sessions), Some(id)) = (dir.parent(), dir.file_name()) else {
        return vec![];
    };
    let Some(data) = sessions.parent() else {
        return vec![];
    };
    let lead = (link["parent"].as_str()).and_then(|p| crate::load(data, p).ok());
    let spec = crate::load(data, &id.to_string_lossy()).ok();
    let repo = (spec.and_then(|s| s.project)).and_then(|p| crate::projects::get(data, &p).ok());
    let all = [sessions.to_path_buf()].into_iter();
    let all = all.chain(lead.map(|l| PathBuf::from(l.cwd)));
    let all = all.chain(repo.map(|r| PathBuf::from(r.folder)));
    all.map(|p| brigadier_frames::canonical(&p).unwrap_or(p))
        .collect()
}
