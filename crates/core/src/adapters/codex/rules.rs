//! The one owner-approved file in Codex's home [native-harness D29, D72].

use crate::agent::Runs;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::{fs, io};

/// Before thread/start loads rules, using the server's own home, including a wrapper's override.
pub fn install(config: &Value) -> io::Result<()> {
    let home = config["layers"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|l| l["name"]["type"] == "user")
        .and_then(|l| l["name"]["file"].as_str())
        .map(Path::new)
        .and_then(Path::parent)
        .ok_or_else(|| io::Error::other("Codex didn't name its user config folder."))?;
    let exe = free(&exe()?);
    let rule = format!(
        "prefix_rule(pattern = [{}], decision = \"allow\")\n",
        serde_json::json!(exe)
    );
    // Its real folder: a session's own home links to it, and uninstall follows the record.
    let home = brigadier_frames::canonical(home).unwrap_or(home.into());
    let dir = home.join("rules");
    fs::create_dir_all(&dir)?;
    // The link may be `rules` itself, and go with its session.
    let real = brigadier_frames::canonical(&dir).ok();
    let dir = real.filter(|d| d.ends_with("rules")).unwrap_or(dir);
    let path = dir.join(format!("{}.rules", name(&crate::data_dir())));
    // Record the exact external path before writing, so uninstall also finds custom homes.
    let paths = crate::data_dir().join("codex-rules");
    fs::create_dir_all(&paths)?;
    let bytes = serde_json::to_vec(&path)?;
    fs::write(paths.join(brigadier_frames::system::sha1(&bytes)), bytes)?;
    match fs::read_to_string(&path) {
        Ok(old) if old == rule => return Ok(()),
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    // Codex only loads the .rules extension, so never the temporary file.
    crate::write_atomic(&path, rule.as_bytes())
}

/// What an account's copies of the main login's rule files start with.
const MAIN: &str = "brigadier-main.";

/// An account added in Brigadier keeps the main login's rules too, beside its own: made afresh at each
/// start, so one the user takes out goes. Copies, as Codex skips a rule file that is a link (codex-rs
/// exec_policy.rs `collect_policy_files`), and its "always allow" writes into the account's own.
pub(super) fn share(spec: &crate::Run) -> io::Result<()> {
    use crate::adapters::{files::added, own_home};
    let Some((_, home)) = spec.account.as_ref().filter(|(_, home)| added(home)) else {
        return Ok(());
    };
    let (main, dir) = (own_home(".codex").join("rules"), home.join("rules"));
    let same = |a: &Path, b: &Path| {
        a.canonicalize()
            .is_ok_and(|a| b.canonicalize().is_ok_and(|b| a == b))
    };
    if same(&main, &dir) {
        return Ok(());
    }
    fs::create_dir_all(&dir)?;
    // `brigadier` or `brigadier-<sha1>`: what `install` writes for each Brigadier here.
    let ours = |n: &str| {
        (n.strip_prefix("brigadier"))
            .and_then(|n| n.strip_suffix(".rules"))
            .is_some_and(|n| n.is_empty() || n.len() == 41 && n.starts_with('-'))
    };
    let entries = match fs::read_dir(&main) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => vec![],
        read => read?.collect::<io::Result<Vec<_>>>()?,
    };
    let mut kept = vec![];
    for e in entries {
        let name = e.file_name().to_string_lossy().into_owned();
        if !name.ends_with(".rules") || ours(&name) || !e.file_type()?.is_file() {
            continue;
        }
        let (rules, to) = (fs::read(e.path())?, dir.join(format!("{MAIN}{name}")));
        if !fs::read(&to).is_ok_and(|old| old == rules) {
            crate::write_atomic(&to, &rules)?;
        }
        kept.push(to);
    }
    for e in fs::read_dir(&dir)?.flatten() {
        if e.file_name().to_string_lossy().starts_with(MAIN) && !kept.contains(&e.path()) {
            fs::remove_file(e.path())?;
        }
    }
    Ok(())
}

/// A rule file of an account that has the main login's copies, named as the user knows it: a copy by
/// the file it is of, which is the one to mend.
pub(super) fn shared(file: &Path) -> Option<String> {
    let copy = |p: &Path| Some(p.file_name()?.to_str()?.strip_prefix(MAIN)?.to_string());
    let main = crate::adapters::own_home(".codex").join("rules");
    let beside = || {
        fs::read_dir(file.parent()?)
            .ok()?
            .flatten()
            .find_map(|e| copy(&e.path()))
    };
    match copy(file) {
        Some(name) => Some(main.join(name).display().to_string()),
        None => beside().map(|_| file.display().to_string()),
    }
}

