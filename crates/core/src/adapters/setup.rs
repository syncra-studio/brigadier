//! What every adapter shares to be found, checked and signed in [D43, D45]: the user's login-shell
//! PATH and credential variables, and probes that always end.

use brigadier_frames::system::{run, system_env};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// What the login shell gives: PATH, and the credential variables some adapter names (`keys`).
/// Kept in memory only, never written or logged.
#[derive(Clone, Default)]
pub struct Login {
    pub path: String,
    pub vars: BTreeMap<String, String>,
}

static LOGIN: Mutex<Option<(Login, Instant)>> = Mutex::new(None);
#[cfg(unix)]
const SYSTEM_PATH: &str = "/usr/bin:/bin:/usr/sbin:/sbin";
#[cfg(unix)]
const MARK: &str = "__brigadier_env__";

mod build;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows::{exe_in, is_exe};
#[cfg(windows)]
pub use windows::{refresh, shell};

/// The login shell's environment, read once and kept until `refresh`.
pub fn login() -> Login {
    if let Some((l, _)) = LOGIN.lock().unwrap_or_else(|e| e.into_inner()).clone() {
        return l;
    }
    refresh()
}

/// Refreshes the login shell only if older than `max_age`.
pub fn refresh_recent(max_age: Duration) -> Login {
    if let Some((l, at)) = LOGIN.lock().unwrap_or_else(|e| e.into_inner()).clone()
        && at.elapsed() < max_age
    {
        return l;
    }
    refresh()
}

/// The user's shell: `$SHELL`, else the system's default, zsh on macOS, bash then sh on Linux.
#[cfg(unix)]
pub fn shell() -> String {
    let fallback = match cfg!(target_os = "linux") {
        true if !std::path::Path::new("/bin/bash").exists() => "/bin/sh",
        true => "/bin/bash",
        false => "/bin/zsh",
    };
    (std::env::var("SHELL").ok())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback.into())
}

/// The user's shell as a terminal starts it, or as it runs `line` and exits, its profile loaded.
pub fn shell_argv(line: Option<&str>) -> Vec<String> {
    let (start, run) = match cfg!(windows) {
        true => ("-NoLogo", "-Command"),
        false => ("-l", "-c"),
    };
    let mut argv = vec![shell(), start.to_string()];
    argv.extend(
        line.into_iter()
            .flat_map(|l| [run.to_string(), l.to_string()]),
    );
    argv
}

/// Reads the login shell's environment again (an install may have changed it). A shell that
/// fails or hangs leaves the system PATH, the toolchain folders and no variables.
#[cfg(unix)]
pub fn refresh() -> Login {
    let shell = shell();
    let mut command = Command::new(shell);
    // Interactive too: many users export PATH and keys only in .zshrc.
    command.args(["-l", "-i", "-c", &format!("printf {MARK}; /usr/bin/env -0")]);
    // And the user's JAVA_HOME, which Settings › Simulators reads before offering a JDK.
    let wanted: Vec<String> = (super::all().iter().flat_map(|a| a.keys()))
        .chain(build::WANTED.iter().map(|s| (*s).into()))
        .collect();
    let mut login = Login {
        path: SYSTEM_PATH.into(),
        vars: BTreeMap::new(),
    };
    if let Ok(out) = run(&mut command, 5) {
        let text = String::from_utf8_lossy(&out.stdout);
        let env = text.rsplit_once(MARK).map_or("", |(_, e)| e);
        for (k, v) in env.split('\0').filter_map(|kv| kv.split_once('=')) {
            if k == "PATH" && !v.is_empty() {
                login.path = v.into();
            } else if wanted.iter().any(|w| w == k) && !v.is_empty() {
                login.vars.insert(k.into(), v.into());
            }
        }
    }
    build::append_toolchains(&mut login.path);
    *LOGIN.lock().unwrap_or_else(|e| e.into_inner()) = Some((login.clone(), Instant::now()));
    login
}

/// A binary in its installer's folders under HOME first, then on the login PATH, then on Windows
/// in npm's global folder, which only Node's own installer puts on its user's PATH.
pub fn find(bin: &str, folders: &[&str]) -> Option<PathBuf> {
    // A test instance's gh stand-in (a guard that fakes writes); never the real app's data folder.
    if bin == "gh"
        && std::env::var_os("BRIGADIER_DATA")
            .is_some_and(|d| Path::new(&d) != crate::default_data_dir())
        && let Some(gh) = std::env::var_os("BRIGADIER_GH")
    {
        return Some(gh.into());
    }
    let home = brigadier_frames::system::home_path("");
    let path = login().path;
    // shortcut: npm's default prefix only, not one a user's .npmrc moves; read `npm prefix -g` if one shows up.
    let npm = std::env::var_os("APPDATA")
        .filter(|_| cfg!(windows))
        .map(|a| PathBuf::from(a).join("npm"));
    folders
        .iter()
        // Each part joined on its own, so Windows shows its own separator between them.
        .map(|f| home.join(Path::new(f).iter().collect::<PathBuf>()))
        .chain(std::env::split_paths(&path))
        .chain(npm)
        .find_map(|d| exe_in(&d, bin))
}

