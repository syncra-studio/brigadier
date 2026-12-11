//! `mods [list | install <id> ['<scope>'] | add '<json>' | set <id> '<json>' | remove <id> | reveal <id>]`:
//! Settings › Capabilities › Integrations. Manages first-party optional integrations (Voice,
//! Computer Use, Simulators) and external mods under `<data>/mods/<id>/`.

mod builtin;
pub mod exec;
mod fetch;

pub use builtin::{simulators_on, simulators_ready};

use brigadier_core::library::secrets;
use brigadier_core::mods::{self, Manifest, Mod, State};
use brigadier_core::projects;
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// One change to installed mods at a time.
static LOCK: Mutex<()> = Mutex::new(());

/// External mod size limits, matching Browse's skill trust boundary.
const MAX_BYTES: u64 = 10 << 20;
const MAX_FILES: usize = 200;

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let arg = |i: usize| args.get(i).map(String::as_str).unwrap_or("");
    let json = |i: usize| {
        serde_json::from_str::<Value>(arg(i)).map_err(|e| io::Error::other(format!("mods: {e}")))
    };
    if arg(1) == "reveal" {
        return reveal(data, arg(2));
    }
    let _one = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    match arg(1) {
        "" | "list" => {}
        "install" => {
            let id = arg(2);
            if !arg(3).is_empty() {
                let _ = scope_of(&json(3)?)?;
            }
            let added = builtin::install(data, id)?;
            let mut page = list(data);
            page["added"] = added.into();
            return Ok(page);
        }
        "add" => {
            let added = add_external(data, json(2)?)?;
            let mut page = list(data);
            page["added"] = added.into();
            return Ok(page);
        }
        "set" => set(data, arg(2), json(3)?)?,
        "remove" => remove(data, arg(2))?,
        _ => {
            return Err(io::Error::other(
                "usage: brigadier mods [list | install <id> ['<scope>'] | add '<json>' | set <id> '<json>' | remove <id> | reveal <id>]",
            ));
        }
    }
    Ok(list(data))
}

fn refuse(why: &str) -> io::Error {
    io::Error::other(why.to_string())
}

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

fn serialize_external(m: &Mod) -> Value {
    let skills: Vec<String> = m.skill_dirs().into_iter().map(|(n, _)| n).collect();
    let mcp = m
        .mcp_server()
        .map(|s| json!({"name": s["name"], "detail": brigadier_core::library::shown(&s)}));
    json!({
        "id": m.manifest.id,
        "name": m.manifest.name,
        "version": m.manifest.version,
        "tier": m.manifest.tier,
        "line": m.manifest.line,
        "about": m.manifest.about,
        "maker": m.manifest.maker,
        "installed": true,
        "on": m.state.on,
        "scope": m.state.scope,
        "global": false,
        "status": if m.state.on { "ready" } else { "off" },
        "disk_bytes": mods::disk_bytes(&m.root),
        "path": m.root,
        "skills": skills,
        "verb": m.verb(),
        "mcp": mcp,
        "source": m.manifest.source,
    })
}

pub fn list(data: &Path) -> Value {
    let catalog = builtin::catalog(data);
    let mut installed: Vec<Value> = catalog
        .iter()
        .filter(|e| e["installed"] == true)
        .cloned()
        .collect();
    for m in mods::installed(data) {
        if builtin::is_builtin(&m.manifest.id) {
            continue;
        }
        installed.push(serialize_external(&m));
    }
    let projects: Vec<Value> = projects::list(data)
        .unwrap_or_default()
        .into_iter()
        .map(|p| json!({"id": p.id, "name": p.name}))
        .collect();
    json!({
        "ok": true,
        "catalog": catalog,
        "installed": installed,
        "projects": projects,
    })
}

/// Installs an external mod from `{folder, scope?}` or `{source: "owner/repo", scope?}`.
fn add_external(data: &Path, v: Value) -> io::Result<String> {
    let scope = match v["scope"].is_null() {
        true => json!({"all": true}),
        false => scope_of(&v["scope"])?,
    };
    let on = v["on"] != false;
    let (staged, source, cleanup) = if let Some(repo) = v["source"].as_str() {
        let dir = fetch::from_github(data, repo)?;
        (dir.clone(), Some(repo.to_string()), Some(dir))
    } else if let Some(folder) = v["folder"].as_str() {
        let canon = brigadier_frames::canonical(folder)
            .map_err(|_| refuse("That folder doesn't exist."))?;
        (canon, Some(folder.to_string()), None)
    } else {
        return Err(refuse("Choose a folder or a GitHub repo (owner/repo)."));
    };
    let result = install_from_dir(data, &staged, source, State { on, scope });
    if let Some(tmp) = cleanup {
        let _ = fs::remove_dir_all(tmp);
    }
    result
}