/// Uninstall leaves Codex's other rules and logins alone; account removal takes its own home.
pub fn uninstall(data: &Path) -> io::Result<()> {
    let paths = match fs::read_dir(data.join("codex-rules")) {
        Ok(paths) => Some(paths),
        // The link can be there without a rule: made at launch, before Codex's start failed.
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
    };
    let rule = format!("rules/{}.rules", name(data));
    for entry in paths.into_iter().flatten() {
        let entry = entry?;
        let path: PathBuf = serde_json::from_slice(&fs::read(entry.path())?)?;
        if !path.is_absolute() || !path.ends_with(&rule) {
            // Older copies recorded the installed app's rule too. Leave it alone.
            if path.ends_with("rules/brigadier.rules") {
                fs::remove_file(entry.path())?;
                continue;
            }
            return Err(io::Error::other("Invalid Brigadier rule path."));
        }
        match fs::remove_file(path) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
        fs::remove_file(entry.path())?;
    }
    let record = data.join("codex-link");
    // The link and the build it was made to, as this data folder's Brigadier last saw them.
    let (link, ours): (PathBuf, Value) = match fs::read(&record) {
        Ok(bytes) => serde_json::from_slice(&bytes)?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    if !link.is_absolute() || link_path(data).as_ref() != Some(&link) {
        return fs::remove_file(record);
    }
    // Only a link still to its build: never a file someone else put there, nor the link another
    // Brigadier under this home retargeted to its own build and still uses. Not this binary's
    // path: Linux's uninstall runs another copy of the same build.
    if points(&link, &ours) {
        fs::remove_file(&link)?;
    }
    // Its folders go only once empty.
    let _ = fs::remove_dir(link.parent().unwrap_or(&link));
    let _ = fs::remove_dir(link.parent().and_then(Path::parent).unwrap_or(&link));
    fs::remove_file(record)
}

/// Codex matches a rule only on a bare word as the command's name, never a quoted one (codex-rs
/// shell-command bash.rs `parse_plain_command_from_node`), and the packaged macOS build lives under
/// `Application Support`: so agents run Brigadier by a link with no space (archived-bench D73).
/// Copies sharing a Codex home need separate rules as well as separate links. Keep the
/// allowed executable under the user's home even when a temporary data folder disappears.
fn name(data: &Path) -> String {
    // Preview launch uses a short link, while deletion uses the resolved folder.
    let data = brigadier_frames::canonical(data).unwrap_or_else(|_| data.to_owned());
    let default = crate::default_data_dir();
    if data == brigadier_frames::canonical(&default).unwrap_or(default) {
        "brigadier".into()
    } else {
        format!(
            "brigadier-{}",
            brigadier_frames::system::sha1(data.as_os_str().as_encoded_bytes())
        )
    }
}

fn link_path(data: &Path) -> Option<PathBuf> {
    let bin = std::env::home_dir()?.join(format!(".{}", name(data)));
    let exe = format!("brigadier{}", std::env::consts::EXE_SUFFIX);
    Some(bin.join("bin").join(exe))
}

/// What the record knows a build by: its path, which a symlink names.
#[cfg(unix)]
fn mark(build: &Path) -> io::Result<Value> {
    Ok(serde_json::to_value(build)?)
}

/// Windows' symlinks need Developer Mode, so its link is a hard one: the build's own file by
/// another name, known by its file's number even once an update has removed the build.
#[cfg(windows)]
fn mark(build: &Path) -> io::Result<Value> {
    let id = crate::os::file_id(build).ok_or_else(io::Error::last_os_error)?;
    Ok(serde_json::to_value(id)?)
}

/// Whether `link` leads to the build with this `mark`.
#[cfg(unix)]
fn points(link: &Path, to: &Value) -> bool {
    fs::read_link(link).is_ok_and(|at| to.as_str().is_some_and(|to| at == Path::new(to)))
}

#[cfg(windows)]
fn points(link: &Path, to: &Value) -> bool {
    mark(link).is_ok_and(|at| at == *to)
}

/// Whether what is at `link` is a link Brigadier made, to any build.
#[cfg(unix)]
fn linked(link: &Path) -> bool {
    fs::symlink_metadata(link).is_ok_and(|m| m.is_symlink())
}

/// A hard link looks like any file: the record says which one is Brigadier's.
#[cfg(windows)]
fn linked(link: &Path) -> bool {
    let record = fs::read(crate::data_dir().join("codex-link")).ok();
    let named = record.and_then(|b| serde_json::from_slice::<(PathBuf, Value)>(&b).ok());
    named.is_some_and(|(at, to)| at == link && points(link, &to))
}

/// The path Codex agents run Brigadier by, and its rule allows: the link while it leads to a build
/// and a rule can match it (a home with a space can't), else this build's own. Any build: after an
/// update, a busy host's old build still sends its agents' calls to the new one (standing.md).
pub fn exe() -> io::Result<PathBuf> {
    let me = brigadier_frames::canonical(brigadier_frames::beside("brigadier"))?;
    Ok(link_path(&crate::data_dir())
        .filter(|l| linked(l) && l.exists() && plain(l))
        .unwrap_or(me))
}

/// The one spelling the rule allows. The hook writes it for a call that needs no question on this
/// level, so any other call, or one no hook saw, is judged as any command is.
fn free(exe: &Path) -> PathBuf {
    let name = exe.file_name().unwrap_or_default();
    exe.with_file_name(".").join(name)
}

/// Whether the session is on Ask now; what can't be read is.
fn asks() -> bool {
    let level = || {
        let dir = PathBuf::from(std::env::var_os(crate::agent::SESSION)?);
        let data = dir.parent()?.parent()?;
        let spec = crate::load(data, dir.file_name()?.to_str()?).ok()?;
        crate::level(&spec, &super::Codex, crate::projects::held(data, &spec)).ok()?
    };
    !matches!(level(), Some("auto" | "full"))
}

/// A path Codex's rule can match as the command's name: plain characters only, a drive's colon and
/// backslashes among them on Windows.
pub(super) fn plain(path: &Path) -> bool {
    let marks = if cfg!(windows) { r"/\:._-+" } else { "/._-+" };
    let ok = |c: char| c.is_ascii_alphanumeric() || marks.contains(c);
    path.to_str().is_some_and(|p| p.chars().all(ok))
}

/// Points the link at this build at every Codex start, recorded first so uninstall removes it.
pub(super) fn relink() -> io::Result<()> {
    let me = brigadier_frames::canonical(brigadier_frames::beside("brigadier"))?;
    let link = link_path(&crate::data_dir()).ok_or_else(|| io::Error::other("No home folder."))?;
    if fs::symlink_metadata(&link).is_ok() && !linked(&link) {
        return Err(io::Error::other("Not Brigadier's link."));
    }
    let to = mark(&me)?;
    let record = crate::data_dir().join("codex-link");
    let old = fs::read(&record).ok();
    fs::write(&record, serde_json::to_vec(&(&link, &to))?)?;
    if points(&link, &to) {
        return Ok(());
    }
    fs::create_dir_all(link.parent().unwrap_or(&link))?;
    let tmp = link.with_extension(format!("{}-tmp", brigadier_frames::system::uuid()));
    #[cfg(unix)]
    let made = std::os::unix::fs::symlink(&me, &tmp);
    // Fails across drives, where agents run this build by its own path.
    #[cfg(windows)]
    let made = fs::hard_link(&me, &tmp);
    let done = made.and_then(|_| fs::rename(&tmp, &link));
    let _ = fs::remove_file(tmp);
    // Windows won't replace a link an agent is running: the record stays with the build it is to.
    if let (Err(_), Some(old)) = (&done, old) {
        fs::write(&record, old)?;
    }
    done
}

/// What follows Brigadier in a call of it, by the bare name or any path to it [D82].
fn after(call: &str) -> Option<&str> {
    let me = brigadier_frames::canonical(brigadier_frames::beside("brigadier")).ok()?;
    let exe = exe().ok()?;
    let ruled = free(&exe);
    let paths = [me.to_str()?, exe.to_str()?, ruled.to_str()?];
    let quoted = paths
        .iter()
        .flat_map(|p| [format!("'{p}'"), format!("\"{p}\"")]);
    let mut bare: Vec<String> = paths.map(String::from).into();
    bare.push("brigadier".into());
    if cfg!(windows) {
        bare.push("brigadier.exe".into());
    }
    let named: Vec<String> = bare.into_iter().chain(quoted).collect();
    (named.iter())
        .filter_map(|n| call.strip_prefix(n.as_str()))
        .find(|r| r.starts_with(' '))
}

/// One plain call of a server's tool, by the bare name the user's rules and yeses hold it to: Codex's
/// agents run Brigadier by its path.
pub(super) fn tool_call(line: &str) -> Option<String> {
    // A path with a space and no quotes is another program to the shell.
    crate::agent::plain_words(line).filter(|w| w.get(1).is_some_and(|w| w == "mcp"))?;
    let call = format!("brigadier{}", after(line)?);
    crate::agent::mcp_prefix(&call).map(|_| call)
}

/// Codex's exec policy matches the rule's path as written, never a bare name found on PATH, and runs
/// a line of more than one command in its sandbox, where `brigadier` can't reach Brigadier and a
/// pipe hides that it failed (archived-bench D68). One plain call is rewritten to the rule's path,
/// or, when what it runs would ask on this level, to the path no rule names: Codex asks for it as
/// for any command. A sandboxed line running it beside anything else is refused before it runs.
pub fn drive(input: &Value) -> Option<Value> {
    // Codex's shell, never an MCP tool whose arguments merely have a `command`.
    if input["tool_name"] != "Bash" {
        return None;
    }
    let line = input["tool_input"]["command"].as_str()?;
    let call = line.trim_start();
    // PowerShell runs a quoted path by `&`, and its backslash escapes nothing: read as a slash.
    let (call, seen) = if cfg!(windows) {
        let call = call.strip_prefix('&').map_or(call, str::trim_start);
        let seen = call.replace('\\', "/");
        (call, seen.replace("brigadier.exe", "brigadier"))
    } else {
        (call, call.to_string())
    };
    let one = crate::adapters::guard::line::one(&seen);
    let exe = exe().ok()?;
    let ruled = free(&exe);
    let (exe, ruled) = (exe.to_str()?, ruled.to_str()?);
    let rest = one.is_some().then(|| after(call)).flatten();
    if let Some(rest) = rest {
        // One a rule can't match runs as asked.
        if !plain(Path::new(exe)) {
            return None;
        }
        // On Auto a server's tool goes to Codex's reviewer, as its own tools do.
        let words = one.as_deref().and_then(crate::agent::plain_words)?;
        let exe = match crate::agent::verb(&words[1..]) {
            Some(Runs::Nothing) => ruled,
            Some(Runs::Ours | Runs::Line) if !asks() => ruled,
            _ => exe,
        };
        let words = (cfg!(unix) && rest.contains('\\'))
            .then(|| crate::agent::plain_words(call))
            .flatten();
        let command = match words {
            Some(w) => {
                let mut out = exe.to_string();
                for arg in w.into_iter().skip(1) {
                    out.push_str(&format!(" '{}'", arg.replace('\'', "'\"'\"'")));
                }
                out
            }
            None => format!("{exe}{rest}"),
        };
        // Already that path: nothing to change.
        if command == line.trim_start() {
            return None;
        }
        let command = json!({ "command": command });
        return Some(
            json!({"hookEventName": "PreToolUse", "permissionDecision": "allow", "updatedInput": command}),
        );
    }
    // Full runs unsandboxed, so it works there.
    let sandboxed = input["permission_mode"] != "bypassPermissions";
    // The rule's own spelling would run unasked in a line not read here.
    let ruled = line.contains(ruled);
    let beside = one.is_none() && crate::adapters::guard::line::runs_brigadier(&seen);
    (sandboxed && (ruled || beside)).then(|| {
        // A command's help is never refused.
        match !ruled && ["--help", "brigadier help"].iter().any(|h| line.contains(h)) {
            true => json!({"hookEventName": "PreToolUse", "additionalContext": CHAINED}),
            false => json!({"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": CHAINED}),
        }
    })
}

const CHAINED: &str = "Brigadier: beside anything else (a pipe, `2>&1`, `cd`, `;`, a `$`), `brigadier` runs in Codex's sandbox, where it can't reach Brigadier, and a pipe hides that it failed. Run each `brigadier` command as its own call, alone, with any text that has a `$`, a backtick or a `!` in single quotes.";