#[cfg(unix)]
fn exe_in(dir: &Path, bin: &str) -> Option<PathBuf> {
    let p = dir.join(bin);
    is_exe(&p).then_some(p)
}

/// The CLI the user chose for agent `name` in Settings › Providers (`agent_paths` in the settings),
/// while it is still a program; one that went away falls back to the one found [D2082].
pub fn chosen(name: &str) -> Option<PathBuf> {
    let settings = std::fs::read(crate::data_dir().join("settings.json")).ok()?;
    let saved: serde_json::Value = serde_json::from_slice(&settings).ok()?;
    let path = PathBuf::from(saved["agent_paths"][name].as_str()?);
    is_exe(&path).then_some(path)
}

/// Whether its CLI's own memory is on: the `memory` setting, off unless turned on; never a worker's [D2049, D89, D33].
pub fn memory(spec: &crate::Spec) -> bool {
    !spec.naked && crate::writer::git_setting("memory").as_deref() == Some("true")
}

/// `rest` in the CLI's home for this spec: the account's home when it runs on one, else its own.
pub fn cli_home(spec: &crate::Run, default: &str, rest: &str) -> PathBuf {
    match &spec.account {
        Some((_, home)) => home.join(rest),
        None => super::own_home(default).join(rest),
    }
}

/// The first line of its `--version`, cached by exe mtime in memory.
pub fn version(exe: &Path, cwd: &Path) -> Result<String, String> {
    crate::version::cached(exe, cwd)
}

/// Whether it really runs: a shim or wrapper whose target is gone fails its `--version` [D32].
pub fn runs(exe: &Path, cwd: &Path) -> bool {
    crate::version::runs(exe, cwd)
}

#[cfg(unix)]
fn is_exe(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    p.metadata()
        .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

/// The git repository a folder is in: its top folder, found by walking up to a `.git`.
pub fn repo(dir: &Path) -> Option<PathBuf> {
    dir.is_absolute()
        .then(|| dir.ancestors().find(|d| d.join(".git").exists()))
        .flatten()
        .map(Path::to_path_buf)
}

/// The `key` field of the first lines of a JSON-lines file: a CLI's record names its folder there.
pub fn first_field(path: &Path, key: &[&str]) -> Option<String> {
    use std::io::BufRead;
    let file = std::fs::File::open(path).ok()?;
    std::io::BufReader::new(file)
        .lines()
        .take(20)
        .map_while(Result::ok)
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(&l).ok())
        .map(|v| brigadier_frames::system::s(&v, key).to_string())
        .find(|s| !s.is_empty())
}

/// Files under `dir` (recursively, at most `depth` levels) ending in `suffix`, newest first.
pub fn newest(dir: &Path, suffix: &str, depth: u32, limit: usize) -> Vec<PathBuf> {
    fn walk(dir: &Path, suffix: &str, depth: u32, out: &mut Vec<(std::time::SystemTime, PathBuf)>) {
        for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let (p, Ok(m)) = (e.path(), e.metadata()) else {
                continue;
            };
            if m.is_dir() && depth > 0 {
                walk(&p, suffix, depth - 1, out);
            } else if p.to_string_lossy().ends_with(suffix) {
                out.push((m.modified().unwrap_or(std::time::UNIX_EPOCH), p));
            }
        }
    }
    let mut all = vec![];
    walk(dir, suffix, depth, &mut all);
    all.sort_by_key(|e| std::cmp::Reverse(e.0));
    all.into_iter().take(limit).map(|(_, p)| p).collect()
}

/// The version npm's `tag` of `package` names, as its updater installs it; None offline or on any
/// failure, so nothing is offered then. Cached in memory to avoid redundant `curl` calls.
pub fn npm_latest(package: &str, tag: &str) -> Option<String> {
    crate::version::npm_latest(package, tag)
}

/// PATH's separator.
const SEP: char = if cfg!(windows) { ';' } else { ':' };