fn install_from_dir(
    data: &Path,
    from: &Path,
    source: Option<String>,
    state: State,
) -> io::Result<String> {
    let raw = fs::read(from.join("mod.json"))
        .map_err(|_| refuse("That folder has no mod.json manifest."))?;
    let mut manifest: Manifest = serde_json::from_slice(&raw)
        .map_err(|e| refuse(&format!("mod.json isn't valid JSON: {e}")))?;
    if !mods::valid_id(&manifest.id) {
        return Err(refuse(&format!(
            "{:?} can't be an extension id: use lowercase letters, digits and dashes, not a built-in command.",
            manifest.id
        )));
    }
    if manifest.name.trim().is_empty() {
        return Err(refuse("mod.json needs a name."));
    }
    if let Some(verb) = &manifest.verb
        && !mods::valid_id(verb)
    {
        return Err(refuse(&format!(
            "{verb:?} can't be a command verb: it collides with a built-in command or has invalid letters."
        )));
    }
    manifest.tier = "external".into();
    if manifest.source.is_none() {
        manifest.source = source;
    }
    let dest = mods::mod_dir(data, &manifest.id);
    if dest.exists() {
        return Err(refuse(&format!("{} is already installed.", manifest.name)));
    }
    let root = mods::dir(data);
    fs::create_dir_all(&root)?;
    let stage = root.join(format!(".stage-{}-{}", manifest.id, std::process::id()));
    let _ = fs::remove_dir_all(&stage);
    let copied = copy_safe(from, &stage);
    if let Err(e) = copied {
        let _ = fs::remove_dir_all(&stage);
        return Err(e);
    }
    if let Err(e) = mods::save_manifest(&stage, &manifest)
        .and_then(|()| mods::save_state(&stage, &state))
        .and_then(|()| fs::rename(&stage, &dest))
    {
        let _ = fs::remove_dir_all(&stage);
        return Err(e);
    }
    Ok(manifest.id)
}

/// Copies a mod folder without following symlinks, enforcing file count and byte limits.
fn copy_safe(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    let mut files = 0usize;
    let mut bytes = 0u64;
    let mut stack = vec![(from.to_path_buf(), to.to_path_buf())];
    while let Some((src, dst)) = stack.pop() {
        for entry in fs::read_dir(&src)? {
            let entry = entry?;
            let name = entry.file_name();
            if name == ".git" || name == "state.json" {
                continue;
            }
            let sp = entry.path();
            let dp = dst.join(&name);
            let meta = fs::symlink_metadata(&sp)?;
            if meta.is_symlink() {
                return Err(refuse("Extensions can't contain symbolic links."));
            }
            if meta.is_dir() {
                fs::create_dir_all(&dp)?;
                stack.push((sp, dp));
            } else if meta.is_file() {
                files += 1;
                bytes = bytes.saturating_add(meta.len());
                if files > MAX_FILES || bytes > MAX_BYTES {
                    return Err(refuse(
                        "That extension is larger than Brigadier allows (10 MB, 200 files).",
                    ));
                }
                fs::copy(&sp, &dp)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let mode = meta.permissions().mode() & 0o755;
                    let _ = fs::set_permissions(&dp, fs::Permissions::from_mode(mode));
                }
            }
        }
    }
    Ok(())
}

fn set(data: &Path, id: &str, v: Value) -> io::Result<()> {
    if builtin::set(data, id, &v)? {
        return Ok(());
    }
    let Some(mut m) = mods::load(data, id) else {
        return Err(refuse("That extension is no longer installed."));
    };
    if let Some(on) = v["on"].as_bool() {
        m.state.on = on;
    }
    if !v["scope"].is_null() {
        m.state.scope = scope_of(&v["scope"])?;
    }
    mods::save_state(&m.root, &m.state)
}

fn remove(data: &Path, id: &str) -> io::Result<()> {
    if builtin::remove(data, id)? {
        return Ok(());
    }
    if !mods::valid_builtin_id(id) {
        return Err(refuse("Invalid extension id."));
    }
    let root = mods::mod_dir(data, id);
    match fs::remove_dir_all(&root) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    let _ = secrets::update(data, |p| {
        p.remove(&format!("mod:{id}"));
    });
    Ok(())
}

fn reveal(data: &Path, id: &str) -> io::Result<Value> {
    if !mods::valid_builtin_id(id) {
        return Err(refuse("Invalid extension id."));
    }
    let dir: PathBuf = match id {
        "computer-use" if data.join("computer").is_dir() => data.join("computer"),
        "simulators" if data.join("simulator").is_dir() => data.join("simulator"),
        "connections" if data.join("remote").is_dir() => data.join("remote"),
        _ => mods::mod_dir(data, id),
    };
    if !dir.is_dir() {
        return Err(refuse("That extension isn't installed."));
    }
    if !crate::reveal(&dir)?.success() {
        return Err(refuse(&format!("Couldn't reveal {}.", dir.display())));
    }
    Ok(json!({"ok": true}))
}