/// The environment every child starts from, the same for a session, a status check and a sign-in:
/// the basics, the login shell's PATH after the CLI's own folder, and the variables `keys` names.
pub fn base_env(spec: &crate::Run, exe: &Path, keys: &[String]) -> Vec<(String, String)> {
    let var = |k: &str| std::env::var(k).unwrap_or_default();
    let dir = exe
        .parent()
        .map(|p| p.display().to_string())
        .unwrap_or_default();
    let login = login();
    let agent = crate::agent::env(spec);
    let bin = agent
        .as_ref()
        .map_or(String::new(), |(bin, _)| format!("{bin}{SEP}"));
    let mut env = vec![
        ("HOME".into(), var("HOME")),
        ("USER".into(), var("USER")),
        ("LANG".into(), "en_US.UTF-8".into()),
        ("TMPDIR".into(), var("TMPDIR")),
        ("PATH".into(), format!("{bin}{dir}{SEP}{}", login.path)),
    ];
    // One that isn't set stays unset: an empty HOME is a home of "" to Node, as an empty TMPDIR is to Codex.
    env.retain(|(_, v)| !v.is_empty());
    env.extend(system_env());
    // And a CLI's own home the user set (CODEX_HOME), as in their terminal; an account's replaces it.
    let homes = (super::all().into_iter()).filter_map(|a| Some(a.accounts()?.var.to_string()));
    env.extend((keys.iter().cloned().chain(homes)).filter_map(|k| {
        let v = login.vars.get(&k)?.clone();
        Some((k, v))
    }));
    if let Some((var, home)) = &spec.account {
        env.retain(|(k, _)| k != var);
        if !super::files::is_default_home(var, home) {
            env.push((var.clone(), home.display().to_string()));
        }
    }
    env.extend(agent.into_iter().flat_map(|(_, vars)| vars));
    env.extend(build::env(&crate::data_dir()));
    if spec.mode == "pty" {
        env.push(("TERM".into(), "xterm-256color".into()));
    }
    env
}

/// One bounded status probe of a CLI, in the environment its sessions get.
pub fn probe(
    exe: &Path,
    cwd: &Path,
    keys: &[String],
    args: &[&str],
    secs: u64,
) -> Result<std::process::Output, String> {
    probe_as(
        &crate::Run::own_login(&crate::Spec::default()),
        exe,
        cwd,
        keys,
        args,
        secs,
    )
}

/// `probe` on an account: `spec.account` sets its home.
pub fn probe_as(
    spec: &crate::Run,
    exe: &Path,
    cwd: &Path,
    keys: &[String],
    args: &[&str],
    secs: u64,
) -> Result<std::process::Output, String> {
    let mut command = std::process::Command::new(exe);
    command
        .args(args)
        .env_clear()
        .envs(base_env(spec, exe, keys))
        .current_dir(cwd);
    run(&mut command, secs)
}

pub struct Launch {
    pub argv: Vec<String>,
    pub env: Vec<(String, String)>,
    /// Long-lived children read later messages from stdin.
    pub keep_stdin: bool,
    /// Bytes written right after spawn: the first message, for children that read stdin.
    pub input: Option<String>,
}

pub struct Timing {
    /// Silence shorter than this still reads as working.
    pub silent_ms: u64,
    /// Silence longer than this, with no tool running, reads as stalled.
    pub stall_ms: u64,
    /// A delivered message with no sign of a turn after this reads as not started.
    pub no_start_ms: u64,
}

/// What an adapter's CLI can do beyond a message [D109, D129, D170]: steer a running turn, stop
/// one without ending the process, resume a conversation, and its permission levels out of
/// `ask` | `auto` | `full`, most restrictive first. Empty levels: the CLI runs as it always has.
pub struct Can {
    pub steer: bool,
    pub stop: bool,
    pub resume: bool,
    pub levels: &'static [&'static str],
}

impl Can {
    pub const ALL: Can = Can {
        steer: true,
        stop: true,
        resume: true,
        levels: &["ask", "auto", "full"],
    };
}

/// What a turn runs with, as its input frame records it.
pub fn setup(spec: &crate::Run) -> serde_json::Value {
    let mut setup =
        serde_json::json!({"model": spec.model, "effort": spec.effort, "level": spec.level});
    // Only where on, so a setup without them reads as before; a worker's asks go to its parent
    // [D131]. A plan reviewer's go to the user, as a session's: its author is held on that plan
    // while it lives, so it can't answer them [D395, D355].
    let reviewer = spec.opts.contains_key("plan_review");
    let on = [("fast", spec.fast), ("worker", spec.naked && !reviewer)];
    (on.iter().filter(|k| k.1)).for_each(|(k, _)| setup[*k] = true.into());
    // Its subagents' allowlist, launch-only, so a change restarts an idle child [D376].
    if let Some(models) = &spec.ruled.models {
        setup["allowed"] = models.clone().into();
    }
    setup
}
